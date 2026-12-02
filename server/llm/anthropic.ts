/**
 * Anthropic Claude 适配器（官方 @anthropic-ai/sdk）。
 *
 * - 默认 claude-opus-5-5，自适应思考（adaptive + summarized 展示），effort 通过 output_config 控制。
 * - 流式输出；finalMessage() 取完整内容块（含 tool_use 已解析的 input）。
 * - 助手消息原样保存 content 块（raw），下一轮回放给同一模型，避免破坏 preserved thinking。
 * - 直连官方 API 时默认开启服务端 refusal fallbacks（server-side-fallback-2026-07-01 + "default"）；
 *   走自定义 baseUrl（代理网关）时关闭，避免代理不认识 beta 字段。
 * - SDK 为可选依赖：未安装时给出明确报错，其余功能不受影响。
 */
import type { ChatMessage, ChatModel, ChatRequest, LlmEvent, ToolCall } from '../agent/types.ts';

export interface AnthropicOptions {
  readonly id: string;
  readonly model: string;
  readonly apiKey: string;
  readonly baseUrl?: string;
  readonly effort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max';
  readonly maxTokens?: number;
  readonly headers?: Record<string, string>;
  readonly fallbacks?: boolean;
}

/** 转换为 Anthropic messages；连续的 tool 结果合并进同一条 user 消息。 */
/**
 * 滚动缓存断点：在最后一条消息的最后一个内容块上加 cache_control，使“工具 + 系统 + 历史对话”整体作为前缀被缓存；
 * Agent 循环的每一步只为新增内容付全价。只读不改入参。
 */
export function withCacheBreakpoint(messages: unknown[]): unknown[] {
  const last = messages.at(-1) as { role: string; content: unknown } | undefined;
  if (!last) return messages;
  let content: unknown[];
  if (typeof last.content === 'string') content = last.content ? [{ type: 'text', text: last.content, cache_control: { type: 'ephemeral' } }] : [];
  else if (Array.isArray(last.content) && last.content.length) {
    content = [...last.content];
    // thinking / redacted_thinking 块不能带 cache_control，向前找可加的块
    for (let i = content.length - 1; i >= 0; i--) {
      const b = content[i] as { type?: string };
      if (b && b.type !== 'thinking' && b.type !== 'redacted_thinking') {
        content[i] = { ...(b as object), cache_control: { type: 'ephemeral' } };
        break;
      }
    }
  } else return messages;
  return [...messages.slice(0, -1), { ...last, content }];
}

export function toAnthropicMessages(messages: readonly ChatMessage[], modelId: string): unknown[] {
  const out: { role: 'user' | 'assistant'; content: unknown }[] = [];
  for (const m of messages) {
    if (m.role === 'user') {
      out.push({ role: 'user', content: m.content });
    } else if (m.role === 'tool') {
      const block = { type: 'tool_result', tool_use_id: m.toolCallId, content: m.content, ...(m.isError ? { is_error: true } : {}) };
      const last = out.at(-1);
      if (last && last.role === 'user' && Array.isArray(last.content) && last.content.every((b: any) => b.type === 'tool_result')) {
        (last.content as unknown[]).push(block);
      } else {
        out.push({ role: 'user', content: [block] });
      }
    } else if (m.raw && m.raw.provider === 'anthropic') {
      // 原样回放（包含 thinking 块）；非本模型产生的 thinking 块由 API 自行忽略。
      out.push({ role: 'assistant', content: m.raw.content });
    } else {
      const blocks: unknown[] = [];
      if (m.content) blocks.push({ type: 'text', text: m.content });
      for (const c of m.toolCalls ?? []) blocks.push({ type: 'tool_use', id: c.id, name: c.name, input: c.input });
      out.push({ role: 'assistant', content: blocks.length ? blocks : [{ type: 'text', text: '' }] });
    }
  }
  void modelId;
  return out;
}

export class AnthropicModel implements ChatModel {
  readonly id: string;
  readonly provider = 'anthropic';
  private readonly opts: AnthropicOptions;
  private client: any;

  constructor(opts: AnthropicOptions) {
    this.opts = opts;
    this.id = opts.id;
  }

  private async getClient(): Promise<any> {
    if (this.client) return this.client;
    let mod: any;
    try {
      const pkg = '@anthropic-ai/sdk';
      mod = await import(pkg);
    } catch (error) {
      throw new Error('未安装 @anthropic-ai/sdk：请在 crab-desktop 目录执行 pnpm install 后重试', { cause: error });
    }
    const Anthropic = mod.default ?? mod.Anthropic;
    this.client = new Anthropic({
      apiKey: this.opts.apiKey,
      ...(this.opts.baseUrl ? { baseURL: this.opts.baseUrl } : {}),
      ...(this.opts.headers ? { defaultHeaders: this.opts.headers } : {}),
    });
    return this.client;
  }

  async *stream(req: ChatRequest): AsyncIterable<LlmEvent> {
    const client = await this.getClient();
    const useFallbacks = this.opts.fallbacks ?? !this.opts.baseUrl;
    const params: Record<string, unknown> = {
      model: this.opts.model,
      max_tokens: req.maxTokens ?? this.opts.maxTokens ?? 64000,
      system: req.system ? [{ type: 'text', text: req.system, cache_control: { type: 'ephemeral' } }] : undefined,
      messages: withCacheBreakpoint(toAnthropicMessages(req.messages, this.opts.model)),
      thinking: { type: 'adaptive', display: 'summarized' },
      output_config: { effort: this.opts.effort ?? 'high' },
    };
    if (req.tools?.length) {
      params.tools = req.tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters }));
    }
    const stream = useFallbacks
      ? client.beta.messages.stream(
          { ...params, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' },
          { signal: req.signal },
        )
      : client.messages.stream(params, { signal: req.signal });

    for await (const event of stream) {
      if (event.type === 'content_block_delta') {
        if (event.delta.type === 'text_delta') yield { type: 'text', delta: event.delta.text };
        else if (event.delta.type === 'thinking_delta') yield { type: 'thinking', delta: event.delta.thinking };
      }
    }
    const final = await stream.finalMessage();
    let text = '';
    let thinking = '';
    const toolCalls: ToolCall[] = [];
    for (const block of final.content as any[]) {
      if (block.type === 'text') text += block.text;
      else if (block.type === 'thinking') thinking += block.thinking ?? '';
      else if (block.type === 'tool_use') {
        const input = block.input && typeof block.input === 'object' ? block.input : {};
        toolCalls.push({ id: block.id, name: block.name, input });
      }
    }
    const sr = final.stop_reason as string;
    if (sr === 'refusal') {
      const cat = final.stop_details?.category ?? 'unknown';
      text = text || `（模型拒绝了该请求，类别：${cat}）`;
    }
    yield {
      type: 'done',
      message: {
        role: 'assistant',
        content: text,
        ...(toolCalls.length && sr !== 'max_tokens' ? { toolCalls } : {}),
        ...(thinking ? { thinking } : {}),
        raw: { provider: 'anthropic', model: this.opts.model, content: final.content },
      },
      stopReason:
        sr === 'tool_use' ? 'tool_use' : sr === 'max_tokens' ? 'max_tokens' : sr === 'refusal' ? 'refusal' : sr === 'end_turn' ? 'end_turn' : 'other',
      usage: { inputTokens: final.usage?.input_tokens ?? 0, outputTokens: final.usage?.output_tokens ?? 0 },
    };
  }
}
