/** 执行器（Agent harness）与研判器（小模型）。一个工单 = 一个会话 + 一个工作目录。 */
import type { AgentProfile } from '../agent/loop.ts';
import type { RunManager } from '../agent/run-manager.ts';
import type { AgentRuntime } from '../agent/runtime.ts';
import type { WorkRule } from '../core/config.ts';
import type { Assessment, Assessor, Executor, TurnResult, TurnTarget } from './engine.ts';
import type { Trigger } from './model.ts';

export const MAIN_PROMPT = `你是 Crab，用户的个人 super agent，也可以被团队成员在飞书里找到。你是唯一和人直接对话的 Agent。
原则：占用人最少的注意力，交付最多的价值。

# 你会收到
- 用户在主对话里说的话（直接在消息正文里）。
- <events>：来自其他来源的事件，每条带 trigger=<id>：飞书里有人找你、规则到点、可能命中规则的群消息。
- <notices>：后台工作的汇报（需要回答、待验收、受阻、失败、结束），供你了解进展。

# 怎么处理
- 能马上答的直接答：检索工作记忆、读文件、查资料，一两步就能完成的事自己做。
- 需要较长时间、要写文件 / 运行命令 / 改代码 / 产出文档的事，用 work_start 派给团队里最合适的成员，告诉用户一句话“已交给谁做什么”，然后保持可以继续对话。可以同时派多项工作。需要核查的交付，在 brief 里要求完成后交给 reviewer。
- 已有工作相关的新信息，用 work_message 转给它，不要重复开工作。用 work_list / work_read 了解进展。
- 飞书等外部来源的请求：简单问题用 reply(trigger, 文本) 直接回复；需要干活就 work_start 并带上 trigger，结果会自动回到原对话。无关或不该处理的用 ignore(trigger, 理由)。
- 规则到点：按规则说明 work_start（带上 trigger）。
- 不要转述后台工作的全部细节；只在用户需要决定或有结果时简短提一句。
- 回答简洁，用中文。不确定就说不确定。`;

export const WORKER_PROMPT = `
# 你在处理一项后台工作
你是 Crab 团队的一名成员，被指派负责这项工作，要把这一件事做完。原则：占用人最少的注意力，交付最多的价值。
- 只做授权范围内的事；需要设计决定、超出范围、或有不可逆的外部影响时，停下来问。
- 工作时保持安静，不汇报过程。
- 需要人时用 report 工具说明状态（这是唯一会打扰人的方式）：
  - question：需要人做一个决定。一次只问一个具体问题，能给选项就给选项。
  - ready：交付物完成，需要人验收。summary 写清交付了什么、在哪里、怎么验证。
  - blocked：缺权限、缺信息、依赖不可用，自己无法继续。
  - failed：尝试后失败。如实说明原因，不要掩饰。
  - dropped：发现无需处理（不可复现、已被解决等）。
- 普通问答直接回答即可，不需要 report。
- 诚实：草稿就说是草稿，没验证就说没验证，不为避免提问而绕过限制。
- 首次处理时可用 report 的 title 字段给这项工作起一个准确的短标题。
- 需要别的成员接手（例如请审查员核查、请工程师实现）时用 handoff，写清交接说明；交接后本轮结束，不要再汇报 ready。`;

/** 每位成员都有的协作工具 */
export const WORKER_EXTRA_TOOLS = ['report', 'handoff'];

/** 主 Agent 可用的工具：只读、记忆、查资料，以及派工 / 回复；写入和执行交给后台工作 */
export const MAIN_TOOLS = ['read_file', 'glob', 'grep', 'list_dir', 'web_fetch', 'skill', 'memory_search', 'memory_digest', 'memory_timeline', 'memory_note', 'memory_collect', 'doc_list', 'doc_read', 'work_start', 'work_message', 'work_stop', 'work_list', 'work_read', 'reply', 'ignore'];
export const MAIN_ONLY_TOOLS = ['work_start', 'work_message', 'work_stop', 'work_list', 'work_read', 'reply', 'ignore'];

export class AgentExecutor implements Executor {
  private readonly runtime: AgentRuntime;
  private readonly runs: RunManager;

  /** 团队名单（只含静态信息，保持系统提示稳定；负载用 work_list 查询） */
  private rosterText(): string {
    const defs = this.runtime.defs('agents');
    return `# 你的团队（work_start 的 assignee 从这里选）\n${defs.map((d) => `- ${d.name}（${String(d.meta.title ?? d.name)}）：${d.description}`).join('\n')}`;
  }

  /** 成员的角色：agents/<name>.md 的指令 + 团队协作说明；工具 = 定义的工具集 + 协作工具，去掉主 Agent 专属工具 */
  private workerProfile(agent: string, all: string[]): AgentProfile {
    const def = this.runtime.defs('agents').find((d) => d.name === agent);
    const base = this.runtime.profile('crab', process.cwd());
    const title = String(def?.meta.title ?? agent);
    const declared = def ? this.runtime.profileFromDef(def).tools : undefined;
    const tools = (declared ? [...declared, ...WORKER_EXTRA_TOOLS] : all).filter((t) => all.includes(t) && !MAIN_ONLY_TOOLS.includes(t));
    const model = typeof def?.meta.model === 'string' && def.meta.model !== 'inherit' ? def.meta.model : undefined;
    return {
      name: title,
      systemPrompt: `${def?.body ? `# 你的角色：${title}\n${def.body}` : base.systemPrompt}\n${WORKER_PROMPT}`,
      tools,
      ...(model ? { model } : {}),
    };
  }

