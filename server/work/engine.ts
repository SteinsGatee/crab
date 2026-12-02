/**
 * 引擎：触发、决定、后台工作、通知、主 Agent 状态的唯一写入者（见 docs/design/2026-12-02-v0.4-main-agent.md）。
 *
 * 规则（在代码里保证，不靠提示词）：
 * - 触发幂等：同一来源同一 externalId 只处理一次；
 * - 订阅优先：人在某个工作订阅的线程里说话，直接送达该工作（已结束但未被叫停的会恢复），不经过主 Agent；
 * - 准入：外部来源的人必须在允许名单 / 开放群里，否则不会到达主 Agent；
 * - 其余需要判断的事（你的消息、被允许的请求、规则到点、命中规则的群消息）都交给主 Agent；
 *   主 Agent 一次只跑一轮，期间到达的输入合并进下一轮；
 * - 后台工作的授权（Mandate）在派出时确定、不可变；规则触发的主动工作在 proactive = record 时只记录建议；
 * - 先落库再执行；重启后中断的执行带恢复说明重新排队；
 * - 后台工作并发受槽位限制，人的消息额外保留一个槽位。
 */
import { randomUUID } from 'node:crypto';
import type { WorkConfig, WorkRule } from '../core/config.ts';
import type { Actor, ChannelAddress, Decision, Input, MainState, Notice, Report, ReportStatus, Stage, Ticket, TicketEvent, Trigger } from './model.ts';
import { latestReport, PERSON_STAGES, stageOf } from './model.ts';
import type { WorkStore } from './store.ts';

// —— 端口 ——

export interface SourceStatus {
  readonly state: 'ok' | 'off' | 'error' | 'setup';
  readonly detail?: string;
}

export interface Source {
  readonly id: string;
  readonly label: string;
  /** 它的触发是否需要判断（本机工作痕迹只存档） */
  readonly evaluates: boolean;
  /** 此人在此处直接提需求是否被允许（准入，确定性） */
  allows(trigger: Trigger): boolean;
  send?(channel: ChannelAddress, text: string): Promise<void>;
  start?(ctx: { receive: (t: Trigger) => void }): Promise<void> | void;
  stop?(): Promise<void> | void;
  status(): SourceStatus;
}

export interface Assessment {
  readonly accept: boolean;
  readonly ruleId?: string;
  readonly title: string;
  readonly reason: string;
}

/** 预筛：群里没有直接点名的消息，是否可能命中某条规则（命中才交给主 Agent，避免为闲聊调用大模型） */
export interface Assessor {
  assess(batch: readonly Trigger[], rules: readonly WorkRule[]): Promise<Assessment>;
}

export interface TurnTarget {
  readonly kind: 'main' | 'work';
  /** 后台工作的负责人（团队成员） */
  readonly agent?: string;
  /** 这项工作的共享工作目录所属会话（第一位成员的会话）；接手的成员绑定到同一目录 */
  readonly workspaceOf?: string;
  readonly id: string;
  readonly title: string;
  readonly sessionId?: string;
}

export interface TurnResult {
  readonly text: string;
  readonly sessionId: string;
}

export interface Executor {
  /**
   * onSession：会话一创建就回调（工具在本轮内就要靠会话 id 识别主 Agent / 后台工作）；
   * onArtifact：成员保存了文档、写了文件（从工具调用中捕获）。
   */
  runTurn(target: TurnTarget, input: string, signal: AbortSignal, onSession?: (sessionId: string) => void, onArtifact?: (a: { kind: 'doc' | 'file'; ref: string; title: string }) => void): Promise<TurnResult>;
}

export type WorkEvent =
  | { type: 'work'; work: WorkView }
  | { type: 'notice'; notice: Notice }
  | { type: 'main'; state: { sessionId?: string; running: boolean } };

export interface WorkView {
  readonly id: string;
  readonly title: string;
  readonly assignee: string;
  readonly stage: Stage;
  readonly source: string;
  readonly actor: Actor;
  readonly ruleName?: string;
  readonly sessionId?: string;
  readonly report?: Report;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly ended?: Ticket['ended'];
}

export function viewOf(t: Ticket): WorkView {
  const r = latestReport(t);
  return {
    id: t.id,
    title: t.title,
    assignee: t.assignee ?? 'engineer',
    stage: stageOf(t),
    source: t.origin.source,
    actor: t.mandate.actor,
    ...(t.mandate.ruleName ? { ruleName: t.mandate.ruleName } : {}),
    ...(t.sessionId ? { sessionId: t.sessionId } : {}),
    ...(r ? { report: r } : {}),
    createdAt: t.createdAt,
    updatedAt: t.updatedAt,
    ...(t.ended ? { ended: t.ended } : {}),
  };
}

