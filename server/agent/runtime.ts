/**
 * AgentRuntime：把内核里的模型、工具、会话、沙箱、权限、hooks 组装成可运行的 Agent。
 * CLI、HTTP、桌面端、定时任务、专家团都通过它运行 Agent。
 */
import { platform } from 'node:os';
import type { ConfigStore } from '../core/config.ts';
import { homePath } from '../core/config.ts';
import type { Kernel } from '../core/kernel.ts';
import type { ModelRegistry } from '../llm/registry.ts';
import type { LocalSandbox, Workspace } from '../sandbox/sandbox.ts';
import { HookRunner } from './hooks.ts';
import { runAgent, type AgentDeps, type AgentProfile, type RunResult } from './loop.ts';
import { loadDefs, loadInstructions, type MdDef } from './markdown-defs.ts';
import type { PermissionPolicy } from './permissions.ts';
import type { SessionStore } from './session-store.ts';
import type { AgentEvent, ApprovalRequest } from './types.ts';

export const MAIN_AGENT_PROMPT = `你是 Crab，一个运行在用户电脑上的个人工作 Agent。你帮助用户完成软件工程、数据分析、文档写作、工作复盘（周报/日报）等任务。

工作方式：
- 先理解目标，必要时用 todo_write 维护任务清单；复杂任务拆分后逐项完成，并及时更新状态。
- 优先使用专用工具（read_file / edit_file / glob / grep），只有需要执行程序时才用 bash。
- 修改文件前先读取；edit_file 的 old_string 必须在文件中唯一。
- 交付物写入 /workspace/artifacts/，用户可以直接下载。
- 涉及“我之前做过什么 / 这周干了什么”的问题，先用 memory_search 检索工作记忆，并引用证据。
- 可以用 task 把独立的子任务交给子 Agent，减少主上下文占用。
- 回答简洁直接，用中文；给出结论时说明依据，不确定就说不确定。`;

export interface RunRequest {
  readonly agent?: string;
  readonly input: string;
  readonly sessionId?: string;
  readonly cwd?: string;
  /** project：把 cwd 作为 /workspace（CLI 默认）；session：每个会话独立工作区（桌面端默认） */
  readonly workspace?: 'project' | 'session';
  readonly model?: string;
  readonly signal?: AbortSignal;
  readonly depth?: number;
  onEvent(event: AgentEvent): void;
}

export class AgentRuntime {
  private readonly kernel: Kernel;
  readonly config: ConfigStore;
  readonly models: ModelRegistry;
  readonly sessions: SessionStore;
  readonly sandbox: LocalSandbox;
  private readonly bound = new Map<string, Workspace>();
  private readonly pending = new Map<string, (ok: boolean) => void>();
  /** CLI 交互式审批；HTTP 模式下为 undefined，走 pending + resolveApproval */
  interactiveApprover: ((req: ApprovalRequest) => Promise<boolean>) | undefined;
  /** 额外的系统上下文提供者（例如记忆插件注入“今日工作概况”） */
  private readonly contextProviders: ((profile: AgentProfile, cwd: string) => string)[] = [];

  constructor(kernel: Kernel, deps: { config: ConfigStore; models: ModelRegistry; sessions: SessionStore; sandbox: LocalSandbox }) {
    this.kernel = kernel;
    this.config = deps.config;
    this.models = deps.models;
    this.sessions = deps.sessions;
    this.sandbox = deps.sandbox;
  }

  addContextProvider(fn: (profile: AgentProfile, cwd: string) => string): () => void {
    this.contextProviders.push(fn);
    return () => {
      const i = this.contextProviders.indexOf(fn);
      if (i >= 0) this.contextProviders.splice(i, 1);
    };
  }

  toolNames(): string[] {
    return [...this.kernel.tools.keys()];
  }

  workspace(sessionId: string): Workspace {
    return this.bound.get(sessionId) ?? this.sandbox.workspace(sessionId);
  }

  policy(): PermissionPolicy {
    const p = this.config.load().permissions;
    return { sandbox: p.sandbox, approval: p.approval, allow: p.allow, deny: p.deny };
  }

  defs(kind: 'skills' | 'agents' | 'commands' | 'teams', cwd = process.cwd()): MdDef[] {
    return loadDefs(kind, cwd, homePath());
  }

  profiles(cwd = process.cwd()): AgentProfile[] {
    const main: AgentProfile = { name: 'crab', systemPrompt: MAIN_AGENT_PROMPT };
    return [main, ...this.defs('agents', cwd).map((d) => this.profileFromDef(d))];
  }

  profileFromDef(d: MdDef): AgentProfile {
    const tools = d.meta.tools;
    const list = Array.isArray(tools) ? tools.map(String) : typeof tools === 'string' && tools ? tools.split(',').map((s) => s.trim()) : undefined;
    return {
      name: d.name,
      systemPrompt: d.body || `你是 ${d.name}。${d.description}`,
      ...(list ? { tools: list } : {}),
      ...(typeof d.meta.model === 'string' && d.meta.model !== 'inherit' ? { model: d.meta.model } : {}),
    };
  }

