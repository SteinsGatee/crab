/**
 * Agent 循环（参考 Claude Code / Codex 的 harness 结构）：
 *   UserPromptSubmit hook → 记录用户消息 → [必要时自动压缩] → 模型流式请求
 *   → 工具调用：deny/allow 规则 → 审批 → PreToolUse hook → 执行 → PostToolUse hook → 记录结果
 *   → 无工具调用时触发 Stop hook（hook 可要求继续）→ 结束
 * 所有模型可见内容都写入会话日志，可 resume。
 */
import { randomUUID } from 'node:crypto';
import type { ModelRegistry } from '../llm/registry.ts';
import type { HookRunner } from './hooks.ts';
import { decide, type PermissionPolicy } from './permissions.ts';
import type { SessionStore } from './session-store.ts';
import type { AgentEvent, ApprovalRequest, ChatMessage, ToolCall, ToolContext, ToolDefinition } from './types.ts';

export interface AgentProfile {
  readonly name: string;
  readonly systemPrompt: string;
  /** 工具白名单；undefined 表示全部可用工具 */
  readonly tools?: readonly string[];
  readonly model?: string;
  readonly maxSteps?: number;
}

export interface AgentDeps {
  readonly models: ModelRegistry;
  readonly tools: ReadonlyMap<string, ToolDefinition>;
  readonly sessions: SessionStore;
  readonly policy: PermissionPolicy;
  readonly hooks: HookRunner;
  /** 交互式审批（CLI 提示 / 桌面弹窗）；未提供时按拒绝处理 */
  readonly approver?: (req: ApprovalRequest, id: string) => Promise<boolean>;
  /** 动态系统上下文（环境、项目指令、技能清单、记忆片段） */
  systemContext(profile: AgentProfile, cwd: string): string;
  /** 压缩阈值（字符数近似） */
  readonly compactAtChars?: number;
}

export interface RunOptions {
  readonly profile: AgentProfile;
  readonly input: string;
  readonly sessionId?: string;
  readonly cwd: string;
  readonly signal?: AbortSignal;
  readonly depth?: number;
  readonly modelOverride?: string;
  onEvent(event: AgentEvent): void;
}

export interface RunResult {
  readonly sessionId: string;
  readonly text: string;
  readonly usage: { inputTokens: number; outputTokens: number };
}

const DEFAULT_COMPACT_CHARS = 360_000;
const KEEP_RECENT = 8;

function chars(messages: readonly ChatMessage[]): number {
  let n = 0;
  for (const m of messages) {
    n += m.content.length;
    if (m.role === 'assistant') n += JSON.stringify(m.toolCalls ?? []).length + (m.thinking?.length ?? 0);
  }
  return n;
}

function renderForSummary(messages: readonly ChatMessage[]): string {
  return messages
    .map((m) => {
      if (m.role === 'user') return `【用户】${m.content}`;
      if (m.role === 'tool') return `【工具 ${m.name}${m.isError ? ' 出错' : ''}】${m.content.slice(0, 2000)}`;
      const calls = (m.toolCalls ?? []).map((c) => `${c.name}(${JSON.stringify(c.input).slice(0, 300)})`).join('; ');
      return `【助手】${m.content}${calls ? `\n调用：${calls}` : ''}`;
    })
    .join('\n\n')
    .slice(0, 200_000);
}

async function collectText(stream: AsyncIterable<{ type: string; delta?: string; message?: { content: string } }>): Promise<string> {
  let text = '';
  for await (const ev of stream) {
    if (ev.type === 'done' && ev.message) text = ev.message.content;
  }
  return text;
}

