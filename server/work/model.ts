/**
 * 领域模型（见 docs/design/2026-12-02-v0.3-superagent.md）：来源 → 触发 → 评估 → 工单 → 汇报。
 * 只有这 5 个概念；业务需求变成它们的属性或提示词，不新增概念。
 */

/** 触发者：来源给出的身份，不跨来源映射 */
export interface Actor {
  readonly id: string;
  readonly name?: string;
  readonly kind: 'person' | 'bot' | 'system';
}

/** 回复地址：来源自己定义（飞书 = 会话 + 消息） */
export interface ChannelAddress {
  readonly source: string;
  readonly [key: string]: unknown;
}

/** 一条不可变事件 */
export interface Trigger {
  readonly id: string;
  readonly source: string;
  /** 来源内的唯一 id（幂等） */
  readonly externalId: string;
  /** 线程：来源定义哪些触发属于同一件事，如 chat:<id>、feishu:<root>、schedule:<rule>:<date> */
  readonly thread: string;
  readonly actor: Actor;
  readonly text: string;
  /** 是否直接对它说（私聊 / @ / 对话框） */
  readonly addressed: boolean;
  readonly ts: number;
  /** 规则触发（定时）时的规则 id */
  readonly ruleId?: string;
  readonly channel?: ChannelAddress;
  readonly meta?: Record<string, unknown>;
}

export type DecisionOutcome = 'accept' | 'record' | 'ignore';
export type Strength = 'explicit' | 'inferred';

export interface Decision {
  readonly id: string;
  readonly thread: string;
  readonly triggerIds: readonly string[];
  readonly outcome: DecisionOutcome;
  readonly strength: Strength;
  readonly ruleId?: string;
  /** 理由（给人看的一句话） */
  readonly reason: string;
  /** record 时：本来会做什么、交给谁 */
  readonly wouldDo?: string;
  readonly assignee?: string;
  readonly ticketId?: string;
  readonly ts: number;
  /** record / ignore 被你处理掉（开始做 / 忽略）后不再出现在收件箱 */
  resolved?: 'started' | 'dismissed';
}

/** 授权：接单时确定，不可变 */
export interface Mandate {
  readonly strength: Strength;
  readonly actor: Actor;
  readonly source: string;
  readonly ruleId?: string;
  readonly ruleName?: string;
  /** 授权范围：一句话 */
  readonly scope: string;
}

export type ReportStatus = 'progress' | 'question' | 'ready' | 'blocked' | 'failed' | 'dropped';

export interface Report {
  readonly id: string;
  readonly status: ReportStatus;
  /** 汇报时的负责人 */
  readonly by?: string;
  readonly summary: string;
  /** status = question 时：一个具体问题，可带选项 */
  readonly question?: { readonly text: string; readonly options?: readonly string[] };
  readonly ts: number;
}

/** 交给执行器的输入（人的消息、规则说明、恢复说明） */
export interface Input {
  readonly id: string;
  readonly text: string;
  readonly actor: Actor;
  readonly triggerId?: string;
  readonly ts: number;
}

export type TicketEventKind = 'created' | 'message' | 'report' | 'accepted' | 'returned' | 'stopped' | 'ended' | 'resumed' | 'retried' | 'interrupted' | 'replied' | 'handoff';

export interface TicketEvent {
  readonly ts: number;
  readonly kind: TicketEventKind;
  readonly text?: string;
  readonly actor?: Actor;
}

export interface Ticket {
  readonly id: string;
  title: string;
  readonly origin: { readonly source: string; readonly thread: string; readonly triggerId: string; readonly decisionId: string };
  /** 订阅的线程：这些线程上人的新消息会直接送到本工单 */
  threads: string[];
  channel?: ChannelAddress;
  readonly mandate: Mandate;
  /** 负责人：团队里的一名成员（agents/*.md 的 name） */
  assignee: string;
  /** 每位成员在这项工作上的会话（同一工作目录）；交接回来时接着原会话 */
  runs: { agent: string; sessionId: string; at: number }[];
  /** 当前负责人的会话 */
  sessionId?: string;
  /** 产出物：成员保存的文档、写入的文件（由执行器从工具调用中捕获，不靠模型自述） */
  artifacts?: Artifact[];
  /** 每位成员每一轮的最终回复（最近 20 条） */
  outputs?: { agent: string; text: string; ts: number }[];
  /** 执行状态：none 未开始 / queued 等待槽位 / running 执行中 / idle 本轮结束 */
  run: 'none' | 'queued' | 'running' | 'idle';
  pending: Input[];
  reports: Report[];
  events: TicketEvent[];
  /** 最近一次投递给执行器失败的原因 */
  deliveryError?: string;
  ended?: { at: number; by: 'person' | 'executor' | 'system'; outcome: 'done' | 'stopped' | 'dropped'; reason?: string };
  readonly createdAt: number;
  updatedAt: number;
}

export interface Artifact {
  readonly kind: 'doc' | 'file';
  /** 文档 id 或 /workspace 下的路径 */
  readonly ref: string;
  readonly title: string;
  readonly by: string;
  readonly ts: number;
}

