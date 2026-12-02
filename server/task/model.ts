/** 任务闭环的数据模型：执行 → 检查 → 复盘 → 沉淀 → 复用。 */

export type TaskStatus = 'queued' | 'running' | 'done' | 'failed' | 'stopped';
export type Phase = 'triage' | 'recall' | 'skill' | 'plan' | 'execute' | 'check' | 'repair' | 'deliver' | 'reflect' | 'done';
export type StepStatus = 'pending' | 'running' | 'done' | 'failed' | 'skipped';

export interface PlanStep {
  id: string;
  title: string;
  detail?: string;
  /** 这一步完成的判据（给模型看，也给人看） */
  check?: string;
  status: StepStatus;
  note?: string;
}

export interface Outline {
  /** 第几版计划；revise 一次加一 */
  version: number;
  goal: string;
  constraints: string[];
  steps: PlanStep[];
  deliverables: { name: string; pattern: string }[];
  /** 生成该版计划的原因（初版 / revise 理由） */
  reason?: string;
}

export interface CheckSpec {
  readonly type: string;
  readonly [key: string]: unknown;
}

export interface CheckResult {
  readonly id: string;
  readonly label: string;
  readonly ok: boolean;
  readonly detail: string;
  /** rule：确定性检查；judge：模型评审；memory：由记忆约定派生的检查 */
  readonly kind: 'rule' | 'judge' | 'memory';
  readonly origin?: string;
  /** contains / not_contains 命中的原文片段（仲裁与界面展示用） */
  readonly samples?: string[];
  /** 软检查被仲裁判定为“检查本身有误”而作废 */
  readonly voided?: string;
}

export interface ArtifactInfo {
  readonly path: string;
  readonly size: number;
  readonly sha256: string;
  readonly mime: string;
  readonly mtime: number;
}

export interface UsedMemory {
  readonly id: number;
  readonly scope: string;
  readonly kind: string;
  readonly subject: string;
  readonly content: string;
  readonly why: string;
}

export interface TaskMetrics {
  durationMs: number;
  /** 第一次检查就全部通过 */
  firstPass: boolean;
  repairRounds: number;
  planRevisions: number;
  toolCalls: number;
  toolErrors: number;
  /** 用户介入：补充、纠正、重试、叫停 */
  interventions: number;
  /** 本任务里用户重复说了已经记住的事 */
  repeatCorrections: number;
  memoriesUsed: number;
  inputTokens: number;
  outputTokens: number;
}

export interface Task {
  readonly id: string;
  title: string;
  input: string;
  status: TaskStatus;
  phase: Phase;
  complexity: 'simple' | 'complex';
  kind: 'task' | 'memory' | 'question';
  project?: string;
  skill?: string;
  skillVersion?: number;
  skillWhy?: string;
  sessionId?: string;
  outline?: Outline;
  /** 规划时由约束 / 记忆派生的规则检查 */
  planChecks?: CheckSpec[];
  /** 被判定为“检查本身有误”而作废的检查（规划时矛盾检测 / 执行后仲裁） */
  voidedChecks?: { label: string; origin: string; reason: string }[];
  checks: CheckResult[];
  artifacts: ArtifactInfo[];
  memories: UsedMemory[];
  inputs: string[];
  answer?: string;
  error?: { step?: string; phase: Phase; message: string };
  metrics: TaskMetrics;
  /** 复盘结果：沉淀了什么、门禁结论 */
  learned?: { facts: { id: number; action: string; content: string; status: string }[]; skill?: { name: string; version?: number; decision: string; reason: string }; summary: string };
  parentId?: string;
  readonly createdAt: number;
  updatedAt: number;
}

export type TaskEventType =
  | 'phase'
  | 'triage'
  | 'memory'
  | 'remember'
  | 'skill'
  | 'plan'
  | 'revise'
  | 'step'
  | 'text'
  | 'tool'
  | 'check'
  | 'artifact'
  | 'message'
  | 'error'
  | 'learn'
  | 'status';

export interface TaskEvent {
  readonly seq: number;
  readonly taskId: string;
  readonly ts: number;
  readonly type: TaskEventType;
  readonly data: Record<string, unknown>;
}

export function emptyMetrics(): TaskMetrics {
  return { durationMs: 0, firstPass: false, repairRounds: 0, planRevisions: 0, toolCalls: 0, toolErrors: 0, interventions: 0, repeatCorrections: 0, memoriesUsed: 0, inputTokens: 0, outputTokens: 0 };
}