export async function runAgent(deps: AgentDeps, opts: RunOptions): Promise<RunResult> {
  const { profile, onEvent } = opts;
  const signal = opts.signal ?? new AbortController().signal;
  const depth = opts.depth ?? 0;
  const sessionId =
    opts.sessionId && deps.sessions.exists(opts.sessionId)
      ? opts.sessionId
      : deps.sessions.create({ agent: profile.name, cwd: opts.cwd, ...(profile.model ? { model: profile.model } : {}) });
  onEvent({ type: 'session', sessionId, agent: profile.name });

  const model = deps.models.resolve(opts.modelOverride ?? profile.model);
  const tools = [...deps.tools.values()].filter((t) => !profile.tools || profile.tools.includes(t.name));
  const toolMap = new Map(tools.map((t) => [t.name, t]));
  const usage = { inputTokens: 0, outputTokens: 0 };

  let { messages, summary } = deps.sessions.history(sessionId);
  if (messages.length === 0) {
    await deps.hooks.fire('SessionStart', { session_id: sessionId, cwd: opts.cwd, agent: profile.name });
  }

  const prompt = await deps.hooks.fire('UserPromptSubmit', { session_id: sessionId, prompt: opts.input });
  if (prompt.blocked) {
    onEvent({ type: 'error', message: `提示被 hook 阻断：${prompt.reason}` });
    return { sessionId, text: '', usage };
  }
  const userText = prompt.additionalContext ? `${opts.input}\n\n<hook-context>\n${prompt.additionalContext}\n</hook-context>` : opts.input;
  const push = (m: ChatMessage) => {
    messages.push(m);
    deps.sessions.append(sessionId, { t: 'msg', ts: Date.now(), message: m });
  };
  push({ role: 'user', content: userText });

  let finalText = '';
  // 系统上下文（环境、项目指令、技能清单、近期工作痕迹）每次运行只计算一次：步骤之间若变化会让整个提示缓存失效
  const frozenContext = deps.systemContext(profile, opts.cwd);
  const maxSteps = profile.maxSteps ?? 40;
  for (let step = 0; step < maxSteps; step += 1) {
    signal.throwIfAborted();

    // —— 自动压缩：保留最近消息，从用户消息边界切分，避免拆散 tool_use / tool_result 配对 ——
    if (chars(messages) > (deps.compactAtChars ?? DEFAULT_COMPACT_CHARS) && messages.length > KEEP_RECENT + 2) {
      let cut = messages.length - KEEP_RECENT;
      while (cut > 0 && messages[cut]?.role !== 'user') cut -= 1;
      if (cut > 0) {
        const before = chars(messages);
        const small = deps.models.resolve(undefined, 'small');
        const text = await collectText(
          small.stream({
            system: '你负责压缩对话上下文。输出简洁的中文摘要：目标、已完成的关键步骤与结论、修改过的文件、未解决的问题、下一步。不要寒暄。',
            messages: [{ role: 'user', content: `${summary ? `之前的摘要：\n${summary}\n\n` : ''}需要压缩的对话：\n${renderForSummary(messages.slice(0, cut))}` }],
            signal,
            maxTokens: 4000,
          }) as AsyncIterable<any>,
        );
        summary = text;
        messages = messages.slice(cut);
        deps.sessions.append(sessionId, { t: 'compact', ts: Date.now(), summary: text, dropped: cut });
        onEvent({ type: 'compacted', before, after: chars(messages) });
      }
    }

    // 系统提示在一次运行内固定（frozenContext），只在压缩产生新摘要时变化，保证提示缓存前缀稳定
    let system = profile.systemPrompt;
    if (frozenContext) system += `\n\n${frozenContext}`;
    if (summary) system += `\n\n<conversation-summary>\n${summary}\n</conversation-summary>`;

    let done: { message: Extract<ChatMessage, { role: 'assistant' }>; stopReason: string } | null = null;
    for await (const ev of model.stream({ system, messages, tools: tools.map(({ name, description, parameters }) => ({ name, description, parameters })), signal })) {
      if (ev.type === 'text') onEvent({ type: 'text', delta: ev.delta, agent: profile.name });
      else if (ev.type === 'thinking') onEvent({ type: 'thinking', delta: ev.delta, agent: profile.name });
      else {
        done = ev;
        usage.inputTokens += ev.usage.inputTokens;
        usage.outputTokens += ev.usage.outputTokens;
      }
    }
    if (!done) throw new Error('模型流意外结束');
    push(done.message);
    onEvent({ type: 'usage', ...usage });
    finalText = done.message.content || finalText;

    const calls = done.message.toolCalls ?? [];
    if (calls.length === 0) {
      if (done.stopReason === 'max_tokens') {
        push({ role: 'user', content: '（输出被截断，请从中断处继续。）' });
        continue;
      }
      const stop = await deps.hooks.fire('Stop', { session_id: sessionId, last_message: done.message.content });
      if (stop.blocked && step < maxSteps - 1) {
        push({ role: 'user', content: `<stop-hook>\n${stop.reason ?? '请继续完成任务'}\n</stop-hook>` });
        continue;
      }
      break;
    }

    for (const call of calls) {
      const result = await executeTool(deps, toolMap, call, { sessionId, cwd: opts.cwd, signal, depth, agentName: profile.name, onEvent });
      push({ role: 'tool', toolCallId: call.id, name: call.name, content: result.text, ...(result.isError ? { isError: true } : {}) });
    }
  }

  onEvent({ type: 'done', text: finalText, agent: profile.name });
  return { sessionId, text: finalText, usage };
}