const RESTART_NOTE = '（服务重启，上一轮执行被中断。先检查工作目录和已经做过的外部动作，避免重复，再继续。）';
const SYSTEM: Actor = { id: 'system', name: '系统', kind: 'system' };
const REPORT_LABEL: Record<ReportStatus, string> = { progress: '进展', question: '等你回答', ready: '待你验收', blocked: '受阻', failed: '失败', dropped: '无需处理' };

/** 团队成员（来自 agents/*.md） */
export interface Member {
  readonly name: string;
  readonly title: string;
}

/** 交接上限：防止成员之间无限来回（参考 multica 小队的固定上限） */
export const MAX_HANDOFFS = 8;
export const MAX_PAIR_ROUNDS = 3;

export interface EngineOptions {
  readonly store: WorkStore;
  readonly members?: () => readonly Member[];
  readonly defaultAssignee?: string;
  readonly config: () => WorkConfig;
  readonly executor: Executor;
  readonly assessor: Assessor;
  readonly now?: () => number;
}

export class WorkEngine {
  private readonly store: WorkStore;
  private readonly config: () => WorkConfig;
  private readonly executor: Executor;
  private readonly assessor: Assessor;
  private readonly now: () => number;
  private readonly members: () => readonly Member[];
  private readonly defaultAssignee: string;
  readonly sources = new Map<string, Source>();
  private readonly listeners = new Set<(e: WorkEvent) => void>();
  private readonly running = new Map<string, AbortController>();
  private mainController: AbortController | undefined;
  private readonly inflight = new Set<Promise<unknown>>();

  constructor(o: EngineOptions) {
    this.store = o.store;
    this.config = o.config;
    this.executor = o.executor;
    this.assessor = o.assessor;
    this.now = o.now ?? Date.now;
    this.members = o.members ?? (() => [{ name: 'engineer', title: '工程师' }]);
    this.defaultAssignee = o.defaultAssignee ?? 'engineer';
  }

  memberTitle(name: string): string {
    return this.members().find((m) => m.name === name)?.title ?? name;
  }

  private resolveAssignee(name?: string): string {
    const list = this.members();
    if (!name) return list.some((m) => m.name === this.defaultAssignee) ? this.defaultAssignee : (list[0]?.name ?? this.defaultAssignee);
    const hit = list.find((m) => m.name === name || m.title === name);
    if (!hit) throw new Error(`团队里没有成员「${name}」。可选：${list.map((m) => `${m.name}（${m.title}）`).join('、')}`);
    return hit.name;
  }

  // —— 订阅与生命周期 ——