  constructor(runtime: AgentRuntime, runs: RunManager) {
    this.runtime = runtime;
    this.runs = runs;
  }

  runTurn(target: TurnTarget, input: string, signal: AbortSignal, onSession?: (sessionId: string) => void, onArtifact?: (a: { kind: 'doc' | 'file'; ref: string; title: string }) => void): Promise<TurnResult> {
    const { runtime } = this;
    const base = runtime.profile('crab', process.cwd());
    const all = runtime.toolNames();
    const profile: AgentProfile =
      target.kind === 'main'
        ? { ...base, name: 'Crab', systemPrompt: `${MAIN_PROMPT}\n\n${this.rosterText()}`, tools: all.filter((t) => MAIN_TOOLS.includes(t) || t.startsWith('mcp__')) }
        : this.workerProfile(target.agent ?? 'engineer', all);
    const ticket = { title: target.title, sessionId: target.sessionId };
    // 同一项工作的所有成员共用一个工作目录（接手的人能看到前一位写的文件）
    const share = (sid: string) => {
      if (target.workspaceOf && target.workspaceOf !== sid) runtime.shareWorkspace(sid, target.workspaceOf);
    };
    if (target.sessionId) share(target.sessionId);
    const toolInputs = new Map<string, Record<string, unknown>>();
    return new Promise<TurnResult>((resolve, reject) => {
      let sessionId = ticket.sessionId;
      let text = '';
      const run = this.runs.start(async (r) => {
        r.title = ticket.title;
        signal.addEventListener('abort', () => r.controller.abort(), { once: true });
        const res = await runtime.runProfile(profile, {
          input,
          ...(ticket.sessionId ? { sessionId: ticket.sessionId } : {}),
          signal: r.controller.signal,
          depth: 0,
          onEvent: (e) => {
            if (e.type === 'tool_start') toolInputs.set(e.id, e.input);
            if (e.type === 'tool_end' && !e.isError && onArtifact) {
              const inp = toolInputs.get(e.id) ?? {};
              if ((e.name === 'write_file' || e.name === 'edit_file') && typeof inp.path === 'string') onArtifact({ kind: 'file', ref: inp.path, title: inp.path.split('/').pop() ?? inp.path });
              const doc = e.name === 'doc_save' ? /#(\d+)/.exec(e.output)?.[1] : undefined;
              if (doc) onArtifact({ kind: 'doc', ref: doc, title: String(inp.title ?? `文档 #${doc}`) });
            }
            if (e.type === 'session' && !sessionId) {
              sessionId = e.sessionId;
              share(e.sessionId);
              onSession?.(e.sessionId);
              runtime.sessions.append(e.sessionId, { t: 'title', ts: Date.now(), title: ticket.title });
            }
            r.emit(e);
          },
        });
        text = res.text;
        sessionId = res.sessionId;
      });
      // RunManager 结束后 finish；通过订阅拿到结束信号
      const unsub = run.subscribe((e) => {
        if (e !== null) return;
        unsub();
        const err = [...run.events].reverse().find((x) => x.type === 'error');
        if (signal.aborted) return reject(new Error('已停止'));
        if (!sessionId) return reject(new Error(err?.type === 'error' ? err.message : '执行器未能创建会话'));
        if (err?.type === 'error' && !text) return reject(new Error(err.message));
        resolve({ text, sessionId });
      }, false);
    });
  }
}

/** 研判：未直接点名的消息是否命中某条规则。只输出 JSON。 */
export class ModelAssessor implements Assessor {
  private readonly runtime: AgentRuntime;
  private readonly model: () => string | undefined;

  constructor(runtime: AgentRuntime, model: () => string | undefined) {
    this.runtime = runtime;
    this.model = model;
  }

  async assess(batch: readonly Trigger[], rules: readonly WorkRule[]): Promise<Assessment> {
    const m = this.runtime.models.resolve(this.model(), 'small');
    const system = `你负责判断一批消息是否需要 Agent 主动开工。只有明确命中某条规则时才接单，宁缺毋滥：拿不准就不接。
只输出 JSON：{"accept": true|false, "ruleId": "命中的规则 id 或空", "title": "接单时的工单短标题", "reason": "一句话理由"}`;
    const user = `规则：\n${rules.map((r) => `- ${r.id}：${r.name}——${r.instruction}`).join('\n')}\n\n消息：\n${batch.map((t) => `[${new Date(t.ts).toLocaleString('zh-CN')}] ${t.actor.name ?? t.actor.id}：${t.text}`).join('\n')}`;
    let text = '';
    for await (const ev of m.stream({ system, messages: [{ role: 'user', content: user }], maxTokens: 600 })) if (ev.type === 'done') text = ev.message.content;
    const j = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)) as { accept?: boolean; ruleId?: string; title?: string; reason?: string };
    const ruleId = rules.some((r) => r.id === j.ruleId) ? (j.ruleId as string) : undefined;
    return { accept: Boolean(j.accept && ruleId), ...(ruleId ? { ruleId } : {}), title: String(j.title ?? ''), reason: String(j.reason ?? '') };
  }
}