async function executeTool(
  deps: AgentDeps,
  toolMap: Map<string, ToolDefinition>,
  call: ToolCall,
  c: { sessionId: string; cwd: string; signal: AbortSignal; depth: number; agentName: string; onEvent: (e: AgentEvent) => void },
): Promise<{ text: string; isError?: boolean }> {
  const agent = c.agentName;
  c.onEvent({ type: 'tool_start', id: call.id, name: call.name, input: call.input, agent });
  const finish = (text: string, isError = false) => {
    const clipped = text.length > 60_000 ? `${text.slice(0, 60_000)}\n…[已截断 ${text.length - 60_000} 字符]` : text;
    c.onEvent({ type: 'tool_end', id: call.id, name: call.name, isError, output: clipped, agent });
    return { text: clipped, ...(isError ? { isError: true } : {}) };
  };

  const tool = toolMap.get(call.name);
  if (!tool) return finish(`未知工具：${call.name}`, true);
  if ('__invalid_json' in call.input) return finish('工具参数不是合法 JSON，请重新生成参数', true);

  const approve = async (req: ApprovalRequest): Promise<boolean> => {
    if (!deps.approver) return false;
    const id = randomUUID();
    c.onEvent({ type: 'approval', id, request: req });
    return deps.approver(req, id);
  };

  const { decision, reason } = decide(deps.policy, tool, call.input);
  if (decision === 'deny') return finish(`权限拒绝：${reason}`, true);
  if (decision === 'ask') {
    const ok = await approve({ tool: tool.name, summary: tool.describe?.(call.input) ?? tool.name, detail: JSON.stringify(call.input, null, 2).slice(0, 4000), reason });
    if (!ok) return finish('用户拒绝了该操作。请换一种方式或询问用户。', true);
  }

  const pre = await deps.hooks.fire('PreToolUse', { session_id: c.sessionId, tool_name: tool.name, tool_input: call.input }, tool.name);
  if (pre.blocked) return finish(`被 PreToolUse hook 阻断：${pre.reason}`, true);

  const ctx: ToolContext = {
    sessionId: c.sessionId,
    cwd: c.cwd,
    signal: c.signal,
    depth: c.depth,
    agentName: agent,
    progress: (text) => c.onEvent({ type: 'tool_progress', id: call.id, text, agent }),
    approve,
  };
  let result: { text: string; isError?: boolean };
  try {
    result = await tool.execute(call.input, ctx);
  } catch (error) {
    if (c.signal.aborted) throw error;
    result = { text: `工具执行异常：${error instanceof Error ? error.message : String(error)}`, isError: true };
  }

  const post = await deps.hooks.fire('PostToolUse', { session_id: c.sessionId, tool_name: tool.name, tool_input: call.input, tool_response: result.text.slice(0, 20_000) }, tool.name);
  if (post.blocked) result = { text: `${result.text}\n\n[PostToolUse hook 反馈] ${post.reason}`, isError: true };
  else if (post.additionalContext) result = { ...result, text: `${result.text}\n\n[hook] ${post.additionalContext}` };
  return finish(result.text, Boolean(result.isError));
}
