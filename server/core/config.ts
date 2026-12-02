/**
 * 配置与密钥：
 * - 普通配置：$CRAB_HOME/config.json（可提交到个人 dotfiles）
 * - 密钥：$CRAB_HOME/secrets.json，权限 0600、原子写入，前端只拿到“是否已配置”，永不回传明文（借鉴记忆面包）。
 * - 项目级配置：<project>/.crab/settings.json 覆盖用户级（借鉴 Claude Code settings 分层）。
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

export interface ModelProfile {
  /** 唯一 id，例如 claude-opus-5-5、deepseek-chat */
  readonly id: string;
  readonly label?: string;
  readonly provider: 'anthropic' | 'openai' | 'deepseek' | 'openai-compatible';
  /** 实际请求的模型名，默认与 id 相同 */
  readonly model?: string;
  readonly baseUrl?: string;
  /** 从 secrets.json 读取的密钥名，例如 ANTHROPIC_API_KEY */
  readonly apiKeyRef?: string;
  readonly effort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max';
  readonly maxTokens?: number;
  readonly headers?: Record<string, string>;
}

export interface HookSpec {
  /** 工具名匹配（正则），仅 PreToolUse / PostToolUse 生效 */
  readonly matcher?: string;
  readonly command: string;
  readonly timeoutMs?: number;
}

/** 规则：你用一句话写下的主动工作（提示词，不是开关）；带 cron 的规则由“定时”来源触发 */
export interface WorkRule {
  id: string;
  name: string;
  instruction: string;
  cron?: string;
  enabled: boolean;
}

export interface WorkConfig {
  /** 主动工作（没人直接要求、由规则触发的工作）：record 只记录“本来会做什么”；act 直接开工 */
  proactive: 'record' | 'act';
  rules: WorkRule[];
  /** 同时执行的工单数 */
  concurrency: number;
  /** 研判模型（判断要不要接单），默认 smallModel */
  assessModel?: string;
  feishu: {
    enabled: boolean;
    appId: string;
    /** 允许直接向它提需求的人（open_id）；"*" 表示所有人 */
    allowed: string[];
    /** 对所有人开放的群（chat_id），群里 @ 它即可提需求 */
    openChats: string[];
  };
}

export interface CrabConfig {
  work: WorkConfig;
  defaultModel: string;
  /** 便宜模型：用于压缩、标题、记忆提炼、子 Agent 默认 */
  smallModel: string;
  models: ModelProfile[];
  permissions: {
    /** Codex 式沙箱：read-only | workspace-write | danger-full-access */
    sandbox: 'read-only' | 'workspace-write' | 'danger-full-access';
    /** Codex 式审批：untrusted（除只读外都问）| on-request（越权/写入时问）| never */
    approval: 'untrusted' | 'on-request' | 'never';
    /** Claude Code 式规则：如 "bash(git status*)"、"read_file" */
    allow: string[];
    deny: string[];
    network: boolean;
  };
  hooks: Partial<Record<'PreToolUse' | 'PostToolUse' | 'UserPromptSubmit' | 'Stop' | 'SessionStart', HookSpec[]>>;
  mcpServers: Record<string, { command: string; args?: string[]; env?: Record<string, string>; disabled?: boolean }>;
  memory: {
    sources: { git: boolean; shell: boolean; claudeCode: boolean; codex: boolean; crab: boolean; browser: boolean; apps: boolean };
    gitRoots: string[];
    gitAuthorEmails: string[];
    /** 命中即丢弃的项目路径/关键词（隐私黑名单） */
    blocklist: string[];
    retentionDays: number;
    collectIntervalMinutes: number;
  };
  report: { language: 'zh' | 'en'; template?: string; outputDir?: string };
  server: { port: number };
}

