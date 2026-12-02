/**
 * 任务流水线（RSI 闭环的执行侧）：
 *
 *   分诊（自适应：简单直接做 / 复杂先出大纲；顺带抽取用户明确说出的长期约定）
 *   → 选技能（可解释排序 + 模型在前几名里定夺）→ 召回记忆（范围 + 相似度 + 历史效果，模型过滤）
 *   → 大纲（目标 / 约束 / 步骤与判据 / 交付物 / 由记忆派生的检查）
 *   → 沙箱执行（plan_step 汇报进度；发现矛盾或做不通时 plan_revise 修订计划）
 *   → 检查（规则检查为主 + 模型评审为辅）→ 不通过则带着失败项修复（最多 2 轮）
 *   → 交付（带哈希的产物清单 + 执行记录落盘，可回放复现）
 *   → 复盘（从执行记录提炼经验：验证过的进记忆 / 技能试用版，未验证的待确认）
 *
 * 失败不丢结果：任何阶段失败都会收集已有产物、标出失败的步骤，重试时在同一会话、同一工作区从失败处继续。
 */
import { randomUUID } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { AgentProfile } from '../agent/loop.ts';
import type { AgentRuntime } from '../agent/runtime.ts';
import type { AgentEvent, ChatModel } from '../agent/types.ts';
import type { FactStore, RecallHit } from '../memory/facts.ts';
import { normalizeScope } from '../memory/facts.ts';
import type { SkillManifest, SkillRegistry, SkillRunStat } from '../skills/registry.ts';
import { collectArtifacts, htmlText, runChecks, toRegExp } from './checks.ts';
import { askJson } from './llm.ts';
import type { CheckResult, CheckSpec, Outline, Phase, PlanStep, Task, TaskEvent, TaskEventType } from './model.ts';
import { emptyMetrics } from './model.ts';
import type { TaskStore } from './store.ts';

export const MAX_REPAIRS = 2;
const MAX_PARALLEL = 3;
const CHECK_TYPES = 'artifact(pattern,min) / nonempty(pattern) / html(pattern) / json(pattern) / csv(pattern) / markdown(pattern,min_headings) / contains(pattern,regex) / not_contains(pattern,regex) / filename(pattern,regex) / command(command)';
const EXEC_TOOLS = ['bash', 'read_file', 'write_file', 'edit_file', 'glob', 'grep', 'list_dir', 'web_fetch', 'skill', 'plan_step', 'plan_revise', 'remember', 'recall', 'memory_search'];

const EXECUTOR_PROMPT = `你是 Crab 的任务执行者：在本机沙箱里真实地完成用户交给你的日常工作或学习任务，交付可以直接使用的文件或结果。

工作规则：
- 有计划时严格按计划推进：开始一步前调用 plan_step(id, "running")；完成后 plan_step(id, "done", note=完成依据，例如文件名、行数、校验输出)；失败则 plan_step(id, "failed", note=原因)。
- 发现计划与事实矛盾、信息不足、或某一步走不通时，先调用 plan_revise 写清原因和修订后的剩余步骤，再继续——不要硬做，也不要假装完成。
- 输入文件在 /workspace/inputs/，交付物写入 /workspace/artifacts/（只放最终交付物；中间脚本放 /workspace/work/）。
- <memories> 里是用户的约定、偏好和过去验证过的经验：必须遵守；应用某条时在总结中用 [M#编号] 标注。与用户本次明确要求冲突时以本次要求为准，并调用 remember 记录新的说法。
- 用户在本次请求或补充中说出“以后都这样”的长期约定 / 偏好时，调用 remember 记下来。
- 先验证再声称完成：运行脚本看退出码与输出、打开生成的文件核对关键数字。沙箱默认断网，缺依赖时改用标准库，不要反复安装失败的包。
- 结束时用简短中文总结：交付了什么（文件路径）、怎么验证的、应用了哪些记忆、还有什么风险。`;

export interface TaskInputFile {
  readonly name: string;
  /** base64 内容（网页上传）或宿主路径（CLI） */
  readonly base64?: string;
  readonly hostPath?: string;
}

export type RunnerEvent =
  | { kind: 'event'; event: TaskEvent }
  | { kind: 'task'; task: Task }
  | { kind: 'delta'; taskId: string; text: string }
  | { kind: 'progress'; taskId: string; toolId: string; text: string };

export interface RunnerDeps {
  readonly store: TaskStore;
  readonly facts: FactStore;
  readonly skills: SkillRegistry;
  readonly runtime: AgentRuntime;
  readonly tracesDir: string;
}

interface Live {
  controller: AbortController;
  done: Promise<void>;
}

interface Triage {
  kind?: string;
  complexity?: string;
  project?: string | null;
  title?: string;
  remember?: { kind?: string; scope?: string; subject?: string; content?: string; quote?: string }[];
  reason?: string;
}

function clip(s: string, n: number): string {
  return s.length > n ? `${s.slice(0, n)}…[+${s.length - n}]` : s;
}

function now(): number {
  return Date.now();
}

export class TaskRunner {
  private readonly d: RunnerDeps;
  private readonly live = new Map<string, Live>();
  /** 运行中任务的唯一内存对象：流水线与计划工具共用，避免互相覆盖 */
  private readonly active = new Map<string, Task>();
  private readonly bySession = new Map<string, string>();
  private readonly listeners = new Set<(e: RunnerEvent) => void>();
  private readonly queue: (() => void)[] = [];
  private running = 0;

  constructor(deps: RunnerDeps) {
    this.d = deps;
    // 重启恢复：上次进程退出时仍在运行的任务标为失败（保留产物），由用户决定重试
    for (const t of this.d.store.list(200)) {
      if (t.status === 'running' || t.status === 'queued') {
        t.status = 'failed';
        t.error = { phase: t.phase, message: '服务重启时任务仍在运行，已中断；已有产物保留，可重试从中断处继续' };
        this.d.store.save(t);
      }
      if (t.sessionId) this.bySession.set(t.sessionId, t.id);
    }
  }

