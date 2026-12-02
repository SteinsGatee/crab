export type ThemeMode = 'auto' | 'light' | 'dark';

export type NavId = 'workbench' | 'memory' | 'skills' | 'improve' | 'main' | 'work' | 'team' | 'sources' | 'settings';

export interface ModelInfo {
  id: string;
  label: string;
  provider?: string;
  ready: boolean;
  missingKey?: string;
}

export interface AgentInfo {
  name: string;
  description?: string;
}

export interface TeamMemberInfo {
  name: string;
  description?: string;
  agent?: string;
  prompt?: string;
  dependsOn: string[];
  model?: string;
}

export interface TeamInfo {
  name: string;
  description?: string;
  lead?: string;
  model?: string;
  members: TeamMemberInfo[];
  stages: string[][];
}

export interface SkillArg {
  name: string;
  label: string;
  type?: 'text' | 'select' | 'date';
  default?: string;
  options?: string[];
}

export interface SkillInfo {
  name: string;
  title: string;
  description: string;
  category: string;
  icon: string;
  scope: 'builtin' | 'user' | 'project' | string;
  args: SkillArg[];
}

export interface SlashCommandInfo {
  name: string;
  description?: string;
  fill?: string;
}

export interface ToolCatalogItem {
  name: string;
  description: string;
  readOnly: boolean;
}

export interface PluginCatalogItem {
  name: string;
  description?: string;
}

export interface CatalogData {
  agents: AgentInfo[];
  teams: TeamInfo[];
  skills: SkillInfo[];
  commands: SlashCommandInfo[];
  tools: ToolCatalogItem[];
  plugins: PluginCatalogItem[];
}

export interface SessionSummary {
  id: string;
  title: string;
  agent: string;
  cwd?: string;
  updatedAt: number;
}

export interface ToolCallItem {
  id: string;
  name: string;
  input: Record<string, unknown>;
}

export interface TodoItem {
  content: string;
  status: 'pending' | 'in_progress' | 'completed' | string;
}

export type SessionRecord =
  | { t: 'meta'; ts: number; agent: string; cwd?: string }
  | { t: 'title'; ts: number; title: string }
  | { t: 'todo'; ts: number; todos: TodoItem[] }
  | { t: 'compact'; ts: number; summary?: string; dropped?: number; before?: number; after?: number }
  | {
      t: 'msg';
      ts: number;
      message:
        | { role: 'user'; content: string }
        | {
            role: 'assistant';
            content?: string;
            thinking?: string;
            toolCalls?: ToolCallItem[];
          }
        | {
            role: 'tool';
            toolCallId: string;
            content: string;
            isError?: boolean;
          };
    };

export interface ActiveRun {
  sessionId: string;
  startedAt: number;
  title?: string;
}

export interface ApprovalRequest {
  tool: string;
  reason: string;
  summary?: string;
  detail?: string;
}

export type AgentEvent =
  | { type: 'session'; sessionId: string; agent: string }
  | { type: 'text'; delta: string; agent?: string }
  | { type: 'thinking'; delta: string; agent?: string }
  | { type: 'tool_start'; id: string; name: string; input: Record<string, unknown>; agent?: string }
  | { type: 'tool_progress'; id: string; text: string; agent?: string }
  | { type: 'tool_end'; id: string; name: string; isError: boolean; output: string; agent?: string }
  | { type: 'approval'; id: string; request: ApprovalRequest; agent?: string }
  | { type: 'compacted'; before: number; after: number }
  | { type: 'todo'; todos: TodoItem[] }
  | { type: 'stage'; stage: number; members: string[]; agent?: string }
  | { type: 'usage'; inputTokens: number; outputTokens: number }
  | { type: 'error'; message: string; agent?: string }
  | { type: 'done'; text: string; agent?: string };

export interface WorkspaceFileEntry {
  path: string;
  dir: boolean;
  size: number;
}

export interface MemoryItem {
  id: number;
  ts: number;
  source: string;
  project?: string;
  title: string;
  content: string;
}

export interface MemoryStats {
  total: number;
  firstTs?: number;
  bySource: Record<string, number>;
  byDay: { day: string; count: number }[];
}

export interface DocSummary {
  id: number;
  title: string;
  kind: string;
  periodStart: number;
  periodEnd: number;
  createdAt: number;
}

export interface DocDetail extends DocSummary {
  content: string;
}

export interface EvalCase {
  id: string;
  input: string;
  expect: Record<string, unknown>;
}

export interface EvalSuite {
  name: string;
  description?: string;
  cases: EvalCase[];
}

export interface EvalCheck {
  name: string;
  pass: boolean;
  detail: string;
}

export interface EvalCaseResult {
  caseId: string;
  input: string;
  output?: string;
  error?: string;
  pass: boolean;
  score: number;
  durationMs: number;
  checks: EvalCheck[];
  tools: string[];
  sessionId?: string;
}

export interface EvalRunSummary {
  id: string;
  suite: string;
  model: string;
  passRate: number;
  avgScore: number;
  totalTokens: number;
  startedAt: number;
}

export interface EvalRunDetail extends EvalRunSummary {
  results: EvalCaseResult[];
}

export interface EvalCompare {
  base: EvalRunSummary;
  head: EvalRunSummary;
  cases: {
    caseId: string;
    base?: number;
    head?: number;
    delta: number;
    regressed: boolean;
  }[];
}

