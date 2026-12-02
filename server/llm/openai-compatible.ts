/**
 * OpenAI Chat Completions 兼容适配器：GPT、DeepSeek、任意 OpenAI 兼容网关共用。
 * 仅依赖 Node 内置 fetch，流式解析 SSE，按 index 累积 tool_calls。
 */
import type { ChatMessage, ChatModel, ChatRequest, LlmEvent, ToolCall } from '../agent/types.ts';

export interface OpenAiCompatOptions {
  readonly id: string;
  readonly provider: string;
  readonly model: string;
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly headers?: Record<string, string>;
  readonly maxTokens?: number;
  /** DeepSeek 思考模式要求回放 assistant 的 reasoning_content */
  readonly replayReasoning?: boolean;
  readonly fetchImpl?: typeof fetch;
}

export function toOpenAiMessages(system: string, messages: readonly ChatMessage[], replayReasoning: boolean): unknown[] {
  const out: unknown[] = [];
  if (system) out.push({ role: 'system', content: system });
  for (const m of messages) {
    if (m.role === 'user') out.push({ role: 'user', content: m.content });
    else if (m.role === 'tool') out.push({ role: 'tool', tool_call_id: m.toolCallId, content: m.content });
    else {
      const msg: Record<string, unknown> = { role: 'assistant', content: m.content || null };
      if (m.toolCalls?.length) {
        msg.tool_calls = m.toolCalls.map((c) => ({
          id: c.id,
          type: 'function',
          function: { name: c.name, arguments: JSON.stringify(c.input) },
        }));
      }
      if (replayReasoning && m.thinking) msg.reasoning_content = m.thinking;
      out.push(msg);
    }
  }
  return out;
}

/** 将字节流切分为 SSE data 帧（容忍跨包与 \r\n）。 */
export async function* sseData(body: ReadableStream<Uint8Array>): AsyncIterable<string> {
  const decoder = new TextDecoder();
  let buf = '';
  for await (const chunk of body as unknown as AsyncIterable<Uint8Array>) {
    buf += decoder.decode(chunk, { stream: true });
    let idx: number;
    while ((idx = buf.search(/\r?\n\r?\n/)) >= 0) {
      const frame = buf.slice(0, idx);
      buf = buf.slice(idx).replace(/^\r?\n\r?\n/, '');
      const data = frame
        .split(/\r?\n/)
        .filter((l) => l.startsWith('data:'))
        .map((l) => l.slice(5).trimStart())
        .join('\n');
      if (data) yield data;
    }
  }
  const tail = buf.trim();
  if (tail.startsWith('data:')) yield tail.slice(5).trimStart();
}

function safeParse(text: string): Record<string, unknown> {
  if (!text.trim()) return {};
  try {
    const v = JSON.parse(text);
    return v && typeof v === 'object' && !Array.isArray(v) ? v : { value: v };
  } catch {
    return { __invalid_json: text };
  }
}

export class OpenAiCompatibleModel implements ChatModel {
  readonly id: string;
  readonly provider: string;
  private readonly opts: OpenAiCompatOptions;

  constructor(opts: OpenAiCompatOptions) {
    this.opts = opts;
    this.id = opts.id;
    this.provider = opts.provider;
  }

