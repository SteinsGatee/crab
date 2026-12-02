/** 与模型厂商无关的消息、工具与事件词汇表。 */

export interface ToolCall {
  readonly id: string;
  readonly name: string;
  readonly input: Record<string, unknown>;
}

export type ChatMessage =
  | { readonly role: 'user'; readonly content: string }
  | {
      readonly role: 'assistant';
      readonly content: string;
      readonly toolCalls?: readonly ToolCall[];
      readonly thinking?: string;
      /**
       * 厂商原始内容块（例如 Anthropic 的 thinking / tool_use 块）。
       * 同一厂商回放时必须原样传回，保证 preserved thinking 不被破坏。
       */
      readonly raw?: { readonly provider: string; readonly model: string; readonly content: unknown };
    }
  | {
      readonly role: 'tool';
      readonly toolCallId: string;
      readonly name: string;
      readonly content: string;
      readonly isError?: boolean;
    };

export interface ToolSpec {
  readonly name: string;
  readonly description: string;
  readonly parameters: Record<string, unknown>;
}

export type LlmEvent =
  | { readonly type: 'text'; readonly delta: string }
  | { readonly type: 'thinking'; readonly delta: string }
  | {
      readonly type: 'done';
      readonly message: Extract<ChatMessage, { role: 'assistant' }>;
      readonly stopReason: 'end_turn' | 'tool_use' | 'max_tokens' | 'refusal' | 'other';
      readonly usage: { readonly inputTokens: number; readonly outputTokens: number };
    };

export interface ChatRequest {
  readonly system: string;
  readonly messages: readonly ChatMessage[];
  readonly tools?: readonly ToolSpec[];
  readonly signal?: AbortSignal;
  readonly maxTokens?: number;
}

export interface ChatModel {
  readonly id: string;
  readonly provider: string;
  stream(req: ChatRequest): AsyncIterable<LlmEvent>;
}

/** 工具执行上下文：由 Agent 循环注入，工具不直接依赖内核。 */
export interface ToolContext {
  readonly sessionId: string;
  readonly cwd: string;
  readonly signal: AbortSignal;
  /** 向 UI 推送工具过程输出（流式 stdout 等） */
  progress(text: string): void;
  /** 需要用户确认时调用；返回是否批准 */
  approve(request: ApprovalRequest): Promise<boolean>;
  /** 子 Agent 深度，用于限制递归 */
  readonly depth: number;
  readonly agentName: string;
}

export interface ApprovalRequest {
  readonly tool: string;
  readonly summary: string;
  readonly detail?: string;
  readonly reason: string;
}

export interface ToolResult {
  readonly text: string;
  readonly isError?: boolean;
}

export interface ToolDefinition extends ToolSpec {
  /** 只读工具在 read-only 沙箱和 untrusted 审批下也可直接运行 */
  readonly readOnly?: boolean;
  /** 用于权限规则匹配的摘要，如 bash 的命令行 */
  describe?(input: Record<string, unknown>): string;
  execute(input: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult>;
}

/** Agent 循环对外事件（CLI / HTTP SSE / 桌面端共用）。 */
export type AgentEvent =
  | { type: 'session'; sessionId: string; agent: string }
  | { type: 'text'; delta: string; agent?: string }
  | { type: 'thinking'; delta: string; agent?: string }
  | { type: 'tool_start'; id: string; name: string; input: Record<string, unknown>; agent?: string }
  | { type: 'tool_progress'; id: string; text: string; agent?: string }
  | { type: 'tool_end'; id: string; name: string; isError: boolean; output: string; agent?: string }
  | { type: 'approval'; id: string; request: ApprovalRequest }
  | { type: 'compacted'; before: number; after: number }
  | { type: 'todo'; todos: { content: string; status: string }[] }
  | { type: 'stage'; stage: number; members: string[]; agent?: string }
  | { type: 'usage'; inputTokens: number; outputTokens: number }
  | { type: 'error'; message: string; agent?: string }
  | { type: 'done'; text: string; agent?: string };