export interface FeedbackItem {
  id: string;
  sessionId: string;
  ts: number;
  rating: 'up' | 'down';
  input?: string;
  output?: string;
  comment?: string;
}

export interface ScheduleConfig {
  id: string;
  cron: string;
  action: 'skill' | 'prompt' | 'memory.collect' | string;
  skill?: string;
  prompt?: string;
  args?: Record<string, string>;
  enabled: boolean;
}

export interface ScheduleHistoryItem {
  id: string;
  ok: boolean;
  message: string;
  at: number;
}

export interface CrabConfig {
  defaultModel: string;
  smallModel: string;
  permissions: {
    sandbox: 'read-only' | 'workspace-write' | 'danger-full-access' | string;
    approval: 'untrusted' | 'on-request' | 'never' | string;
    network: boolean;
    allow: string[];
    deny: string[];
  };
  memory: {
    sources: Record<string, boolean>;
    gitRoots: string[];
    gitAuthorEmails: string[];
    blocklist: string[];
  };
  schedules: ScheduleConfig[];
}

export interface ConfigResponse {
  config: CrabConfig;
  secrets: Record<string, boolean>;
  sandbox: { backend: string };
}

// —— v0.4：主 Agent + 后台工作 ——

export interface Actor {
  id: string;
  name?: string;
  kind: 'person' | 'bot' | 'system';
}

export type WorkStage = 'answer' | 'review' | 'blocked' | 'failed' | 'queued' | 'working' | 'idle' | 'ended';
export type ReportStatus = 'progress' | 'question' | 'ready' | 'blocked' | 'failed' | 'dropped';

export interface WorkReport {
  id: string;
  status: ReportStatus;
  summary: string;
  question?: { text: string; options?: string[] };
  ts: number;
}

export interface WorkView {
  id: string;
  title: string;
  assignee: string;
  stage: WorkStage;
  source: string;
  actor: Actor;
  ruleName?: string;
  sessionId?: string;
  report?: WorkReport;
  createdAt: number;
  updatedAt: number;
  ended?: { at: number; by: string; outcome: 'done' | 'stopped' | 'dropped'; reason?: string };
}

export interface WorkEventItem {
  ts: number;
  kind: string;
  text?: string;
  actor?: Actor;
}

export interface WorkDetail extends Omit<WorkView, 'report' | 'actor' | 'source'> {
  stage: WorkStage;
  mandate: { strength: 'explicit' | 'inferred'; actor: Actor; source: string; ruleName?: string; scope: string };
  reports: WorkReport[];
  events: WorkEventItem[];
  run: 'none' | 'queued' | 'running' | 'idle';
  runs: { agent: string; sessionId: string; at: number }[];
  deliveryError?: string;
  deliverable: Deliverable;
  origin: { source: string; thread: string; triggerId: string; trigger: { text: string; actor: Actor; ts: number } | null };
  live: boolean;
}

export type NoticeKind = 'request' | 'rule' | 'ignored' | 'work_started' | 'work_report' | 'work_ended' | 'suggestion' | 'replied';

export interface Notice {
  id: string;
  ts: number;
  kind: NoticeKind;
  text: string;
  actor?: Actor;
  source?: string;
  triggerId?: string;
  workId?: string;
  decisionId?: string;
  status?: ReportStatus;
}

export interface Suggestion {
  id: string;
  reason: string;
  wouldDo?: string;
  ts: number;
}

export interface MainInfo {
  sessionId: string | null;
  running: boolean;
  pending: number;
  attention: { works: WorkView[]; suggestions: Suggestion[] };
  activity: { requests: number; started: number; ignored: number; ended: number; working: number };
}

export interface WorkRule {
  id: string;
  name: string;
  instruction: string;
  cron?: string;
  enabled: boolean;
  next?: number | null;
}

export interface SourceView {
  id: string;
  label: string;
  evaluates: boolean;
  status: { state: 'ok' | 'off' | 'error' | 'setup'; detail?: string };
  last24h: number | null;
  rules?: WorkRule[];
  feishu?: { enabled: boolean; appId: string; allowed: string[]; openChats: string[]; secretSet: boolean; botName?: string; botOpenId?: string };
  local?: {
    lastCollect: { at: number; added: number; errors: Record<string, string> } | null;
    stats: { total: number; bySource: Record<string, number>; lastTs?: number };
    sources: Record<string, boolean>;
  };
}

export interface WorkSettings {
  proactive: 'record' | 'act';
  concurrency: number;
  assessModel: string | null;
  rules: WorkRule[];
}

export type ServerWorkEvent =
  | { type: 'work'; work: WorkView }
  | { type: 'notice'; notice: Notice }
  | { type: 'main'; state: { sessionId?: string; running: boolean } };

export interface Member {
  name: string;
  title: string;
  avatar: string;
  description: string;
  tools: string[] | null;
  model: string | null;
  scope: string;
  working: number;
  queued: number;
  needsYou: number;
  done: number;
  total: number;
  recent: WorkView[];
}

export interface Deliverable {
  producer: string;
  text: string;
  docs: { id: string; title: string }[];
  files: { path: string }[];
  verdict?: { by: string; summary: string };
  workspaceSession?: string;
}