  profile(name = 'crab', cwd = process.cwd()): AgentProfile {
    const p = this.profiles(cwd).find((x) => x.name === name);
    if (!p) throw new Error(`未找到 Agent：${name}（在 .crab/agents/ 或 ~/.crab/agents/ 下定义）`);
    return p;
  }

  systemContext(profile: AgentProfile, cwd: string): string {
    const cfg = this.config.load();
    const parts: string[] = [];
    const now = new Date();
    parts.push(
      `<environment>\n日期：${now.toLocaleDateString('zh-CN')} ${['周日', '周一', '周二', '周三', '周四', '周五', '周六'][now.getDay()]}\n平台：${platform()}\n工作目录：/workspace（宿主：${cwd}）\n沙箱：${cfg.permissions.sandbox}，网络：${cfg.permissions.network ? '允许' : '禁止'}，后端：${this.sandbox.backend}\n</environment>`,
    );
    const instructions = loadInstructions(cwd, homePath());
    if (instructions.length) {
      parts.push(`<project-instructions>\n${instructions.map((i) => `# ${i.file}\n${i.content}`).join('\n\n')}\n</project-instructions>`);
    }
    const skills = this.defs('skills', cwd);
    if (skills.length && (!profile.tools || profile.tools.includes('skill'))) {
      parts.push(`<skills>\n以下技能可通过 skill 工具按需加载完整说明：\n${skills.map((s) => `- ${s.name}: ${s.description}`).join('\n')}\n</skills>`);
    }
    const agents = this.defs('agents', cwd);
    if (agents.length && (!profile.tools || profile.tools.includes('task'))) {
      parts.push(`<subagents>\ntask 工具可用的子 Agent：\n${agents.map((a) => `- ${a.name}: ${a.description}`).join('\n')}\n</subagents>`);
    }
    for (const fn of this.contextProviders) {
      const extra = fn(profile, cwd);
      if (extra) parts.push(extra);
    }
    return parts.join('\n\n');
  }

  /** HTTP / 桌面端审批回调 */
  resolveApproval(id: string, ok: boolean): boolean {
    const fn = this.pending.get(id);
    if (!fn) return false;
    this.pending.delete(id);
    fn(ok);
    return true;
  }

  deps(): AgentDeps {
    const cfg = this.config.load();
    return {
      models: this.models,
      tools: this.kernel.tools,
      sessions: this.sessions,
      policy: this.policy(),
      hooks: new HookRunner(cfg.hooks, process.cwd()),
      approver: (req, id) => {
        if (this.interactiveApprover) return this.interactiveApprover(req);
        return new Promise<boolean>((resolve) => {
          this.pending.set(id, resolve);
          // 10 分钟无人处理视为拒绝
          setTimeout(() => this.resolveApproval(id, false), 10 * 60_000).unref();
        });
      },
      systemContext: (p, cwd) => this.systemContext(p, cwd),
    };
  }

  async run(req: RunRequest): Promise<RunResult> {
    const cwd = req.cwd ?? process.cwd();
    const mode = req.workspace ?? 'session';
    const profile = this.profile(req.agent ?? 'crab', cwd);
    return runAgent(this.deps(), {
      profile,
      input: req.input,
      cwd,
      ...(req.sessionId ? { sessionId: req.sessionId } : {}),
      ...(req.signal ? { signal: req.signal } : {}),
      ...(req.model ? { modelOverride: req.model } : {}),
      depth: req.depth ?? 0,
      onEvent: (e) => {
        if (e.type === 'session' && mode === 'project' && !this.bound.has(e.sessionId)) {
          this.bound.set(e.sessionId, this.sandbox.bindProject(e.sessionId, cwd));
        }
        req.onEvent(e);
      },
    });
  }

  /** 以指定 profile 运行（专家团成员、子 Agent 使用） */
  async runProfile(profile: AgentProfile, req: Omit<RunRequest, 'agent'>): Promise<RunResult> {
    const cwd = req.cwd ?? process.cwd();
    return runAgent(this.deps(), {
      profile,
      input: req.input,
      cwd,
      ...(req.sessionId ? { sessionId: req.sessionId } : {}),
      ...(req.signal ? { signal: req.signal } : {}),
      ...(req.model ? { modelOverride: req.model } : {}),
      depth: req.depth ?? 1,
      onEvent: req.onEvent,
    });
  }

  /** 共享工作区：子 Agent / 专家团成员与父会话共用同一个 /workspace */
  shareWorkspace(childSessionId: string, parentSessionId: string): void {
    this.bound.set(childSessionId, this.workspace(parentSessionId));
  }
}