  async *stream(req: ChatRequest): AsyncIterable<LlmEvent> {
    const fetchImpl = this.opts.fetchImpl ?? fetch;
    const body: Record<string, unknown> = {
      model: this.opts.model,
      stream: true,
      stream_options: { include_usage: true },
      messages: toOpenAiMessages(req.system, req.messages, Boolean(this.opts.replayReasoning)),
    };
    const maxTokens = req.maxTokens ?? this.opts.maxTokens;
    // OpenAI 新模型（GPT-5 / o 系列）只接受 max_completion_tokens；其他兼容网关沿用 max_tokens
    if (maxTokens) body[this.opts.provider === 'openai' ? 'max_completion_tokens' : 'max_tokens'] = maxTokens;
    if (req.tools?.length) {
      body.tools = req.tools.map((t) => ({
        type: 'function',
        function: { name: t.name, description: t.description, parameters: t.parameters },
      }));
    }
    // 建连阶段重试：网络错误 / 408 / 409 / 429 / 5xx，指数退避（尊重 retry-after）；流开始后不再重试
    const url = `${this.opts.baseUrl.replace(/\/+$/, '')}/chat/completions`;
    const init: RequestInit = {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${this.opts.apiKey}`, ...this.opts.headers },
      body: JSON.stringify(body),
      ...(req.signal ? { signal: req.signal } : {}),
    };
    let res: Response | undefined;
    for (let attempt = 0; ; attempt++) {
      let failure: string;
      let wait = Math.min(8000, 500 * 2 ** attempt) * (0.8 + Math.random() * 0.4);
      try {
        res = await fetchImpl(url, init);
        if (res.ok && res.body) break;
        const text = await res.text().catch(() => '');
        failure = `${this.provider} HTTP ${res.status}: ${text.slice(0, 800)}`;
        if (![408, 409, 429].includes(res.status) && res.status < 500) throw new Error(failure);
        const ra = Number(res.headers.get('retry-after'));
        if (ra > 0) wait = Math.min(30_000, ra * 1000);
      } catch (error) {
        if (req.signal?.aborted) throw error;
        if (error instanceof Error && error.message.startsWith(`${this.provider} HTTP`)) throw error;
        failure = `${this.provider} 网络错误：${error instanceof Error ? (error.cause instanceof Error ? error.cause.message : error.message) : String(error)}`;
      }
      if (attempt >= 3) throw new Error(failure);
      await new Promise((r) => setTimeout(r, wait));
    }
    if (!res?.body) throw new Error(`${this.provider} 空响应`);

    let content = '';
    let thinking = '';
    let finish = '';
    let usage = { inputTokens: 0, outputTokens: 0 };
    const calls = new Map<number, { id: string; name: string; args: string }>();

    for await (const data of sseData(res.body)) {
      if (data === '[DONE]') break;
      let json: any;
      try {
        json = JSON.parse(data);
      } catch {
        continue;
      }
      if (json.usage) {
        usage = {
          inputTokens: json.usage.prompt_tokens ?? 0,
          outputTokens: json.usage.completion_tokens ?? 0,
        };
      }
      const choice = json.choices?.[0];
      if (!choice) continue;
      const delta = choice.delta ?? {};
      if (typeof delta.reasoning_content === 'string' && delta.reasoning_content) {
        thinking += delta.reasoning_content;
        yield { type: 'thinking', delta: delta.reasoning_content };
      }
      if (typeof delta.content === 'string' && delta.content) {
        content += delta.content;
        yield { type: 'text', delta: delta.content };
      }
      for (const tc of delta.tool_calls ?? []) {
        const i = typeof tc.index === 'number' ? tc.index : calls.size;
        const cur = calls.get(i) ?? { id: '', name: '', args: '' };
        if (tc.id) cur.id = tc.id;
        if (tc.function?.name) cur.name += tc.function.name;
        if (tc.function?.arguments) cur.args += tc.function.arguments;
        calls.set(i, cur);
      }
      if (choice.finish_reason) finish = choice.finish_reason;
    }

    const toolCalls: ToolCall[] = [...calls.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([i, c]) => ({ id: c.id || `call_${i}_${Date.now()}`, name: c.name, input: safeParse(c.args) }));
    yield {
      type: 'done',
      message: {
        role: 'assistant',
        content,
        ...(toolCalls.length ? { toolCalls } : {}),
        ...(thinking ? { thinking } : {}),
      },
      stopReason:
        toolCalls.length > 0
          ? 'tool_use'
          : finish === 'length'
            ? 'max_tokens'
            : finish === 'content_filter'
              ? 'refusal'
              : 'end_turn',
      usage,
    };
  }
}