export const DEFAULT_MODELS: ModelProfile[] = [
  { id: 'claude-opus-5-5', label: 'Claude Opus 5.5', provider: 'anthropic', apiKeyRef: 'ANTHROPIC_API_KEY', effort: 'high' },
  { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5', provider: 'anthropic', apiKeyRef: 'ANTHROPIC_API_KEY', effort: 'medium' },
  { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5', provider: 'anthropic', apiKeyRef: 'ANTHROPIC_API_KEY', effort: 'low' },
  { id: 'gpt-5.5', label: 'GPT-5.5', provider: 'openai', baseUrl: 'https://api.openai.com/v1', apiKeyRef: 'OPENAI_API_KEY' },
  { id: 'gpt-5.4-mini', label: 'GPT-5.4 mini', provider: 'openai', baseUrl: 'https://api.openai.com/v1', apiKeyRef: 'OPENAI_API_KEY' },
  { id: 'deepseek-chat', label: 'DeepSeek Chat', provider: 'deepseek', baseUrl: 'https://api.deepseek.com/v1', apiKeyRef: 'DEEPSEEK_API_KEY' },
  { id: 'deepseek-reasoner', label: 'DeepSeek Reasoner', provider: 'deepseek', baseUrl: 'https://api.deepseek.com/v1', apiKeyRef: 'DEEPSEEK_API_KEY' },
];

export function defaultConfig(): CrabConfig {
  const home = homedir();
  return {
    defaultModel: 'claude-opus-5-5',
    smallModel: 'claude-haiku-5-5',
    work: {
      proactive: 'record',
      rules: [
        {
          id: 'weekly',
          name: '周报',
          instruction: '根据本周工作记忆起草周报（使用 weekly-report 技能），完成后交给我验收。',
          cron: '0 17 * * 5',
          enabled: true,
        },
      ],
      concurrency: 3,
      feishu: { enabled: false, appId: '', allowed: [], openChats: [] },
    },
    models: DEFAULT_MODELS,
    permissions: { sandbox: 'workspace-write', approval: 'on-request', allow: [], deny: [], network: false },
    hooks: {},
    mcpServers: {},
    memory: {
      sources: { git: true, shell: true, claudeCode: true, codex: true, crab: true, browser: true, apps: true },
      gitRoots: [join(home, 'Documents', 'workspace')],
      gitAuthorEmails: [],
      blocklist: ['1password', 'bitwarden', 'keychain', '.ssh', 'bank'],
      retentionDays: 180,
      collectIntervalMinutes: 30,
    },
    report: { language: 'zh' },
    server: { port: 3780 },
  };
}

export function crabHome(): string {
  return process.env.CRAB_HOME?.trim() || join(homedir(), '.crab');
}

export function homePath(...parts: string[]): string {
  return join(crabHome(), ...parts);
}

export function ensureDir(dir: string): string {
  mkdirSync(dir, { recursive: true });
  return dir;
}

function readJson<T>(file: string): T | undefined {
  if (!existsSync(file)) return undefined;
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as T;
  } catch (error) {
    throw new Error(`配置文件 ${file} 不是合法 JSON`, { cause: error });
  }
}

export function atomicWrite(file: string, content: string, mode = 0o644): void {
  ensureDir(dirname(file));
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, content, { mode });
  renameSync(tmp, file);
  chmodSync(file, mode);
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** 深合并：对象递归合并，数组/标量整体覆盖。 */
export function deepMerge<T>(base: T, patch: unknown): T {
  if (!isPlainObject(base) || !isPlainObject(patch)) return (patch ?? base) as T;
  const out: Record<string, unknown> = { ...base };
  for (const [k, v] of Object.entries(patch)) {
    out[k] = isPlainObject(v) && isPlainObject(out[k]) ? deepMerge(out[k], v) : v;
  }
  return out as T;
}

export class ConfigStore {
  private cached: CrabConfig | null = null;
  private readonly projectDir: string;

  constructor(projectDir = process.cwd()) {
    this.projectDir = projectDir;
  }

  get file(): string {
    return homePath('config.json');
  }

  load(): CrabConfig {
    if (this.cached) return this.cached;
    let cfg = defaultConfig();
    cfg = deepMerge(cfg, readJson(this.file) ?? {});
    cfg = deepMerge(cfg, readJson(join(this.projectDir, '.crab', 'settings.json')) ?? {});
    this.cached = cfg;
    return cfg;
  }

  /** 写回用户级配置（只写 patch 合并后的结果，不包含项目级覆盖）。 */
  update(patch: unknown): CrabConfig {
    const current = readJson<Record<string, unknown>>(this.file) ?? {};
    atomicWrite(this.file, `${JSON.stringify(deepMerge(current, patch), null, 2)}\n`);
    this.cached = null;
    return this.load();
  }

  reload(): CrabConfig {
    this.cached = null;
    return this.load();
  }
}

export class SecretStore {
  get file(): string {
    return homePath('secrets.json');
  }

  private readAll(): Record<string, string> {
    return readJson<Record<string, string>>(this.file) ?? {};
  }

  /** 环境变量优先，其次 secrets.json。 */
  get(name: string): string | undefined {
    const env = process.env[name]?.trim();
    if (env) return env;
    const v = this.readAll()[name];
    return v?.trim() || undefined;
  }

  set(name: string, value: string): void {
    if (!/^[A-Z][A-Z0-9_]{1,63}$/.test(name)) throw new Error(`非法密钥名：${name}`);
    const all = this.readAll();
    if (value) all[name] = value;
    else delete all[name];
    atomicWrite(this.file, `${JSON.stringify(all, null, 2)}\n`, 0o600);
  }

  /** 只返回是否已配置，绝不返回明文。 */
  status(): Record<string, boolean> {
    const all = this.readAll();
    const names = new Set([...Object.keys(all), 'ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'DEEPSEEK_API_KEY']);
    const out: Record<string, boolean> = {};
    for (const n of names) out[n] = Boolean(this.get(n));
    return out;
  }
}