  on(fn: (e: RunnerEvent) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(e: RunnerEvent): void {
    for (const fn of this.listeners) {
      try {
        fn(e);
      } catch {
        // 监听方异常不影响执行
      }
    }
  }

  private ev(t: Task, type: TaskEventType, data: Record<string, unknown>): TaskEvent {
    const e = this.d.store.event(t.id, type, data);
    this.emit({ kind: 'event', event: e });
    return e;
  }

  private save(t: Task): void {
    this.d.store.save(t);
    this.emit({ kind: 'task', task: t });
  }

  private phase(t: Task, p: Phase, note?: string): void {
    t.phase = p;
    this.save(t);
    this.ev(t, 'phase', { phase: p, ...(note ? { note } : {}) });
  }

  get(id: string): Task | undefined {
    return this.active.get(id) ?? this.d.store.get(id);
  }

  taskBySession(sessionId: string): Task | undefined {
    const id = this.bySession.get(sessionId);
    return id ? this.get(id) : undefined;
  }

  isLive(id: string): boolean {
    return this.live.has(id);
  }

  private model(purpose: 'main' | 'small'): ChatModel | undefined {
    try {
      return this.d.runtime.models.resolve(undefined, purpose);
    } catch {
      return undefined;
    }
  }

  skillStats(name: string, version?: number): SkillRunStat {
    const ts = this.d.store.bySkill(name, version);
    if (!ts.length) return { runs: 0, ok: 0, firstPass: 0, avgRepairs: 0, avgDurationMs: 0 };
    return {
      runs: ts.length,
      ok: ts.filter((t) => t.status === 'done').length,
      firstPass: ts.filter((t) => t.metrics.firstPass).length,
      avgRepairs: ts.reduce((a, t) => a + t.metrics.repairRounds, 0) / ts.length,
      avgDurationMs: ts.reduce((a, t) => a + t.metrics.durationMs, 0) / ts.length,
    };
  }

  // —— 入口 ——

  create(o: { input: string; files?: readonly TaskInputFile[]; project?: string; parentId?: string }): Task {
    const input = o.input.trim();
    if (!input) throw new Error('请描述要完成的任务');
    const t: Task = {
      id: `t_${new Date().toISOString().slice(2, 10).replaceAll('-', '')}_${randomUUID().slice(0, 6)}`,
      title: input.split('\n')[0]?.slice(0, 40) ?? '任务',
      input,
      status: 'queued',
      phase: 'triage',
      complexity: 'simple',
      kind: 'task',
      ...(o.project ? { project: o.project } : {}),
      checks: [],
      artifacts: [],
      memories: [],
      inputs: [],
      metrics: emptyMetrics(),
      ...(o.parentId ? { parentId: o.parentId } : {}),
      createdAt: now(),
      updatedAt: now(),
    };
    // 会话与工作区先建好：输入文件要在执行前放进 /workspace/inputs
    const sessionId = this.d.runtime.sessions.create({ agent: 'crab-task', cwd: process.cwd() });
    this.d.runtime.sessions.append(sessionId, { t: 'title', ts: now(), title: t.title });
    t.sessionId = sessionId;
    this.bySession.set(sessionId, t.id);
    const ws = this.d.runtime.workspace(sessionId);
    for (const f of o.files ?? []) {
      const name = basename(f.name).replace(/[^\w.\-一-鿿]+/g, '_');
      const target = join(ws.hostDir, 'inputs', name);
      mkdirSync(join(ws.hostDir, 'inputs'), { recursive: true });
      if (f.base64 !== undefined) writeFileSync(target, Buffer.from(f.base64, 'base64'));
      else if (f.hostPath) cpSync(f.hostPath, target);
      t.inputs.push(`inputs/${name}`);
    }
    this.save(t);
    this.ev(t, 'status', { status: 'queued', input, inputs: t.inputs });
    this.schedule(t.id, (signal) => this.runFresh(t.id, signal));
    return t;
  }

  /** 用户补充 / 纠正：运行中则先停下，再带着新信息在同一会话继续 */
  async message(id: string, text: string): Promise<Task> {
    const t = this.mustGet(id);
    const l = this.live.get(id);
    if (l) {
      l.controller.abort();
      await l.done.catch(() => undefined);
    }
    const cur = this.mustGet(id);
    cur.metrics.interventions += 1;
    this.save(cur);
    this.ev(cur, 'message', { text });
    this.schedule(id, (signal) => this.runFollowUp(id, text, signal, 'message'));
    return t;
  }

  retry(id: string): Task {
    const t = this.mustGet(id);
    if (this.live.has(id)) throw new Error('任务正在运行');
    t.metrics.interventions += 1;
    this.save(t);
    const failed = t.outline?.steps.find((s) => s.status === 'failed' || s.status === 'running');
    const note = `上次执行${t.error ? `在「${t.error.step ?? t.error.phase}」阶段失败：${t.error.message}` : '未完成'}。工作区里的文件和已完成步骤都保留着。请先检查 /workspace 现状，从${failed ? `步骤 ${failed.id}「${failed.title}」` : '失败处'}继续，不要重做已完成的步骤；如果原来的做法走不通，先 plan_revise 再换方法。`;
    this.ev(t, 'message', { text: '重试：从失败处继续', retry: true });
    this.schedule(id, (signal) => this.runFollowUp(id, note, signal, 'retry'));
    return t;
  }

  stop(id: string): boolean {
    const l = this.live.get(id);
    if (!l) return false;
    l.controller.abort();
    return true;
  }

  private mustGet(id: string): Task {
    const t = this.get(id);
    if (!t) throw new Error(`任务 ${id} 不存在`);
    return t;
  }

  private schedule(id: string, fn: (signal: AbortSignal) => Promise<void>): void {
    const controller = new AbortController();
    let release!: () => void;
    const done = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.live.set(id, { controller, done });
    const start = () => {
      this.running += 1;
      const t = this.d.store.get(id);
      if (t) this.active.set(id, t);
      fn(controller.signal)
        .catch((error) => {
          const t = this.get(id);
          if (t) {
            t.status = 'failed';
            t.error = { phase: t.phase, message: error instanceof Error ? error.message : String(error) };
            this.save(t);
          }
        })
        .finally(() => {
          this.running -= 1;
          this.active.delete(id);
          this.live.delete(id);
          release();
          this.queue.shift()?.();
        });
    };
    if (this.running < MAX_PARALLEL) start();
    else this.queue.push(start);
  }

  // —— 一次完整执行 ——

  private async runFresh(id: string, signal: AbortSignal): Promise<void> {
    const t = this.mustGet(id);
    const started = now();
    t.status = 'running';
    this.save(t);
    this.ev(t, 'status', { status: 'running' });
    try {
      // 1. 分诊
      this.phase(t, 'triage');
      const tri = await this.triage(t, t.input, signal, 'user');
      if (t.kind === 'memory') {
        t.answer = tri;
        await this.finish(t, started, true);
        return;
      }
      // 2. 选技能
      this.phase(t, 'skill');
      const ranked = this.d.skills.rank(t.input, t.inputs, (n) => this.skillStats(n));
      const top = ranked[0];
      const preselect = top && top.score >= 0.3 && !top.missing.length ? top : undefined;
      if (preselect) this.useSkill(t, preselect.name, preselect.why);
      this.ev(t, 'skill', { candidates: ranked.slice(0, 4), picked: t.skill ?? null, version: t.skillVersion ?? null, why: t.skillWhy ?? '没有匹配度足够的技能，按通用方式执行' });
      // 3. 召回记忆
      this.phase(t, 'recall');
      await this.recall(t, signal);
      // 4. 大纲（复杂任务）
      if (t.complexity === 'complex') {
        this.phase(t, 'plan');
        await this.plan(t, ranked.slice(0, 3).map((r) => r.name), signal);
      }
      // 5~8
      await this.executeAndCheck(t, this.firstPrompt(t), signal);
      await this.finish(t, started, false);
    } catch (error) {
      await this.fail(t, started, error, signal);
    }
  }

  private async runFollowUp(id: string, text: string, signal: AbortSignal, why: 'message' | 'retry'): Promise<void> {
    const t = this.mustGet(id);
    const started = now() - t.metrics.durationMs;
    t.status = 'running';
    delete t.error;
    this.save(t);
    this.ev(t, 'status', { status: 'running', resumed: why });
    try {
      if (why === 'message') {
        this.phase(t, 'triage', '理解补充 / 纠正');
        await this.triage(t, text, signal, 'correction');
      }
      const recalled = t.memories.length ? `\n\n（已召回的记忆仍然有效：${t.memories.map((m) => `[M#${m.id}]`).join(' ')}）` : '';
      await this.executeAndCheck(t, `${why === 'message' ? `用户补充 / 纠正：\n${text}\n\n请据此调整并继续，必要时 plan_revise。` : text}${recalled}`, signal);
      await this.finish(t, started, false);
    } catch (error) {
      await this.fail(t, started, error, signal);
    }
  }

  // —— 各阶段 ——

  /** 分诊：自适应决定是否需要大纲，并抽取用户明确说出的长期约定。返回给“纯记忆”请求的回复。 */
  private async triage(t: Task, text: string, signal: AbortSignal, source: 'user' | 'correction'): Promise<string> {
    const heavyVerb = /(生成|做成|整理|分析|统计|汇总|报告|报表|写一[份篇个]|制作|对比|规划|方案|计划|复盘|翻译|转换|图表|清洗|出一[份版])/;
    const hint = t.inputs.length > 0 || (text.length > 60 && heavyVerb.test(text)) || /步骤|并且|然后|同时|最后/.test(text) ? 'complex' : 'simple';
    const res = await askJson<Triage>(
      this.model('small'),
      `你是任务分诊器。根据用户输入判断：
1. kind：memory（只是告诉你约定 / 偏好 / 事实，要你记住，没有要做的事）/ question（一句话能答的问题）/ task（需要动手产出结果）。
2. complexity：simple（一两步就能完成，直接做）/ complex（需要多个步骤、产出文件、有多个约束或需要检查）。有输入文件、要产出报告 / 文档 / 数据分析的一般是 complex。
3. project：请求涉及的具体项目或课程名称（没有则 null），用于记忆范围。
4. remember：用户明确表达的、以后也适用的约定 / 偏好 / 事实（例如“我们项目的报告金额都用万元”“以后都用中文”）。只抽长期有效的，不抽本次任务的一次性参数。每条：kind（preference/convention/fact）、scope（global 或 project:名称）、subject（10 字内的主题，如“报告金额单位”）、content（完整的规则）、quote（用户原话）。
5. title：15 字内的任务标题。
输出 {"kind","complexity","project","title","remember":[],"reason"}`,
      `${t.inputs.length ? `附带输入文件：${t.inputs.join('、')}\n` : ''}${source === 'correction' ? `（这是用户对任务「${t.title}」的补充 / 纠正）\n` : ''}用户输入：${text}`,
      { signal, maxTokens: 1200 },
    );
    if (source === 'user') {
      t.kind = res?.kind === 'memory' || res?.kind === 'question' ? res.kind : 'task';
      t.complexity = res?.complexity === 'complex' || res?.complexity === 'simple' ? res.complexity : hint;
      if (t.inputs.length && t.kind !== 'memory') t.complexity = 'complex';
      if (res?.title) t.title = String(res.title).slice(0, 40);
      if (res?.project && !t.project) t.project = this.d.facts.canonicalProject(String(res.project).slice(0, 60));
      this.save(t);
      this.ev(t, 'triage', { kind: t.kind, complexity: t.complexity, project: t.project ?? null, reason: res?.reason ?? `规则判定：${hint}`, heuristic: hint, byModel: Boolean(res) });
    }
    const lines: string[] = [];
    for (const r of (res?.remember ?? []).slice(0, 8)) {
      if (!r?.content || !r.subject) continue;
      const kind = r.kind === 'preference' || r.kind === 'fact' ? r.kind : 'convention';
      const out = await this.d.facts.write(
        { kind, scope: this.d.facts.canonicalScope(normalizeScope(r.scope ?? (t.project ? `project:${t.project}` : 'global'))), subject: String(r.subject), content: String(r.content), source, evidence: { taskId: t.id, ...(t.sessionId ? { sessionId: t.sessionId } : {}), quote: String(r.quote ?? text).slice(0, 300) } },
        { actor: source, signal },
      );
      if (out.action === 'reinforced' && source === 'correction') t.metrics.repeatCorrections += 1;
      this.ev(t, 'remember', { action: out.action, id: out.fact.id, scope: out.fact.scope, subject: out.fact.subject, content: out.fact.content, status: out.fact.status, previous: out.previous ? { id: out.previous.id, content: out.previous.content } : null, reason: out.reason });
      const verb = { created: '新记住', reinforced: '已经记得（强化）', superseded: '更新了旧的说法', pending: '记为待确认' }[out.action];
      lines.push(`- ${verb} [M#${out.fact.id}]（${out.fact.scope}）${out.fact.subject}：${out.fact.content}${out.previous && out.action === 'superseded' ? `\n  ↳ 取代了 #${out.previous.id}：${out.previous.content}` : ''}`);
    }
    this.save(t);
    if (t.kind === 'memory') return lines.length ? `好的，记下了：\n${lines.join('\n')}\n\n之后的任务会自动找回并应用这些约定；可以在「记忆」里查看、修改或删除。` : '这句话里没有找到需要长期记住的约定。如果是要我做事，请具体说明要产出什么。';
    return lines.join('\n');
  }

  private useSkill(t: Task, name: string, why: string): void {
    const st = this.d.skills.state(name);
    if (!st) return;
    t.skill = name;
    t.skillVersion = st.active;
    t.skillWhy = `${why}${st.trial?.v === st.active ? `（v${st.active} 试用中）` : ''}`;
    this.save(t);
  }

  private async recall(t: Task, signal: AbortSignal): Promise<void> {
    const hits = await this.d.facts.recall(`${t.title} ${t.input} ${t.inputs.join(' ')}`, { ...(t.project ? { project: t.project } : {}), ...(t.skill ? { skill: t.skill } : {}), signal });
    this.addMemories(t, hits);
  }

  private addMemories(t: Task, hits: readonly RecallHit[]): void {
    const seen = new Set(t.memories.map((m) => m.id));
    const fresh = hits.filter((h) => !seen.has(h.fact.id));
    for (const h of fresh) t.memories.push({ id: h.fact.id, scope: h.fact.scope, kind: h.fact.kind, subject: h.fact.subject, content: h.fact.content, why: h.why });
    t.metrics.memoriesUsed = t.memories.length;
    this.save(t);
    this.ev(t, 'memory', { hits: fresh.map((h) => ({ id: h.fact.id, scope: h.fact.scope, kind: h.fact.kind, subject: h.fact.subject, content: h.fact.content, why: h.why, score: Number(h.score.toFixed(3)), source: h.fact.source, evidence: h.fact.evidence })), total: t.memories.length });
  }

  private inputPreview(t: Task): string {
    if (!t.sessionId || !t.inputs.length) return '';
    const ws = this.d.runtime.workspace(t.sessionId);
    return t.inputs
      .map((p) => {
        try {
          const buf = readFileSync(join(ws.hostDir, p));
          if (buf.includes(0)) return `/workspace/${p}（二进制，${buf.length} 字节）`;
          const lines = buf.toString('utf8').split('\n');
          return `/workspace/${p}（${lines.length} 行，${buf.length} 字节）前 8 行：\n${lines.slice(0, 8).map((l) => clip(l, 200)).join('\n')}`;
        } catch {
          return `/workspace/${p}`;
        }
      })
      .join('\n\n');
  }

  private memoryBlock(t: Task): string {
    return t.memories.length ? `<memories>\n${t.memories.map((m) => `[M#${m.id}] (${m.scope}/${m.kind}) ${m.subject}：${m.content}${m.why ? `  ——${m.why}` : ''}`).join('\n')}\n</memories>` : '';
  }

  private skillBlock(t: Task): string {
    if (!t.skill) return '';
    const m = this.d.skills.manifest(t.skill, t.skillVersion);
    return `<skill name="${m.name}" version="v${t.skillVersion}" dir="/opt/skills/${m.name}">\n${m.body}\n</skill>`;
  }

  private async plan(t: Task, candidates: readonly string[], signal: AbortSignal): Promise<void> {
    const skillCards = candidates
      .map((n) => {
        const m = this.d.skills.manifest(n);
        return `- ${n}：${m.title}。${m.description}${m.outputs.length ? ` 产出：${m.outputs.map((o) => `${o.pattern}（${o.desc}）`).join('；')}` : ''}`;
      })
      .join('\n');
    const res = await askJson<{ title?: string; skill?: string | null; goal?: string; constraints?: string[]; steps?: { id?: string; title?: string; detail?: string; check?: string }[]; deliverables?: { name?: string; pattern?: string }[]; checks?: (CheckSpec & { origin?: string; label?: string })[]; reason?: string }>(
      this.model('main'),
      `你是任务规划者。先列提纲，再动手：为下面的任务写一份执行大纲。
要求：
- goal：一句话的目标（交付什么、给谁用）。
- constraints：必须遵守的约束，逐条列出；记忆里的约定要逐条落实并注明 [M#编号]。
- steps：3~7 个阶段式步骤（识别目标 → 收集已知信息 → 确定方法 → 执行 → 自查 → 交付），每步给 id（s1、s2…）、title（动宾短语）、detail（怎么做）、check（这一步完成的判据，要可观察）。
- deliverables：交付物，name + pattern（相对 /workspace/artifacts 的 glob，如 *.html；除非用户指定了确切文件名，否则不要写死文件名，命名约定交给 filename 检查）。
- checks：把约束翻译成可自动执行的规则检查，只能用这些类型：${CHECK_TYPES}。pattern 相对 artifacts 目录；regex 用 JavaScript 语法（注意转义）。由记忆派生的检查加 "origin": "memory:#编号"；每条加 label（中文说明）。检查方向要与约定一致：约定要求出现的内容用 contains 精确匹配（如 /万元/）；只有约定明确禁止的才用 not_contains，且正则要精确，不能误伤约定要求的写法（例如禁止“元”会误伤“万元”）。宁可少写，不写拿不准的检查。检查要验证“可观察的结果”（文件存在、关键词、数量、顺序），不要发明执行者不知道的实现细节（具体的 id、class 名）；command 检查用 python3，失败时 print 出原因。这些检查会原文展示给执行者。
- skill：从候选技能中选最合适的一个（名称），都不合适填 null。
- title：15 字内的任务标题。
输出 {"title","skill","goal","constraints":[],"steps":[],"deliverables":[],"checks":[],"reason"}`,
      `任务：${t.input}\n\n${this.inputPreview(t) ? `输入文件：\n${this.inputPreview(t)}\n\n` : ''}${this.memoryBlock(t) || '（没有相关记忆）'}\n\n候选技能：\n${skillCards || '（无）'}\n\n${t.skill ? `当前预选：${t.skill}\n${this.skillBlock(t).slice(0, 6000)}` : ''}`,
      { signal, maxTokens: 6000 },
    );
    if (!res?.steps?.length) {
      // 模型没给出可用大纲：退化为通用三段式，执行时由执行者自己细化
      t.outline = {
        version: 1,
        goal: t.input.slice(0, 200),
        constraints: t.memories.map((m) => `${m.content} [M#${m.id}]`),
        steps: [
          { id: 's1', title: '理解需求与输入', status: 'pending' },
          { id: 's2', title: '执行并产出结果', status: 'pending' },
          { id: 's3', title: '自查并交付', status: 'pending' },
        ],
        deliverables: [],
        reason: '模型未返回结构化大纲，使用通用大纲',
      };
    } else {
      if (res.skill && res.skill !== t.skill && candidates.includes(res.skill)) {
        this.useSkill(t, res.skill, `规划时改选：${res.reason ?? ''}`.trim());
        this.ev(t, 'skill', { picked: t.skill, version: t.skillVersion, why: t.skillWhy, changedByPlanner: true });
        await this.recall(t, signal); // 技能变了，补充该技能范围的经验
      } else if (res.skill === null && t.skill) {
        this.ev(t, 'skill', { picked: null, why: `规划者认为预选技能 ${t.skill} 不适合：${res.reason ?? ''}` });
        delete t.skill;
        delete t.skillVersion;
        delete t.skillWhy;
      }
      if (res.title) t.title = String(res.title).slice(0, 40);
      const steps: PlanStep[] = res.steps.slice(0, 9).map((s, i) => ({ id: String(s.id ?? `s${i + 1}`), title: String(s.title ?? `步骤 ${i + 1}`), ...(s.detail ? { detail: String(s.detail) } : {}), ...(s.check ? { check: String(s.check) } : {}), status: 'pending' }));
      t.outline = {
        version: 1,
        goal: String(res.goal ?? t.input).slice(0, 400),
        constraints: (res.constraints ?? []).map(String).slice(0, 12),
        steps,
        deliverables: (res.deliverables ?? []).filter((d) => d?.pattern).map((d) => ({ name: String(d.name ?? d.pattern), pattern: String(d.pattern) })),
        reason: '初版大纲',
      };
      const lint = this.lintChecks(t, this.validChecks(res.checks ?? []));
      t.planChecks = lint.ok;
      if (lint.rejected.length) t.voidedChecks = lint.rejected;
    }
    this.save(t);
    this.ev(t, 'plan', { outline: t.outline, checks: t.planChecks ?? [], rejected: t.voidedChecks ?? [] });
  }

  /**
   * 规划时的矛盾检测：由记忆派生的“不应包含”检查，如果它的正则命中了这条记忆自己的原文
   * （约定要求“万元”，检查却禁止“元”），说明检查与约定自相矛盾，直接丢弃并留痕。
   */
  private lintChecks(t: Task, checks: CheckSpec[]): { ok: CheckSpec[]; rejected: { label: string; origin: string; reason: string }[] } {
    const ok: CheckSpec[] = [];
    const rejected: { label: string; origin: string; reason: string }[] = [];
    for (const c of checks) {
      const origin = typeof c.origin === 'string' ? c.origin : 'plan';
      const label = typeof c.label === 'string' ? c.label : c.type;
      if (c.type === 'not_contains' && typeof c.regex === 'string') {
        const re = toRegExp(c.regex, typeof c.flags === 'string' ? c.flags : 'i');
        // 记忆原文里“要求出现”的词被禁止才算矛盾；“不要用 X”这类否定约定本来就会提到 X
        const hit = t.memories.find((m) => {
          const g = new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`);
          return [...m.content.matchAll(g)].some((x) => !/(不要|不用|禁止|避免|不能|不得|别|勿|不使用|不可|去掉|删除|不出现)[^，。；,;]{0,8}$/.test(m.content.slice(Math.max(0, (x.index ?? 0) - 12), x.index ?? 0)));
        });
        if (hit) {
          rejected.push({ label, origin, reason: `“不应包含 /${c.regex}/”会命中 [M#${hit.id}] 要求的内容“${clip(hit.content, 40)}”，与约定自相矛盾` });
          continue;
        }
      }
      ok.push(c);
    }
    return { ok, rejected };
  }

  private validChecks(list: readonly unknown[]): CheckSpec[] {
    const ok = new Set(['artifact', 'nonempty', 'html', 'json', 'csv', 'markdown', 'contains', 'not_contains', 'filename', 'command']);
    return list
      .filter((c): c is CheckSpec => Boolean(c) && typeof c === 'object' && ok.has(String((c as CheckSpec).type)))
      .filter((c) => {
        if (typeof c.regex !== 'string') return true;
        try {
          toRegExp(c.regex);
          return true;
        } catch {
          return false;
        }
      })
      .slice(0, 12);
  }

  private firstPrompt(t: Task): string {
    const o = t.outline;
    const outline = o
      ? `<outline version="${o.version}">\n目标：${o.goal}\n约束：\n${o.constraints.map((c) => `- ${c}`).join('\n') || '- （无）'}\n步骤：\n${o.steps.map((s) => `- ${s.id} ${s.title}${s.detail ? `：${s.detail}` : ''}${s.check ? `（判据：${s.check}）` : ''}`).join('\n')}\n交付物：${o.deliverables.map((d) => `${d.name} → /workspace/artifacts/${d.pattern}`).join('；') || '（按需）'}\n</outline>`
      : '这是一个简单任务：直接完成，不需要规划，也不要调用 plan_step。';
    const inputs = this.inputPreview(t);
    const specs = this.checkSpecs(t);
    const checks = specs.length ? `<checks>\n交付前会自动执行下面这些检查（规则原文公开，不是隐藏考题）。按它们自查；如果某条检查与用户约定矛盾，以约定为准并在总结里说明：\n${specs.map((c) => `- ${this.describeSpec(c)}`).join('\n')}\n</checks>` : '';
    return [`<task>\n${t.input}\n</task>`, inputs ? `<inputs>\n${inputs}\n</inputs>` : '', this.memoryBlock(t), this.skillBlock(t), outline, checks].filter(Boolean).join('\n\n');
  }

  /** 检查的可读规格：标签 + 类型 + 文件范围 + 正则 / 命令原文 */
  private describeSpec(c: CheckSpec & { origin?: string }): string {
    const parts = [`[${c.type}] ${typeof c.label === 'string' ? c.label : ''}`, c.pattern ? `文件 ${String(c.pattern)}` : '', typeof c.regex === 'string' ? `正则 ${c.regex}` : '', typeof c.min === 'number' ? `至少 ${c.min}` : '', typeof c.command === 'string' ? `命令：${clip(c.command, 600)}` : ''];
    return parts.filter(Boolean).join(' · ');
  }

  private checkSpecs(t: Task): (CheckSpec & { origin?: string })[] {
    const specs: (CheckSpec & { origin?: string })[] = [];
    if (t.skill) for (const c of this.d.skills.manifest(t.skill, t.skillVersion).checks) specs.push({ ...c, origin: `skill:${t.skill}@v${t.skillVersion}` });
    for (const d of t.outline?.deliverables ?? []) specs.push({ type: 'nonempty', pattern: d.pattern, label: `交付物：${d.name}`, origin: 'deliverable' });
    for (const c of t.planChecks ?? []) specs.push({ ...c, origin: typeof c.origin === 'string' ? c.origin : 'plan' });
    return specs;
  }

  private async executeAndCheck(t: Task, prompt: string, signal: AbortSignal): Promise<void> {
    let message = prompt;
    for (let round = 0; ; round += 1) {
      this.phase(t, round === 0 ? 'execute' : 'repair');
      const answer = await this.execute(t, message, signal);
      if (answer) t.answer = answer;
      this.phase(t, 'check');
      const checks = await this.check(t, signal);
      const failed = checks.filter((c) => !c.ok);
      if (round === 0 && !t.metrics.repairRounds) t.metrics.firstPass = failed.length === 0;
      if (!failed.length) return;
      if (round >= MAX_REPAIRS) {
        const step = t.outline?.steps.find((s) => s.status !== 'done' && s.status !== 'skipped');
        throw Object.assign(new Error(`检查未通过（已修复 ${MAX_REPAIRS} 轮）：${failed.map((f) => `${f.label}——${f.detail}`).join('；')}`), { phase: 'check' as Phase, step: step ? `${step.id} ${step.title}` : failed[0]?.label });
      }
      t.metrics.repairRounds += 1;
      this.save(t);
      this.ev(t, 'revise', { kind: 'repair', round: round + 1, reason: '检查未通过，带着失败项回到执行', failed: failed.map((f) => ({ label: f.label, detail: f.detail, origin: f.origin ?? f.kind })) });
      const specByLabel = new Map(this.checkSpecs(t).map((c) => [typeof c.label === 'string' ? c.label : '', c]));
      message = `自动检查发现以下问题，请逐条修复后重新自查（修复后不需要重复已经正确的部分）：\n${failed.map((f, i) => `${i + 1}. [${f.kind === 'judge' ? '评审' : f.kind === 'memory' ? '记忆约定' : '规则'}] ${f.label}：${f.detail}${specByLabel.get(f.label) ? `\n   检查规格：${this.describeSpec(specByLabel.get(f.label) as CheckSpec)}` : ''}${f.samples?.length ? `\n   命中：${f.samples.slice(0, 3).join(' ｜ ')}` : ''}`).join('\n')}\n\n注意：不要为了通过检查而违背用户约定或任务要求。如果你确认某条检查本身与约定矛盾，保持正确做法，并在总结里写明“检查「…」与 [M#编号] 矛盾，未按检查修改”及理由。`;
    }
  }

  /** 运行执行者一轮，把工具调用写成执行记录 */
  private async execute(t: Task, input: string, signal: AbortSignal): Promise<string> {
    const profile: AgentProfile = { name: 'crab-task', systemPrompt: EXECUTOR_PROMPT, tools: EXEC_TOOLS, maxSteps: 60 };
    const starts = new Map<string, { ts: number; name: string; input: Record<string, unknown> }>();
    let textBuf = '';
    const flushText = () => {
      if (textBuf.trim()) this.ev(t, 'text', { text: clip(textBuf.trim(), 4000) });
      textBuf = '';
    };
    const onEvent = (e: AgentEvent) => {
      if (e.type === 'text') {
        textBuf += e.delta;
        this.emit({ kind: 'delta', taskId: t.id, text: e.delta });
      } else if (e.type === 'tool_start') {
        flushText();
        starts.set(e.id, { ts: now(), name: e.name, input: e.input });
        t.metrics.toolCalls += 1;
        this.emit({ kind: 'progress', taskId: t.id, toolId: e.id, text: '' });
        this.ev(t, 'tool', { id: e.id, name: e.name, phase: 'start', input: this.recordInput(e.name, e.input) });
      } else if (e.type === 'tool_progress') {
        this.emit({ kind: 'progress', taskId: t.id, toolId: e.id, text: e.text });
      } else if (e.type === 'tool_end') {
        const s = starts.get(e.id);
        if (e.isError) t.metrics.toolErrors += 1;
        const exit = /\[exit (-?\d+)/.exec(e.output)?.[1];
        this.ev(t, 'tool', { id: e.id, name: e.name, phase: 'end', isError: e.isError, output: clip(e.output, 6000), durationMs: s ? now() - s.ts : 0, ...(exit !== undefined ? { exit: Number(exit) } : {}), ...(s ? { input: this.recordInput(e.name, s.input) } : {}) });
        this.save(t);
      } else if (e.type === 'usage') {
        t.metrics.inputTokens = e.inputTokens;
        t.metrics.outputTokens = e.outputTokens;
      } else if (e.type === 'error') {
        this.ev(t, 'error', { message: e.message });
      }
    };
    const base = { input: t.metrics.inputTokens, output: t.metrics.outputTokens };
    const res = await this.d.runtime.runProfile(profile, { input, ...(t.sessionId ? { sessionId: t.sessionId } : {}), cwd: process.cwd(), signal, depth: 0, onEvent });
    flushText();
    t.metrics.inputTokens = base.input + res.usage.inputTokens;
    t.metrics.outputTokens = base.output + res.usage.outputTokens;
    this.save(t);
    return res.text;
  }

  /** 执行记录保留重放所需的完整输入（写文件内容上限 256KB） */
  private recordInput(name: string, input: Record<string, unknown>): Record<string, unknown> {
    if (name === 'write_file' || name === 'edit_file' || name === 'bash') {
      const s = JSON.stringify(input);
      return s.length <= 256_000 ? input : { ...input, content: '[过大未记录]', truncated: true };
    }
    return Object.fromEntries(Object.entries(input).map(([k, v]) => [k, typeof v === 'string' ? clip(v, 1000) : v]));
  }

  private async check(t: Task, signal: AbortSignal): Promise<CheckResult[]> {
    const ws = this.d.runtime.workspace(t.sessionId as string);
    const specs = this.checkSpecs(t);
    const arts = collectArtifacts(ws);
    // 简单问答且没有产物：没有可检查的东西
    if (!specs.length && !arts.length && t.complexity === 'simple') {
      t.checks = [];
      this.save(t);
      return [];
    }
    let results = await runChecks(ws, specs.length ? specs : [{ type: 'nonempty', label: '至少有一个非空产物' }], signal);
    results = await this.arbitrate(t, results, signal);
    if (t.complexity === 'complex') results.push(...(await this.judge(t, arts, signal)));
    for (const v of t.voidedChecks ?? []) results.push({ id: `v_${v.label}`, kind: v.origin.startsWith('memory') ? 'memory' : 'rule', label: v.label, ok: true, detail: `检查本身有误，已作废：${v.reason}`, origin: v.origin, voided: v.reason });
    t.checks = results;
    t.artifacts = arts;
    this.save(t);
    this.ev(t, 'check', { results, artifacts: arts.map((a) => a.path) });
    return results;
  }

  /**
   * 仲裁：规划器生成的“软检查”可能本身就是错的（例如约定要求“万元”，却生成了“不能出现‘元’”）。
   * 软检查失败时，拿命中的原文片段和它来源的约束 / 记忆原文，判断是真违规还是检查有误；
   * 有误的作废（留痕、不再执行），避免修复循环逼执行者为了过检查而违背用户约定。
   * 技能清单里的检查是“硬检查”（版本化、人审过），不参与仲裁。
   */
  private async arbitrate(t: Task, results: CheckResult[], signal: AbortSignal): Promise<CheckResult[]> {
    // 只仲裁“规则本身可能写错”的类型：not_contains（有命中片段可核对）与 command（模型写的脚本）。
    // 存在性、命名、contains、格式类检查意图明确，失败就该修，不允许被作废。
    const arbitrable = new Set(['not_contains', 'command']);
    const soft = results.filter((r) => !r.ok && (r.origin === 'plan' || r.origin?.startsWith('memory')) && arbitrable.has(String((t.planChecks ?? []).find((c) => (c.label ?? '') === r.label)?.type)));
    if (!soft.length) return results;
    const specOf = (label: string) => (t.planChecks ?? []).find((c) => (c.label ?? '') === label);
    const memText = (origin?: string) => {
      const id = Number(/#(\d+)/.exec(origin ?? '')?.[1]);
      return t.memories.find((m) => m.id === id)?.content ?? '';
    };
    const res = await askJson<{ verdicts?: { id?: string; faulty?: boolean; reason?: string }[] }>(
      this.model('small'),
      '你是检查仲裁员。下面这些自动检查是规划阶段根据约束生成的，可能写错（正则过宽、与用户约定自相矛盾、检查了不该检查的东西）。逐条判断：faulty=true 表示“检查本身有误，产物其实符合约束 / 约定”；faulty=false 表示“产物确实违反了约束，需要修”。只能依据命中片段、检查脚本的报错和约束原文判断；执行者的自述（“我已经改好了”）不是证据。不确定时判 false。输出 {"verdicts": [{"id": "...", "faulty": bool, "reason": "一句话"}]}',
      soft
        .map((r) => {
          const spec = specOf(r.label);
          return `[${r.id}] ${r.label}\n规则：${spec ? JSON.stringify({ type: spec.type, pattern: spec.pattern, regex: spec.regex }) : '（未知）'}\n来源：${r.origin}${memText(r.origin) ? `，记忆原文：${memText(r.origin)}` : ''}\n失败详情：${r.detail}${r.samples?.length ? `\n命中片段：\n${r.samples.join('\n')}` : ''}`;
        })
        .join('\n\n') + `\n\n全部约束：\n${(t.outline?.constraints ?? []).map((c) => `- ${c}`).join('\n')}\n\n执行者的说明：\n${clip(t.answer ?? '', 1500)}`,
      { signal, maxTokens: 800 },
    );
    const faulty = new Map((res?.verdicts ?? []).filter((v) => v?.faulty && v.id).map((v) => [String(v.id), String(v.reason ?? '')]));
    if (!faulty.size) return results;
    t.voidedChecks ??= [];
    const out: CheckResult[] = [];
    for (const r of results) {
      const why = faulty.get(r.id);
      if (why === undefined) {
        out.push(r);
        continue;
      }
      t.voidedChecks.push({ label: r.label, origin: r.origin ?? 'plan', reason: why });
      t.planChecks = (t.planChecks ?? []).filter((c) => (c.label ?? '') !== r.label);
      this.ev(t, 'revise', { kind: 'check', reason: `作废有误的检查「${r.label}」：${why}`, samples: r.samples ?? [] });
    }
    this.save(t);
    return out;
  }

  /**
   * 模型评审：对照目标、约束与记忆看产物“内容”。
   * 防幻觉：每个阻断问题必须给出能在产物或执行者说明里逐字找到的证据，找不到的降为建议。
   * 文件名、格式、结构由规则检查负责，评审不重复判断。
   */
  private async judge(t: Task, arts: readonly { path: string; size: number; mime: string }[], signal: AbortSignal): Promise<CheckResult[]> {
    const ws = this.d.runtime.workspace(t.sessionId as string);
    const prev = t.checks.find((c) => c.kind === 'judge' && !c.ok);
    const prevBlockers = prev ? (/^阻断：(.*)$/m.exec(prev.detail)?.[1] ?? '').split('；').filter(Boolean).slice(0, 6) : [];
    let budget = 40_000;
    const corpus: string[] = [t.answer ?? ''];
    const contents = arts
      .filter((a) => /^text\/|json|svg|xml/.test(a.mime))
      .map((a) => {
        const raw = readFileSync(join(ws.hostDir, 'artifacts', a.path), 'utf8');
        const body = a.mime === 'text/html' ? htmlText(raw) : raw;
        corpus.push(body, raw);
        const take = Math.min(budget, 20_000);
        budget -= take;
        return take > 0 ? `=== ${a.path}（${a.size}B${a.mime === 'text/html' ? '，以下为正文文本' : ''}）===\n${clip(body, take)}` : `=== ${a.path}（${a.size}B，未展开）===`;
      })
      .join('\n\n');
    const res = await askJson<{ pass?: boolean; issues?: { severity?: string; text?: string; evidence?: string }[]; summary?: string }>(
      this.model('small'),
      `${prevBlockers.length ? `这是修复后的复核。上一轮的阻断问题：\n${prevBlockers.map((b) => `- ${b}`).join('\n')}\n只判断这些问题是否已解决；新发现的问题记为 minor，除非它直接违反下面约束清单中的某一条。\n\n` : ''}你是严格的验收评审，只评审内容：数字是否自洽、用户约定（单位、结构、读者要求）是否落实、结论是否有依据、有没有明显错误或残留占位。文件名、文件格式、HTML 结构已由规则检查核对，不要再评判。各分项按约定小数位四舍五入后加总与合计相差不超过末位 2 个单位属于正常舍入，不算问题。issue 分 blocker（不改不能交付）和 minor（建议）。每个 blocker 必须给 evidence：从交付物原文中逐字摘录的一小段（20 字以内），证明问题存在。没有 blocker 时 pass=true。输出 {"pass": bool, "issues": [{"severity": "blocker|minor", "text": "...", "evidence": "原文摘录"}], "summary": "一句话"}`,
      `任务：${t.input}\n\n${t.outline ? `目标：${t.outline.goal}\n约束：\n${t.outline.constraints.map((c) => `- ${c}`).join('\n')}\n` : ''}\n${this.memoryBlock(t)}\n\n执行者的总结：\n${clip(t.answer ?? '', 3000)}\n\n交付物：\n${contents || '（没有文本类交付物）'}`,
      { signal, maxTokens: 1500 },
    );
    if (!res) return [];
    const norm = (x: string) => x.replace(/\s+/g, '');
    const hay = norm(corpus.join('\n'));
    const grounded = (i: { evidence?: string }) => Boolean(i.evidence && norm(i.evidence).length >= 2 && hay.includes(norm(i.evidence)));
    const raw = (res.issues ?? []).filter((i) => i?.text);
    const blockers = raw.filter((i) => i.severity === 'blocker' && grounded(i));
    const dropped = raw.filter((i) => i.severity === 'blocker' && !grounded(i));
    const minors = raw.filter((i) => i.severity !== 'blocker');
    return [
      {
        id: 'judge',
        kind: 'judge',
        label: '验收评审（对照目标、约束与记忆）',
        ok: blockers.length === 0,
        detail: [
          blockers.length ? `阻断：${blockers.map((b) => `${b.text}（证据：“${b.evidence}”）`).join('；')}` : (res.summary ?? '没有阻断问题'),
          minors.length ? `建议：${minors.map((m) => m.text).join('；')}` : '',
          dropped.length ? `已忽略 ${dropped.length} 条无法在产物中找到证据的阻断意见：${dropped.map((d) => d.text).join('；')}` : '',
        ]
          .filter(Boolean)
          .join('\n'),
      },
    ];
  }

  // —— 结束 ——

  private writeTrace(t: Task): void {
    const dir = join(this.d.tracesDir, t.id);
    mkdirSync(dir, { recursive: true });
    const events = this.d.store.events(t.id);
    writeFileSync(join(dir, 'trace.jsonl'), events.map((e) => JSON.stringify(e)).join('\n') + '\n');
    writeFileSync(join(dir, 'task.json'), `${JSON.stringify(t, null, 2)}\n`);
  }

  private async finish(t: Task, started: number, memoryOnly: boolean): Promise<void> {
    if (t.sessionId && !memoryOnly) t.artifacts = collectArtifacts(this.d.runtime.workspace(t.sessionId));
    for (const a of t.artifacts) this.ev(t, 'artifact', { ...a });
    t.status = 'done';
    t.metrics.durationMs = now() - started;
    if (memoryOnly) t.metrics.firstPass = true;
    if (t.outline) for (const s of t.outline.steps) if (s.status === 'pending' || s.status === 'running') s.status = 'done';
    this.phase(t, 'deliver');
    if (!memoryOnly) await this.reflect(t).catch((e) => this.ev(t, 'error', { message: `复盘失败：${e instanceof Error ? e.message : String(e)}` }));
    this.phase(t, 'done');
    this.ev(t, 'status', { status: 'done', durationMs: t.metrics.durationMs });
    this.writeTrace(t);
  }

  private async fail(t0: Task, started: number, error: unknown, signal: AbortSignal): Promise<void> {
    const t = t0; // 运行中的内存态就是最新状态（每次变化都已落库）
    const stopped = signal.aborted;
    const running = t.outline?.steps.find((s) => s.status === 'running');
    const e = error as Error & { phase?: Phase; step?: string };
    t.status = stopped ? 'stopped' : 'failed';
    t.error = { phase: e.phase ?? t.phase, message: stopped ? '已叫停' : (e.message ?? String(error)), ...(e.step ? { step: e.step } : running ? { step: `${running.id} ${running.title}` } : {}) };
    if (running && !stopped) running.status = 'failed';
    if (t.sessionId) t.artifacts = collectArtifacts(this.d.runtime.workspace(t.sessionId));
    t.metrics.durationMs = now() - started;
    this.save(t);
    for (const a of t.artifacts) this.ev(t, 'artifact', { ...a, partial: true });
    this.ev(t, 'error', { ...t.error, kept: t.artifacts.map((a) => a.path) });
    if (!stopped) await this.reflect(t).catch(() => undefined);
    this.ev(t, 'status', { status: t.status });
    this.writeTrace(t);
  }

  /**
   * 复盘：从执行记录（不是模型自评）提炼经验。
   * - 记忆类经验：本任务里“出错 → 换方法 → 通过检查”的才算验证过，直接生效；任务失败时只记为待确认。
   * - 技能类经验：任务成功且经验被验证时，生成技能新版本进入试用（门禁见 SkillRegistry）。
   * - 用到的记忆记账；用了试用版技能的任务给试用期计数。
   */
  private async reflect(t: Task): Promise<void> {
    this.phase(t, 'reflect');
    const ok = t.status === 'done';
    this.d.facts.settle(t.memories.map((m) => m.id), ok, t.id);
    const learned: NonNullable<Task['learned']> = { facts: [], summary: '' };

    const events = this.d.store.events(t.id);
    const errors = events.filter((e) => (e.type === 'tool' && e.data.phase === 'end' && e.data.isError) || e.type === 'error');
    const revisions = events.filter((e) => e.type === 'revise');
    const userMsgs = events.filter((e) => e.type === 'message');
    const notable = errors.length || revisions.length || userMsgs.length || !ok;

    if (notable) {
      const record = events
        .filter((e) => e.type !== 'text' && !(e.type === 'tool' && e.data.phase === 'start'))
        .map((e) => {
          const d = e.data;
          if (e.type === 'tool') return `#${e.seq} 工具 ${String(d.name)}${d.isError ? ' 出错' : ''}${d.exit !== undefined ? ` exit=${String(d.exit)}` : ''}：${clip(JSON.stringify(d.input ?? {}), 300)} → ${clip(String(d.output ?? ''), d.isError ? 500 : 160)}`;
          if (e.type === 'revise') return `#${e.seq} 修订：${clip(JSON.stringify(d), 600)}`;
          if (e.type === 'check') return `#${e.seq} 检查：${(d.results as CheckResult[]).map((r) => `${r.ok ? '✓' : '✗'}${r.label}${r.ok ? '' : `（${clip(r.detail, 200)}）`}`).join('；')}`;
          if (e.type === 'message') return `#${e.seq} 用户补充 / 纠正：${String(d.text)}`;
          if (e.type === 'step') return `#${e.seq} 步骤 ${String(d.id)} → ${String(d.status)}${d.note ? `：${clip(String(d.note), 160)}` : ''}`;
          if (e.type === 'error') return `#${e.seq} 错误：${clip(String(d.message), 300)}`;
          return '';
        })
        .filter(Boolean)
        .join('\n');
      const res = await askJson<{ lessons?: { target?: string; kind?: string; scope?: string; subject?: string; content?: string; evidence?: number[]; verified?: boolean }[]; summary?: string }>(
        this.model('small'),
        `你在复盘一次任务执行，目标是让下次做得更好（更少出错、更少返工、更少需要用户纠正）。只从执行记录中提炼“下次能直接用上”的经验，不要泛泛而谈，不要重复已有记忆。
每条经验：
- target：memory（关于环境 / 用户 / 项目的事实或约定，例如“沙箱里没有 pandas，用 csv 标准库”）或 skill（关于某个技能做法的改进，例如“先清洗千分位逗号再转数字”）。
- kind：lesson / convention / preference；scope：env（环境）/ global / project:名称 / skill:技能名。
- subject（10 字内）、content（可执行的一句话规则）。
- evidence：支撑它的记录编号（#后面的数字）。
- verified：记录里是否能看到“按这条做之后成功了”（出错后换方法并通过了后续步骤或检查）。
没有值得沉淀的就返回空数组。最多 4 条。输出 {"lessons": [...], "summary": "一句话复盘"}`,
        `任务：${t.title}\n结果：${ok ? '成功' : `失败（${t.error?.message ?? ''}）`}；修复 ${t.metrics.repairRounds} 轮；计划修订 ${t.metrics.planRevisions} 次；工具出错 ${t.metrics.toolErrors} 次\n使用技能：${t.skill ? `${t.skill} v${t.skillVersion}` : '无'}\n已用记忆：${t.memories.map((m) => `#${m.id} ${m.content}`).join('；') || '无'}\n\n执行记录：\n${clip(record, 20_000)}`,
        { maxTokens: 1500 },
      );
      learned.summary = String(res?.summary ?? '');
      const skillLessons: string[] = [];
      for (const l of (res?.lessons ?? []).slice(0, 4)) {
        if (!l?.content || !l.subject) continue;
        const verified = Boolean(l.verified) && ok;
        if (l.target === 'skill' && t.skill) {
          if (verified) skillLessons.push(String(l.content));
          else {
            const out = await this.d.facts.write({ kind: 'lesson', scope: `skill:${t.skill}`, subject: String(l.subject), content: String(l.content), source: 'reflection', status: 'pending', confidence: 0.4, evidence: { taskId: t.id, events: (l.evidence ?? []).map(Number).filter(Number.isFinite), note: '未验证的技能经验' } });
            learned.facts.push({ id: out.fact.id, action: out.action, content: out.fact.content, status: out.fact.status });
          }
          continue;
        }
        const out = await this.d.facts.write({
          kind: l.kind === 'convention' || l.kind === 'preference' ? l.kind : 'lesson',
          scope: normalizeScope(l.scope ?? 'env'),
          subject: String(l.subject),
          content: String(l.content),
          source: 'reflection',
          status: verified ? 'active' : 'pending',
          confidence: verified ? 0.65 : 0.4,
          evidence: { taskId: t.id, events: (l.evidence ?? []).map(Number).filter(Number.isFinite), note: verified ? '本任务中验证过' : '未验证，待确认' },
        });
        learned.facts.push({ id: out.fact.id, action: out.action, content: out.fact.content, status: out.fact.status });
      }
      if (skillLessons.length && t.skill) {
        const st = this.d.skills.state(t.skill);
        const ver = st ? this.d.skills.propose(t.skill, skillLessons, { reason: `任务 ${t.id} 复盘：${learned.summary}`, taskIds: [t.id], baseline: this.skillStats(t.skill, st.stable) }) : undefined;
        learned.skill = ver
          ? { name: t.skill, version: ver.v, decision: 'trial', reason: `生成 v${ver.v} 进入试用（${skillLessons.length} 条经验）；接下来 2 次任务不差于基线才转正` }
          : { name: t.skill, decision: 'skipped', reason: st?.trial ? '已有试用中的版本，本次经验暂不生成新版本' : '经验与已有内容重复或技能已固定版本' };
      }
    } else {
      learned.summary = '一次通过，没有出错和返工，无需沉淀新经验。';
    }

    // 试用期计数
    if (t.skill && t.skillVersion) {
      const verdict = this.d.skills.settleTrial(t.skill, t.skillVersion, { ok, firstPass: t.metrics.firstPass, repairs: t.metrics.repairRounds }, () => this.skillStats(t.skill as string, t.skillVersion));
      if (verdict && verdict.decision !== 'continue') learned.skill = { name: t.skill, version: t.skillVersion, decision: verdict.decision, reason: verdict.reason };
      else if (verdict && (!learned.skill || learned.skill.decision === 'skipped')) learned.skill = { name: t.skill, version: t.skillVersion, decision: 'trial', reason: `本次使用试用版 v${t.skillVersion}：${verdict.reason}` };
    }
    // 同一任务多轮（纠正 / 重试）后再次复盘：保留之前的沉淀，不让“这次没改”覆盖“上次生成了试用版”
    const before = t.learned;
    if (before) {
      learned.facts = [...before.facts.filter((f) => !learned.facts.some((x) => x.id === f.id)), ...learned.facts];
      if (before.skill && (!learned.skill || learned.skill.decision === 'skipped')) learned.skill = before.skill;
    }
    t.learned = learned;
    this.save(t);
    this.ev(t, 'learn', learned as unknown as Record<string, unknown>);
  }

  // —— 计划工具（执行者调用） ——

  stepUpdate(sessionId: string, id: string, status: string, note?: string): string {
    const t = this.liveTask(sessionId);
    if (!t.outline) return '这是简单任务，没有计划，不需要调用 plan_step。';
    const s = t.outline.steps.find((x) => x.id === id);
    if (!s) return `没有步骤 ${id}。现有步骤：${t.outline.steps.map((x) => x.id).join(', ')}`;
    s.status = (['pending', 'running', 'done', 'failed', 'skipped'].includes(status) ? status : 'running') as PlanStep['status'];
    if (note) s.note = clip(note, 600);
    this.save(t);
    this.ev(t, 'step', { id, status: s.status, title: s.title, ...(note ? { note: s.note } : {}) });
    return `已记录：${id} → ${s.status}`;
  }

  revise(sessionId: string, reason: string, steps: readonly { id?: string; title?: string; detail?: string; check?: string }[]): string {
    const t = this.liveTask(sessionId);
    const prev: Outline = t.outline ?? { version: 0, goal: t.input.slice(0, 200), constraints: [], steps: [], deliverables: [] };
    const kept = prev.steps.filter((s) => s.status === 'done' || s.status === 'skipped');
    const fresh: PlanStep[] = steps.slice(0, 9).map((s, i) => ({ id: String(s.id ?? `r${prev.version + 1}_${i + 1}`), title: String(s.title ?? `步骤 ${i + 1}`), ...(s.detail ? { detail: String(s.detail) } : {}), ...(s.check ? { check: String(s.check) } : {}), status: 'pending' }));
    const ids = new Set(kept.map((s) => s.id));
    t.outline = { ...prev, version: prev.version + 1, steps: [...kept, ...fresh.filter((s) => !ids.has(s.id))], reason: clip(reason, 600) };
    t.metrics.planRevisions += 1;
    this.save(t);
    this.ev(t, 'revise', { kind: 'plan', reason: t.outline.reason, from: prev.version, to: t.outline.version, dropped: prev.steps.filter((s) => !ids.has(s.id) && !fresh.some((f) => f.id === s.id)).map((s) => `${s.id} ${s.title}`), steps: t.outline.steps });
    return `计划已修订为 v${t.outline.version}：${t.outline.steps.map((s) => `${s.id} ${s.title}[${s.status}]`).join('；')}`;
  }

  private liveTask(sessionId: string): Task {
    const t = this.taskBySession(sessionId);
    if (!t) throw new Error('当前会话不属于任何任务');
    return t;
  }

  // —— 回放复现：只用执行记录（不调用模型）在全新工作区重放写文件与命令，比对产物哈希 ——

  async replay(id: string): Promise<{ workspace: string; steps: number; matched: string[]; differed: string[]; missing: string[]; extra: string[]; log: { seq: number; name: string; ok: boolean; note: string }[] }> {
    const t = this.mustGet(id);
    if (!t.sessionId) throw new Error('任务没有工作区');
    const src = this.d.runtime.workspace(t.sessionId);
    const wsId = `replay_${t.id}_${Date.now().toString(36)}`;
    const ws = this.d.runtime.workspace(wsId);
    if (existsSync(join(src.hostDir, 'inputs'))) cpSync(join(src.hostDir, 'inputs'), join(ws.hostDir, 'inputs'), { recursive: true });
    const log: { seq: number; name: string; ok: boolean; note: string }[] = [];
    for (const e of this.d.store.events(id)) {
      if (e.type !== 'tool' || e.data.phase !== 'end') continue;
      const name = String(e.data.name);
      const input = (e.data.input ?? {}) as Record<string, unknown>;
      try {
        if (name === 'write_file') {
          ws.write(String(input.path), String(input.content ?? ''));
          log.push({ seq: e.seq, name, ok: true, note: String(input.path) });
        } else if (name === 'edit_file') {
          const p = String(input.path);
          const cur = ws.read(p).toString('utf8');
          const old = String(input.old_string ?? '');
          if (!cur.includes(old)) {
            log.push({ seq: e.seq, name, ok: false, note: `${p}：找不到要替换的内容` });
            continue;
          }
          ws.write(p, input.replace_all ? cur.split(old).join(String(input.new_string ?? '')) : cur.replace(old, String(input.new_string ?? '')));
          log.push({ seq: e.seq, name, ok: true, note: p });
        } else if (name === 'bash') {
          const r = await ws.exec(String(input.command ?? ''), { timeoutMs: 120_000 });
          const want = typeof e.data.exit === 'number' ? e.data.exit : undefined;
          log.push({ seq: e.seq, name, ok: want === undefined || want === r.exitCode, note: `${clip(String(input.command), 120)} → exit ${r.exitCode}${want !== undefined && want !== r.exitCode ? `（原记录 ${want}）` : ''}` });
        }
      } catch (error) {
        log.push({ seq: e.seq, name, ok: false, note: error instanceof Error ? error.message : String(error) });
      }
    }
    const now2 = collectArtifacts(ws);
    const orig = new Map(t.artifacts.map((a) => [a.path, a.sha256]));
    const got = new Map(now2.map((a) => [a.path, a.sha256]));
    const result = {
      workspace: wsId,
      steps: log.length,
      matched: [...orig].filter(([p, h]) => got.get(p) === h).map(([p]) => p),
      differed: [...orig].filter(([p, h]) => got.has(p) && got.get(p) !== h).map(([p]) => p),
      missing: [...orig.keys()].filter((p) => !got.has(p)),
      extra: [...got.keys()].filter((p) => !orig.has(p)),
      log,
    };
    this.ev(t, 'message', { text: `回放复现：${result.matched.length}/${orig.size} 个产物哈希一致`, replay: { matched: result.matched.length, differed: result.differed, missing: result.missing } });
    rmSync(join(ws.tmpDir), { recursive: true, force: true });
    return result;
  }
}