  on(fn: (e: WorkEvent) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(e: WorkEvent): void {
    for (const fn of this.listeners) {
      try {
        fn(e);
      } catch {
        // 监听者异常不影响引擎
      }
    }
  }

  private track<T>(p: Promise<T>): Promise<T> {
    this.inflight.add(p);
    void p.finally(() => this.inflight.delete(p)).catch(() => undefined);
    return p;
  }

  /** 等待所有进行中的判断与执行结束（测试、关停用） */
  async idle(): Promise<void> {
    while (this.inflight.size) await Promise.allSettled([...this.inflight]);
  }

  registerSource(s: Source): () => void {
    this.sources.set(s.id, s);
    return () => this.sources.delete(s.id);
  }

  sourceLabel(id: string): string {
    return this.sources.get(id)?.label ?? id;
  }

  private notice(n: Omit<Notice, 'id' | 'ts'> & { ts?: number }): Notice {
    const full: Notice = { id: randomUUID(), ts: n.ts ?? this.now(), ...n } as Notice;
    this.store.addNotice(full);
    this.emit({ type: 'notice', notice: full });
    return full;
  }

  // —— 主 Agent ——

  main(): MainState {
    const raw = this.store.get('main');
    return raw ? (JSON.parse(raw) as MainState) : { run: 'idle', pending: [], noticesSeen: 0 };
  }

  private saveMain(m: MainState): void {
    this.store.set('main', JSON.stringify(m));
    this.emit({ type: 'main', state: { ...(m.sessionId ? { sessionId: m.sessionId } : {}), running: m.run === 'running' } });
  }

  isMainSession(sessionId: string): boolean {
    return Boolean(sessionId) && this.main().sessionId === sessionId;
  }

  /** 你在主对话里说话 */
  say(text: string, actor: Actor = { id: 'owner', name: '你', kind: 'person' }): MainState {
    const m = this.main();
    m.pending.push({ id: randomUUID(), text, actor, ts: this.now() });
    this.saveMain(m);
    this.runMain();
    return m;
  }

  private toMain(input: Input): void {
    const m = this.main();
    m.pending.push(input);
    this.saveMain(m);
    this.runMain();
  }

  stopMain(): boolean {
    if (!this.mainController) return false;
    this.mainController.abort();
    return true;
  }

  private runMain(): void {
    const m = this.main();
    if (m.run === 'running' || this.mainController || !m.pending.length) return;
    const inputs = m.pending;
    // 未读通知（工作汇报、被忽略的请求等）作为上下文带上，不单独触发模型调用
    const unseen = this.store.notices({ since: m.noticesSeen, limit: 50 }).filter((n) => n.kind === 'work_report' || n.kind === 'work_ended' || n.kind === 'suggestion');
    m.pending = [];
    m.run = 'running';
    m.noticesSeen = this.now();
    this.saveMain(m);
    const own = inputs.filter((i) => i.actor.id === 'owner');
    const others = inputs.filter((i) => i.actor.id !== 'owner');
    const parts = [
      unseen.length ? `<notices>\n${unseen.map((n) => `- ${n.text}`).join('\n')}\n</notices>` : '',
      others.length ? `<events>\n${others.map((i) => i.text).join('\n\n')}\n</events>` : '',
      own.map((i) => i.text).join('\n\n'),
    ].filter(Boolean);
    const input = parts.join('\n\n');
    const controller = new AbortController();
    this.mainController = controller;
    const p = (async () => {
      try {
        const res = await this.executor.runTurn({ kind: 'main', id: 'main', title: 'Crab', ...(m.sessionId ? { sessionId: m.sessionId } : {}) }, input, controller.signal, (sid) => {
          const cur = this.main();
          if (cur.sessionId !== sid) {
            cur.sessionId = sid;
            this.saveMain(cur);
          }
        });
        const cur = this.main();
        cur.sessionId = res.sessionId;
        cur.run = 'idle';
        this.saveMain(cur);
      } catch (error) {
        const cur = this.main();
        cur.run = 'idle';
        this.saveMain(cur);
        if (!controller.signal.aborted) this.notice({ kind: 'ignored', text: `主 Agent 出错：${error instanceof Error ? error.message : String(error)}` });
      } finally {
        this.mainController = undefined;
        if (this.main().pending.length) this.runMain();
      }
    })();
    this.track(p);
  }

  // —— 来源入口 ——

  receive(t: Trigger): 'stored' | 'duplicate' {
    if (!this.store.insertTrigger(t)) return 'duplicate';
    // 1) 订阅：人在某个工作的线程里说话，直接送达
    if (t.actor.kind === 'person') {
      const subscribed = this.store.tickets({ limit: 1000 }).filter((k) => k.threads.includes(t.thread) && k.ended?.outcome !== 'stopped');
      if (subscribed.length) {
        for (const k of subscribed) this.deliver(k, { id: randomUUID(), text: t.text, actor: t.actor, triggerId: t.id, ts: t.ts }, 'message');
        this.store.setDisposition(t.id, 'delivered', { ticketId: subscribed[0]?.id as string });
        return 'stored';
      }
    }
    const source = this.sources.get(t.source);
    if (source && !source.evaluates) {
      this.store.setDisposition(t.id, 'archived');
      return 'stored';
    }
    // 2) 你在主对话里说的话
    if (t.source === 'chat') {
      this.store.setDisposition(t.id, 'main');
      this.say(t.text, t.actor);
      return 'stored';
    }
    // 3) 规则到点
    if (t.ruleId) {
      const rule = this.config().rules.find((r) => r.id === t.ruleId && r.enabled);
      if (!rule) {
        this.decide({ thread: t.thread, triggerIds: [t.id], outcome: 'ignore', strength: 'inferred', reason: '规则已停用或不存在' });
        return 'stored';
      }
      this.store.setDisposition(t.id, 'main');
      this.notice({ kind: 'rule', text: `规则「${rule.name}」到点`, triggerId: t.id, source: t.source, actor: t.actor });
      this.toMain({ id: randomUUID(), actor: t.actor, triggerId: t.id, ts: t.ts, text: `[规则到点 trigger=${t.id}] 规则「${rule.name}」：${rule.instruction}` });
      return 'stored';
    }
    // 4) 直接找它的人：准入
    if (t.addressed && t.actor.kind === 'person') {
      if (source && !source.allows(t)) {
        const d = this.decide({ thread: t.thread, triggerIds: [t.id], outcome: 'ignore', strength: 'explicit', reason: `${t.actor.name ?? t.actor.id} 不在允许名单里` });
        this.notice({ kind: 'ignored', text: `${this.sourceLabel(t.source)}：${t.actor.name ?? t.actor.id} 不在允许名单，未处理`, triggerId: t.id, decisionId: d.id, source: t.source, actor: t.actor });
        return 'stored';
      }
      this.store.setDisposition(t.id, 'main');
      this.notice({ kind: 'request', text: t.text, triggerId: t.id, source: t.source, actor: t.actor });
      this.toMain({ id: randomUUID(), actor: t.actor, triggerId: t.id, ts: t.ts, text: `[${this.sourceLabel(t.source)}请求 trigger=${t.id}${t.meta?.chatType === 'p2p' ? ' 私聊' : ' 群聊'}] ${t.actor.name ?? t.actor.id}：${t.text}` });
      return 'stored';
    }
    // 5) 没有点名：只有可能命中规则时才交给主 Agent
    this.store.setDisposition(t.id, 'queued');
    this.track(this.prefilter(t));
    return 'stored';
  }

  private async prefilter(t: Trigger): Promise<void> {
    const rules = this.config().rules.filter((r) => r.enabled && !r.cron);
    let a: Assessment = { accept: false, title: '', reason: '没有直接找它，也没有适用的规则' };
    if (rules.length && t.actor.kind === 'person') {
      try {
        a = await this.assessor.assess([t], rules);
      } catch (error) {
        a = { accept: false, title: '', reason: `预筛失败：${error instanceof Error ? error.message : String(error)}` };
      }
    }
    const rule = a.ruleId ? rules.find((r) => r.id === a.ruleId) : undefined;
    if (!a.accept || !rule) {
      this.decide({ thread: t.thread, triggerIds: [t.id], outcome: 'ignore', strength: 'inferred', reason: a.reason });
      return;
    }
    this.store.setDisposition(t.id, 'main');
    this.notice({ kind: 'request', text: t.text, triggerId: t.id, source: t.source, actor: t.actor });
    this.toMain({ id: randomUUID(), actor: t.actor, triggerId: t.id, ts: t.ts, text: `[${this.sourceLabel(t.source)}消息 trigger=${t.id}，未点名，可能命中规则「${rule.name}」：${rule.instruction}] ${t.actor.name ?? t.actor.id}：${t.text}` });
  }

  private decide(d: Omit<Decision, 'id' | 'ts'>): Decision {
    const full: Decision = { id: randomUUID(), ts: this.now(), ...d } as Decision;
    this.store.saveDecision(full);
    for (const id of d.triggerIds) this.store.setDisposition(id, d.outcome === 'accept' ? 'accepted' : d.outcome, { decisionId: full.id, ...(d.ticketId ? { ticketId: d.ticketId } : {}) });
    return full;
  }

  // —— 主 Agent 的动作（工具调用） ——

  /** 派出后台工作。来自规则 / 未点名消息的主动工作在 record 模式下只记录建议。 */
  startWork(o: { title: string; brief: string; triggerId?: string; assignee?: string }): { work?: WorkView; recorded?: Decision } {
    const cfg = this.config();
    const assignee = this.resolveAssignee(o.assignee);
    const t = o.triggerId ? this.store.trigger(o.triggerId) : undefined;
    if (o.triggerId && !t) throw new Error(`没有这个触发：${o.triggerId}`);
    const ruleId = t?.ruleId ?? (t && !t.addressed ? cfg.rules.find((r) => r.enabled && !r.cron)?.id : undefined);
    const rule = ruleId ? cfg.rules.find((r) => r.id === ruleId) : undefined;
    const explicit = !t || (t.addressed && t.actor.kind === 'person');
    if (!explicit && cfg.proactive === 'record') {
      const d = this.decide({ thread: t?.thread ?? 'main', triggerIds: t ? [t.id] : [], outcome: 'record', strength: 'inferred', ...(rule ? { ruleId: rule.id } : {}), reason: rule ? `规则「${rule.name}」` : '主动工作', wouldDo: `${o.title}\n${o.brief}`, assignee });
      this.notice({ kind: 'suggestion', text: `建议：${o.title}（主动工作处于“只记录”模式，等你确认）`, decisionId: d.id, ...(t ? { triggerId: t.id } : {}) });
      return { recorded: d };
    }
    const decision = this.decide({ thread: t?.thread ?? 'main', triggerIds: t ? [t.id] : [], outcome: 'accept', strength: explicit ? 'explicit' : 'inferred', ...(rule ? { ruleId: rule.id } : {}), reason: explicit ? '直接提出的请求' : `规则「${rule?.name ?? ''}」` });
    const ticket = this.createWork({ title: o.title, brief: o.brief, assignee, decision, ...(t ? { trigger: t } : {}), ...(rule ? { rule } : {}) });
    this.store.saveDecision({ ...decision, ticketId: ticket.id });
    if (t) this.store.setDisposition(t.id, 'accepted', { ticketId: ticket.id, decisionId: decision.id });
    // 外部来源：确认一次，说清要做什么
    if (ticket.channel) void this.track(this.reply(ticket.channel, `收到，我来处理：${ticket.title}`, ticket.id));
    this.dispatch();
    return { work: viewOf(this.ticket(ticket.id)) };
  }

  private createWork(o: { title: string; brief: string; assignee: string; decision: Decision; trigger?: Trigger; rule?: WorkRule }): Ticket {
    const ts = this.now();
    const t = o.trigger;
    const owner: Actor = { id: 'owner', name: '你', kind: 'person' };
    const actor: Actor = t ? (o.decision.strength === 'explicit' ? t.actor : { id: `rule:${o.rule?.id ?? 'auto'}`, name: o.rule ? `规则「${o.rule.name}」` : '主动工作', kind: 'system' }) : owner;
    const id = `W${ts.toString(36).toUpperCase()}${randomUUID().slice(0, 3).toUpperCase()}`;
    const request = t ? `\n\n原始请求（${this.sourceLabel(t.source)} · ${t.actor.name ?? t.actor.id}）：\n${t.text}` : '';
    const ticket: Ticket = {
      id,
      title: o.title.slice(0, 60),
      origin: { source: t?.source ?? 'chat', thread: t?.thread ?? `chat:work:${id}`, triggerId: t?.id ?? '', decisionId: o.decision.id },
      threads: [t?.thread ?? `chat:work:${id}`],
      ...(t?.channel ? { channel: t.channel } : {}),
      mandate: {
        strength: o.decision.strength,
        actor,
        source: t?.source ?? 'chat',
        ...(o.rule ? { ruleId: o.rule.id, ruleName: o.rule.name } : {}),
        scope: o.decision.strength === 'explicit' ? '完成请求本身；超出范围、需要设计决定或有不可逆外部影响时停下来问' : `按规则「${o.rule?.name ?? ''}」完成，交付前不对外发布`,
      },
      assignee: o.assignee,
      runs: [],
      run: 'none',
      pending: [{ id: randomUUID(), text: `${o.brief}${request}`, actor: { id: 'main', name: 'Crab', kind: 'system' }, ...(t ? { triggerId: t.id } : {}), ts }],
      reports: [],
      events: [{ ts, kind: 'created', text: o.brief, actor }],
      createdAt: ts,
      updatedAt: ts,
    };
    this.store.saveTicket(ticket);
    this.emit({ type: 'work', work: viewOf(ticket) });
    this.notice({ kind: 'work_started', text: `${ticket.title}（${this.memberTitle(ticket.assignee)}）`, workId: ticket.id, ...(t ? { triggerId: t.id, source: t.source, actor: t.actor } : {}) });
    return ticket;
  }

  /** 主 Agent 直接回复某个来源的请求（不派工作的简单问答） */
  async replyTo(triggerId: string, text: string): Promise<void> {
    const t = this.store.trigger(triggerId);
    if (!t?.channel) throw new Error('这个触发没有可回复的渠道（主对话里的消息直接回答即可）');
    await this.reply(t.channel, text);
    if (!t.decisionId) this.decide({ thread: t.thread, triggerIds: [t.id], outcome: 'accept', strength: 'explicit', reason: '直接回答' });
    this.notice({ kind: 'replied', text: `已回复 ${t.actor.name ?? t.actor.id}：${text.slice(0, 120)}`, triggerId: t.id, source: t.source, actor: t.actor });
  }

  ignore(triggerId: string, reason: string): Decision {
    const t = this.store.trigger(triggerId);
    if (!t) throw new Error(`没有这个触发：${triggerId}`);
    return this.decide({ thread: t.thread, triggerIds: [t.id], outcome: 'ignore', strength: t.addressed ? 'explicit' : 'inferred', reason });
  }

  // —— 后台工作 ——

  ticket(id: string): Ticket {
    const t = this.store.ticket(id);
    if (!t) throw new Error(`未找到工作 ${id}`);
    return normalize(t);
  }

  ticketBySession(sessionId: string): Ticket | undefined {
    return this.store.tickets({ limit: 2000 }).find((t) => t.sessionId === sessionId);
  }

  private save(t: Ticket): void {
    this.store.saveTicket(t);
    this.emit({ type: 'work', work: viewOf(t) });
  }

  private deliver(t: Ticket, input: Input, kind: TicketEvent['kind']): void {
    if (t.ended?.outcome === 'stopped') throw new Error('这项工作已被叫停');
    if (t.ended) {
      delete t.ended;
      t.events.push({ ts: input.ts, kind: 'resumed', actor: input.actor });
    }
    t.pending.push(input);
    t.events.push({ ts: input.ts, kind, text: input.text, actor: input.actor });
    if (t.run !== 'running') t.run = 'queued';
    this.save(t);
    this.dispatch();
  }

  /** 给某项工作发消息（你回答问题 / 补充要求 / 提修改意见，或主 Agent 转达） */
  message(workId: string, text: string, actor: Actor, kind: 'message' | 'returned' = 'message'): Ticket {
    const t = this.ticket(workId);
    this.deliver(t, { id: randomUUID(), text: kind === 'returned' ? `验收未通过，请修改：${text}` : text, actor, ts: this.now() }, kind);
    return t;
  }

  accept(workId: string, actor: Actor, comment?: string): Ticket {
    const t = this.ticket(workId);
    if (t.ended) throw new Error('这项工作已结束');
    t.events.push({ ts: this.now(), kind: 'accepted', actor, ...(comment ? { text: comment } : {}) });
    t.ended = { at: this.now(), by: 'person', outcome: 'done', ...(comment ? { reason: comment } : {}) };
    this.save(t);
    this.notice({ kind: 'work_ended', text: `「${t.title}」已验收完成`, workId: t.id });
    return t;
  }

  stop(workId: string, actor: Actor, reason?: string): Ticket {
    const t = this.ticket(workId);
    this.running.get(t.id)?.abort();
    t.pending = [];
    if (t.run !== 'none') t.run = 'idle';
    t.events.push({ ts: this.now(), kind: 'stopped', actor, ...(reason ? { text: reason } : {}) });
    t.ended = { at: this.now(), by: 'person', outcome: 'stopped', ...(reason ? { reason } : {}) };
    this.save(t);
    this.notice({ kind: 'work_ended', text: `「${t.title}」已叫停${reason ? `：${reason}` : ''}`, workId: t.id });
    return t;
  }

  retry(workId: string, actor: Actor): Ticket {
    const t = this.ticket(workId);
    const st = stageOf(t);
    if (st !== 'failed' && st !== 'blocked') throw new Error('只有受阻或失败的工作可以重试');
    this.deliver(t, { id: randomUUID(), text: '请重试上一步。先检查当前状态，避免重复已经完成的外部动作。', actor, ts: this.now() }, 'retried');
    return t;
  }

  /** 建议（只记录的主动工作）：开始做 / 忽略 */
  resolveSuggestion(decisionId: string, action: 'start' | 'dismiss', actor: Actor): WorkView | undefined {
    const d = this.store.decision(decisionId);
    if (!d || d.outcome !== 'record') throw new Error('不是待处理的建议');
    if (d.resolved) throw new Error('已处理');
    if (action === 'dismiss') {
      this.store.saveDecision({ ...d, resolved: 'dismissed' });
      return undefined;
    }
    const t = d.triggerIds[0] ? this.store.trigger(d.triggerIds[0]) : undefined;
    const rule = this.config().rules.find((r) => r.id === d.ruleId);
    const [title = '主动工作', ...rest] = (d.wouldDo ?? '').split('\n');
    const accepted = this.decide({ thread: d.thread, triggerIds: d.triggerIds, outcome: 'accept', strength: 'inferred', ...(d.ruleId ? { ruleId: d.ruleId } : {}), reason: `${actor.name ?? '你'}确认开始：${d.reason}` });
    const ticket = this.createWork({ title, brief: rest.join('\n') || title, assignee: this.resolveAssignee(d.assignee), decision: accepted, ...(t ? { trigger: t } : {}), ...(rule ? { rule } : {}) });
    this.store.saveDecision({ ...d, resolved: 'started', ticketId: ticket.id });
    this.dispatch();
    return viewOf(this.ticket(ticket.id));
  }

  /** 后台工作汇报（report 工具） */
  report(workId: string, r: { status: ReportStatus; summary: string; question?: Report['question']; title?: string }): Report {
    const t = this.ticket(workId);
    const report: Report = { id: randomUUID(), status: r.status, by: t.assignee, summary: r.summary, ...(r.question ? { question: r.question } : {}), ts: this.now() };
    t.reports.push(report);
    // 标题只由第一位负责人确定，接手的成员不改名（避免“写周报”被审查员改成“核查”）
    if (r.title && new Set(t.runs.map((x) => x.agent)).size <= 1) t.title = r.title.slice(0, 60);
    t.events.push({ ts: report.ts, kind: 'report', text: r.summary });
    if (r.status === 'dropped') t.ended = { at: this.now(), by: 'executor', outcome: 'dropped', reason: r.summary };
    this.save(t);
    if (r.status !== 'progress') this.notice({ kind: 'work_report', status: r.status, text: `「${t.title}」${REPORT_LABEL[r.status]}：${r.question?.text ?? r.summary}`, workId: t.id });
    return report;
  }

  /**
   * 成员之间交接：负责人换成 to，附言作为输入；to 之前在这项工作上有会话就接着用。
   * 超过上限（总次数 / 同一对成员来回轮数）时不再交接，改为受阻交给人决定。
   */
  handoff(workId: string, from: string, to: string, note: string): { ok: boolean; reason?: string } {
    const t = this.ticket(workId);
    const target = this.resolveAssignee(to);
    if (target === t.assignee) return { ok: false, reason: '已经是负责人' };
    const handoffs = t.events.filter((e) => e.kind === 'handoff');
    const pair = handoffs.filter((e) => e.text?.startsWith(`${from}→${target}：`) || e.text?.startsWith(`${target}→${from}：`)).length;
    if (handoffs.length >= MAX_HANDOFFS || pair >= MAX_PAIR_ROUNDS * 2) {
      const reason = handoffs.length >= MAX_HANDOFFS ? `交接已达 ${MAX_HANDOFFS} 次` : `${this.memberTitle(from)}与${this.memberTitle(target)}已来回 ${MAX_PAIR_ROUNDS} 轮`;
      this.report(t.id, { status: 'blocked', summary: `${reason}，仍未解决，需要你决定怎么继续。最后一次交接说明：${note}` });
      return { ok: false, reason };
    }
    const cur = this.ticket(workId);
    cur.events.push({ ts: this.now(), kind: 'handoff', text: `${from}→${target}：${note}`, actor: { id: from, name: this.memberTitle(from), kind: 'bot' } });
    cur.assignee = target;
    const prev = cur.runs.filter((r) => r.agent === target).at(-1);
    if (prev) cur.sessionId = prev.sessionId;
    else delete cur.sessionId;
    cur.pending.push({ id: randomUUID(), text: `${this.memberTitle(from)}把这项工作交给你：${note}`, actor: { id: from, name: this.memberTitle(from), kind: 'bot' }, ts: this.now() });
    if (cur.run !== 'running') cur.run = 'queued';
    this.save(cur);
    return { ok: true };
  }

  // —— 执行调度 ——

  private dispatch(): void {
    const limit = Math.max(1, this.config().concurrency);
    const queued = this.store
      .tickets({ open: true, limit: 1000 })
      .filter((t) => t.pending.length && !this.running.has(t.id))
      .sort((a, b) => a.updatedAt - b.updatedAt);
    for (const t of queued) {
      const byPerson = t.pending.some((i) => i.actor.kind === 'person');
      if (this.running.size >= limit + (byPerson ? 1 : 0)) continue;
      this.startTurn(t);
    }
  }

  private startTurn(t: Ticket): void {
    const inputs = t.pending;
    t.pending = [];
    t.run = 'running';
    delete t.deliveryError;
    this.save(t);
    const controller = new AbortController();
    this.running.set(t.id, controller);
    const text = inputs.map((i) => (i.actor.kind === 'person' ? `${i.actor.name ?? i.actor.id}：${i.text}` : i.text)).join('\n\n');
    const input = t.sessionId ? text : `${text}\n\n---\n工作 ${t.id}｜授权：${t.mandate.scope}`;
    const reportsBefore = t.reports.length;
    const assigneeBefore = t.assignee;
    const p = (async () => {
      try {
        const res = await this.executor.runTurn(
          { kind: 'work', id: t.id, title: t.title, agent: t.assignee, ...(t.sessionId ? { sessionId: t.sessionId } : {}), ...(t.runs[0] ? { workspaceOf: t.runs[0].sessionId } : {}) },
          input,
          controller.signal,
          (sid) => {
            const cur = this.ticket(t.id);
            if (!cur.runs.some((r) => r.sessionId === sid)) cur.runs.push({ agent: assigneeBefore, sessionId: sid, at: this.now() });
            if (cur.assignee === assigneeBefore && cur.sessionId !== sid) cur.sessionId = sid;
            this.save(cur);
          },
          (a) => {
            const cur = this.ticket(t.id);
            cur.artifacts = [...(cur.artifacts ?? []), { ...a, by: assigneeBefore, ts: this.now() }].slice(-100);
            this.save(cur);
          },
        );
        const cur = this.ticket(t.id);
        if (cur.assignee === assigneeBefore) cur.sessionId = res.sessionId;
        if (res.text.trim()) cur.outputs = [...(cur.outputs ?? []), { agent: assigneeBefore, text: res.text, ts: this.now() }].slice(-20);
        cur.run = 'idle';
        this.save(cur);
        // 结构性规则：一轮结束却没有汇报（也没有交接）= 交付完成，等你验收（不从自由文本里猜状态）
        if (cur.reports.length === reportsBefore && !cur.ended && !cur.pending.length && cur.assignee === assigneeBefore) {
          this.report(cur.id, { status: 'ready', summary: res.text.trim().slice(0, 600) || '本轮已完成' });
        }
        await this.afterTurn(this.ticket(t.id), res.text, reportsBefore);
      } catch (error) {
        const cur = this.ticket(t.id);
        cur.run = 'idle';
        this.save(cur);
        if (!controller.signal.aborted) {
          this.report(cur.id, { status: 'failed', summary: `执行出错：${error instanceof Error ? error.message : String(error)}` });
          await this.afterTurn(this.ticket(t.id), '', reportsBefore);
        }
      } finally {
        this.running.delete(t.id);
        const cur = this.store.ticket(t.id);
        if (cur && cur.pending.length && !cur.ended) {
          cur.run = 'queued';
          this.save(cur);
        }
        this.dispatch();
      }
    })();
    this.track(p);
  }

  /** 一轮结束：来自外部来源的工作，只在需要人或有结果时回到原对话 */
  private async afterTurn(t: Ticket, finalText: string, reportsBefore: number): Promise<void> {
    if (!t.channel) return;
    const notable = t.reports.slice(reportsBefore).filter((r) => r.status !== 'progress').at(-1);
    let text = '';
    if (notable) {
      text = notable.status === 'question' && notable.question ? `${notable.question.text}${notable.question.options?.length ? `\n选项：${notable.question.options.join(' / ')}` : ''}` : notable.summary;
      if (notable.status === 'ready' && finalText.trim() && !text.includes(finalText.trim().slice(0, 40))) text = `${notable.summary}\n\n${finalText.trim()}`;
    } else if (finalText.trim()) {
      text = finalText.trim();
    }
    if (text) await this.reply(t.channel, text, t.id);
  }

  private async reply(channel: ChannelAddress, text: string, workId?: string): Promise<void> {
    const source = this.sources.get(channel.source);
    if (!source?.send) throw new Error(`${this.sourceLabel(channel.source)}不支持回复`);
    try {
      await source.send(channel, text.slice(0, 8000));
      if (workId) {
        const cur = this.ticket(workId);
        cur.events.push({ ts: this.now(), kind: 'replied', text: text.slice(0, 400) });
        this.save(cur);
      }
    } catch (error) {
      const msg = `回复到${source.label}失败：${error instanceof Error ? error.message : String(error)}`;
      if (workId) {
        const cur = this.ticket(workId);
        cur.deliveryError = msg;
        this.save(cur);
      }
      throw new Error(msg);
    }
  }

  /** 启动恢复：中断的执行带恢复说明重新排队；主 Agent 未处理的输入继续处理 */
  recover(): number {
    let n = 0;
    for (const t of this.store.tickets({ open: true, limit: 2000 })) {
      if (t.run === 'running' || (t.run === 'queued' && !t.pending.length)) {
        t.pending.unshift({ id: randomUUID(), text: RESTART_NOTE, actor: SYSTEM, ts: this.now() });
        t.events.push({ ts: this.now(), kind: 'interrupted' });
        t.run = 'queued';
        this.store.saveTicket(t);
        n++;
      }
    }
    const m = this.main();
    if (m.run === 'running') {
      m.run = 'idle';
      m.pending.unshift({ id: randomUUID(), text: RESTART_NOTE, actor: SYSTEM, ts: this.now() });
      this.saveMain(m);
    }
    for (const t of this.store.triggers({ pending: true, limit: 200 })) this.track(this.prefilter(t));
    this.dispatch();
    this.runMain();
    return n;
  }

  async shutdown(): Promise<void> {
    this.mainController?.abort();
    for (const c of this.running.values()) c.abort();
    await this.idle();
  }

  // —— 查询 ——

  works(opts: { open?: boolean; limit?: number } = {}): WorkView[] {
    return this.store.tickets(opts).map(viewOf);
  }

  /** 需要你的：等你回答 / 待验收 / 受阻 / 失败的工作，以及等你确认的建议 */
  attention(): { works: WorkView[]; suggestions: Decision[] } {
    const works = this.store
      .tickets({ open: true, limit: 1000 })
      .map(viewOf)
      .filter((v) => PERSON_STAGES.has(v.stage))
      .sort((a, b) => order(a.stage) - order(b.stage) || b.updatedAt - a.updatedAt);
    const suggestions = this.store.decisions({ since: this.now() - 14 * 86_400_000, limit: 500 }).filter((d) => d.outcome === 'record' && !d.resolved);
    return { works, suggestions };
  }

  notices(opts: { since?: number; before?: number; limit?: number } = {}): Notice[] {
    return this.store.notices(opts);
  }

  activity(sinceMs = 86_400_000): { requests: number; started: number; ignored: number; ended: number; working: number } {
    const since = this.now() - sinceMs;
    const ds = this.store.decisions({ since, limit: 5000 });
    return {
      requests: this.store.notices({ since, limit: 5000 }).filter((n) => n.kind === 'request' || n.kind === 'rule').length,
      started: ds.filter((d) => d.outcome === 'accept' && d.ticketId).length,
      ignored: ds.filter((d) => d.outcome === 'ignore').length,
      ended: this.store.tickets({ limit: 2000 }).filter((t) => t.ended && t.ended.at >= since).length,
      working: this.running.size,
    };
  }

  decisions(limit = 100): Decision[] {
    return this.store.decisions({ limit });
  }

  decision(id: string): Decision | undefined {
    return this.store.decision(id);
  }

  trigger(id: string): ReturnType<WorkStore['trigger']> {
    return this.store.trigger(id);
  }

  triggers(opts: Parameters<WorkStore['triggers']>[0]): ReturnType<WorkStore['triggers']> {
    return this.store.triggers(opts);
  }

  countTriggers(source: string, since: number): number {
    return this.store.countTriggers(source, since);
  }
}

/** 兼容 v0.4 早期没有负责人的工作 */
function normalize(t: Ticket): Ticket {
  if (!t.assignee) t.assignee = 'engineer';
  if (!t.runs) t.runs = t.sessionId ? [{ agent: t.assignee, sessionId: t.sessionId, at: t.createdAt }] : [];
  return t;
}

function order(s: Stage): number {
  return ['answer', 'review', 'blocked', 'failed'].indexOf(s);
}