/**
 * 交付物：验收时直接展示给人看的东西。
 * 汇报“待验收”的人如果不是产出者（例如审查员核查后汇报），交付物取产出者的产出，汇报内容作为审查结论。
 */
export interface Deliverable {
  readonly producer: string;
  readonly text: string;
  readonly docs: readonly { id: string; title: string }[];
  readonly files: readonly { path: string }[];
  readonly verdict?: { by: string; summary: string };
  /** 读取文件用的会话（整项工作共享这一个工作目录） */
  readonly workspaceSession?: string;
}

export function deliverableOf(t: Ticket): Deliverable {
  const last = t.reports.at(-1);
  const reporter = last?.by ?? t.assignee;
  const outputs = t.outputs ?? [];
  const arts = t.artifacts ?? [];
  // 工作是交接到汇报人手里的（汇报人不是第一位负责人）：产出者 = 最近一位留下产出（回复或产出物）的其他成员。
  // 交接那一轮的回复常常是空的，所以不能只看回复。
  const handedOver = (t.runs?.length ?? 0) > 1 && t.runs[0]?.agent !== reporter;
  const contributions = [...outputs.filter((o) => o.text.trim()).map((o) => ({ agent: o.agent, ts: o.ts })), ...arts.map((a) => ({ agent: a.by, ts: a.ts }))].filter((c) => c.agent !== reporter).sort((a, b) => a.ts - b.ts);
  const producer = handedOver && contributions.length ? (contributions.at(-1)?.agent as string) : reporter;
  const own = [...outputs].reverse().find((o) => o.agent === producer && o.text.trim());
  const latest = <T extends Artifact>(list: T[]) => [...new Map(list.map((a) => [a.ref, a])).values()];
  return {
    producer,
    text: own?.text ?? (producer === reporter ? (last?.summary ?? '') : ''),
    docs: latest(arts.filter((a) => a.kind === 'doc')).map((a) => ({ id: a.ref, title: a.title })),
    files: latest(arts.filter((a) => a.kind === 'file')).map((a) => ({ path: a.ref })),
    ...(producer !== reporter && last ? { verdict: { by: reporter, summary: last.summary } } : {}),
    ...(t.runs?.[0] ? { workspaceSession: t.runs[0].sessionId } : {}),
  };
}

/**
 * 工单阶段：只看“在等谁、等什么”。自上而下第一条命中即是（类别互斥且覆盖全部情况）。
 */
export type Stage = 'answer' | 'review' | 'blocked' | 'failed' | 'queued' | 'working' | 'idle' | 'ended';

export const STAGE_LABEL: Record<Stage, string> = {
  answer: '等你回答',
  review: '待你验收',
  blocked: '受阻',
  failed: '失败',
  queued: '排队中',
  working: '进行中',
  idle: '等待新消息',
  ended: '已结束',
};

/** 需要人的阶段（收件箱只放这些） */
export const PERSON_STAGES: ReadonlySet<Stage> = new Set(['answer', 'review', 'blocked', 'failed']);

export function latestReport(t: Ticket): Report | undefined {
  return t.reports.at(-1);
}

/** 最新汇报之后是否有人发过消息（有则汇报不再要求人处理） */
function personSpokeSince(t: Ticket, ts: number): boolean {
  return t.events.some((e) => e.ts > ts && (e.kind === 'message' || e.kind === 'returned') && e.actor?.kind === 'person');
}

export function stageOf(t: Ticket): Stage {
  if (t.ended) return 'ended';
  if (t.run === 'running') return 'working';
  if (t.run === 'queued' || t.pending.length) return 'queued';
  const r = latestReport(t);
  if (r && !personSpokeSince(t, r.ts)) {
    if (r.status === 'question') return 'answer';
    if (r.status === 'ready') return 'review';
    if (r.status === 'blocked') return 'blocked';
    if (r.status === 'failed') return 'failed';
  }
  if (t.run === 'none') return 'queued';
  return 'idle';
}

/**
 * 通知：主对话里的一行事件（飞书来了请求、规则到点、派出了工作、工作需要你……）。
 * 界面按时间穿插在对话中；主 Agent 在下一轮把未读通知作为上下文读取，不额外触发模型调用。
 */
export type NoticeKind = 'request' | 'rule' | 'ignored' | 'work_started' | 'work_report' | 'work_ended' | 'suggestion' | 'replied';

export interface Notice {
  readonly id: string;
  readonly ts: number;
  readonly kind: NoticeKind;
  readonly text: string;
  readonly actor?: Actor;
  readonly source?: string;
  readonly triggerId?: string;
  readonly workId?: string;
  readonly decisionId?: string;
  readonly status?: ReportStatus;
}

/** 主 Agent 的运行状态（全局一个） */
export interface MainState {
  sessionId?: string;
  run: 'idle' | 'running';
  pending: Input[];
  /** 已读到的通知时间点 */
  noticesSeen: number;
}
