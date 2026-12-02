/** 工作台（任务闭环）的前端类型，与 server/task/model.ts 对齐。 */

export type TaskStatus = 'queued' | 'running' | 'done' | 'failed' | 'stopped';
export type Phase = 'triage' | 'recall' | 'skill' | 'plan' | 'execute' | 'check' | 'repair' | 'deliver' | 'reflect' | 'done';
export type StepStatus = 'pending' | 'running' | 'done' | 'failed' | 'skipped';

export interface PlanStep {
  id: string;
  title: string;
  detail?: string;
  check?: string;
  status: StepStatus;
  note?: string;
}

export interface Outline {
  version: number;
  goal: string;
  constraints: string[];
  steps: PlanStep[];
  deliverables: { name: string; pattern: string }[];
  reason?: string;
}

export interface CheckResult {
  id: string;
  label: string;
  ok: boolean;
  detail: string;
  kind: 'rule' | 'judge' | 'memory';
  origin?: string;
  samples?: string[];
  voided?: string;
}

export interface ArtifactInfo {
  path: string;
  size: number;
  sha256: string;
  mime: string;
  mtime: number;
}

export interface UsedMemory {
  id: number;
  scope: string;
  kind: string;
  subject: string;
  content: string;
  why: string;
}

export interface TaskMetrics {
  durationMs: number;
  firstPass: boolean;
  repairRounds: number;
  planRevisions: number;
  toolCalls: number;
  toolErrors: number;
  interventions: number;
  repeatCorrections: number;
  memoriesUsed: number;
  inputTokens: number;
  outputTokens: number;
}

export interface Learned {
  facts: { id: number; action: string; content: string; status: string }[];
  skill?: { name: string; version?: number; decision: string; reason: string };
  summary: string;
}

export interface Task {
  id: string;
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
  voidedChecks?: { label: string; origin: string; reason: string }[];
  checks: CheckResult[];
  artifacts: ArtifactInfo[];
  memories: UsedMemory[];
  inputs: string[];
  answer?: string;
  error?: { step?: string; phase: Phase; message: string };
  metrics: TaskMetrics;
  learned?: Learned;
  createdAt: number;
  updatedAt: number;
}

export interface TaskSummary {
  id: string;
  title: string;
  status: TaskStatus;
  phase: Phase;
  complexity: 'simple' | 'complex';
  kind: Task['kind'];
  skill: string | null;
  skillVersion: number | null;
  project: string | null;
  steps: { done: number; total: number } | null;
  artifacts: number;
  memories: number;
  error: Task['error'] | null;
  metrics: TaskMetrics;
  createdAt: number;
  updatedAt: number;
}

export type TaskEventType = 'phase' | 'triage' | 'memory' | 'remember' | 'skill' | 'plan' | 'revise' | 'step' | 'text' | 'tool' | 'check' | 'artifact' | 'message' | 'error' | 'learn' | 'status';

export interface TaskEvent {
  seq: number;
  taskId: string;
  ts: number;
  type: TaskEventType;
  data: Record<string, any>;
}

export type FactStatus = 'active' | 'pending' | 'superseded' | 'expired' | 'deleted';

export interface Fact {
  id: number;
  kind: 'preference' | 'convention' | 'fact' | 'lesson';
  scope: string;
  subject: string;
  content: string;
  status: FactStatus;
  confidence: number;
  source: 'user' | 'correction' | 'reflection' | 'edit' | 'import';
  evidence: { taskId?: string; sessionId?: string; quote?: string; events?: number[]; note?: string };
  supersedes?: number;
  supersededBy?: number;
  validUntil?: number;
  useCount: number;
  successCount: number;
  failCount: number;
  repeatCount: number;
  lastUsed?: number;
  createdAt: number;
  updatedAt: number;
}

export interface FactLog {
  factId: number;
  ts: number;
  action: string;
  actor: string;
  detail: Record<string, any>;
}

export interface FactStats {
  active: number;
  pending: number;
  superseded: number;
  deleted: number;
  byKind: Record<string, number>;
  repeats: number;
}

export interface SkillVersion {
  v: number;
  createdAt: number;
  parent?: number;
  source: string;
  reason: string;
  evidence?: { taskIds?: string[]; lessons?: string[] };
  status: 'stable' | 'trial' | 'retired' | 'rolled-back';
  hash: string;
  note?: string;
}

export interface SkillRunStat {
  runs: number;
  ok: number;
  firstPass: number;
  avgRepairs: number;
  avgDurationMs: number;
}

export interface SkillState {
  name: string;
  active: number;
  stable: number;
  trial?: { v: number; runsLeft: number; baseline: { firstPassRate: number; avgRepairs: number; runs: number } };
  pinned?: number;
  versions: SkillVersion[];
}

export interface SkillCard {
  name: string;
  title: string;
  description: string;
  icon: string;
  category: string;
  triggers: string[];
  requires: string[];
  outputs: { pattern: string; desc: string }[];
  checks: number;
  state: SkillState;
  stats: SkillRunStat;
}

export interface MetricsBlock {
  tasks: number;
  successRate: number;
  firstPassRate: number;
  avgRepairs: number;
  avgToolErrors: number;
  avgInterventions: number;
  repeatCorrections: number;
  avgDurationMs: number;
  avgMemoriesUsed: number;
}

export interface RsiMetrics {
  overall: MetricsBlock;
  earlier: MetricsBlock;
  later: MetricsBlock;
  series: { i: number; id: string; title: string; skill: string | null; version: number | null; ok: boolean; firstPass: boolean; repairs: number; toolErrors: number; interventions: number; durationMs: number; memories: number; createdAt: number }[];
  bySkill: (MetricsBlock & { skill: string })[];
  memory: FactStats;
  learned: (Learned & { taskId: string; title: string; at: number })[];
  skills: { name: string; title: string; active: number; stable: number; trial: SkillState['trial'] | null; versions: number }[];
}

export const PHASE_LABEL: Record<Phase, string> = {
  triage: '理解需求',
  recall: '找回记忆',
  skill: '选择技能',
  plan: '制定大纲',
  execute: '执行中',
  check: '检查结果',
  repair: '修复中',
  deliver: '交付',
  reflect: '复盘沉淀',
  done: '完成',
};

export const STATUS_LABEL: Record<TaskStatus, string> = { queued: '排队中', running: '进行中', done: '已完成', failed: '失败', stopped: '已叫停' };

export function statusTone(s: TaskStatus): 'ok' | 'warn' | 'err' | 'muted' | 'info' {
  if (s === 'done') return 'ok';
  if (s === 'failed') return 'err';
  if (s === 'stopped') return 'muted';
  return 'info';
}

export const SCOPE_LABEL = (scope: string): string => {
  if (scope === 'global') return '全局';
  if (scope === 'env') return '环境';
  if (scope.startsWith('project:')) return `项目 · ${scope.slice(8)}`;
  if (scope.startsWith('skill:')) return `技能 · ${scope.slice(6)}`;
  return scope;
};

export const KIND_LABEL: Record<Fact['kind'], string> = { preference: '偏好', convention: '约定', fact: '事实', lesson: '经验' };
export const SOURCE_LABEL: Record<Fact['source'], string> = { user: '你说的', correction: '你纠正的', reflection: '复盘得出', edit: '你编辑的', import: '导入' };
export const FACT_STATUS_LABEL: Record<FactStatus, string> = { active: '生效', pending: '待确认', superseded: '已被取代', expired: '已过期', deleted: '已删除' };
