/**
 * 主 Agent + 后台工作插件（v0.4）。
 * CLI：crab ask "…" · crab work [list|show|reply|accept|stop|retry] · crab sources · crab rule run <id>
 * HTTP：/api/main*、/api/work*、/api/suggestions/:id、/api/sources*、/api/rules*、/api/events（SSE）
 */
import type { RunManager } from '../agent/run-manager.ts';
import type { AgentRuntime } from '../agent/runtime.ts';
import type { AgentEvent, ToolContext } from '../agent/types.ts';
import { color, fmtTime, parseArgs, printJson } from '../core/cli-utils.ts';
import type { ConfigStore, SecretStore, WorkConfig, WorkRule } from '../core/config.ts';
import { homePath } from '../core/config.ts';
import type { Plugin } from '../core/kernel.ts';
import type { MemoryService } from '../memory/index.ts';
import { terminalRenderer } from '../plugins/agent.ts';
import { WorkEngine, type WorkEvent } from './engine.ts';
import { AgentExecutor, ModelAssessor } from './executor.ts';
import { deliverableOf, STAGE_LABEL, stageOf, type Actor, type ReportStatus } from './model.ts';
import { ChatSource, FeishuSource, LocalTraceSource, nextRun, OWNER, ScheduleSource } from './sources.ts';
import { WorkStore } from './store.ts';

export interface WorkService {
  readonly engine: WorkEngine;
  start(): Promise<void>;
  stop(): Promise<void>;
}

const REPORT_STATUSES: ReportStatus[] = ['progress', 'question', 'ready', 'blocked', 'failed', 'dropped'];

export const workPlugin: Plugin = {
  name: 'work',
  description: '主 Agent + 后台工作：来源 → 判断 → 并行执行 → 只在需要你时出现',
  needs: ['runtime', 'runs', 'config', 'secrets', 'memory'],
  setup(k) {
    const runtime = k.get<AgentRuntime>('runtime');
    const runs = k.get<RunManager>('runs');
    const config = k.get<ConfigStore>('config');
    const secrets = k.get<SecretStore>('secrets');
    const memory = k.get<MemoryService>('memory');
    const workCfg = (): WorkConfig => config.load().work;

    const store = new WorkStore(homePath('work.db'));
    /** 团队：agents/*.md（内置 + ~/.crab/agents + 项目 .crab/agents） */
    const roster = () =>
      runtime.defs('agents').map((d) => ({
        name: d.name,
        title: String(d.meta.title ?? d.name),
        avatar: String(d.meta.avatar ?? '🤖'),
        description: d.description,
        tools: runtime.profileFromDef(d).tools ?? null,
        model: typeof d.meta.model === 'string' ? d.meta.model : null,
        scope: d.scope,
      }));
    const engine = new WorkEngine({
      store,
      members: () => roster().map((m) => ({ name: m.name, title: m.title })),
      config: workCfg,
      executor: new AgentExecutor(runtime, runs),
      assessor: new ModelAssessor(runtime, () => workCfg().assessModel),
    });
    const chat = new ChatSource();
    const schedule = new ScheduleSource(workCfg);
    const local = new LocalTraceSource(memory, () => config.load().memory.collectIntervalMinutes);
    const feishu = new FeishuSource(workCfg, () => secrets.get('FEISHU_APP_SECRET'));
    for (const s of [chat, schedule, feishu, local]) engine.registerSource(s);

    let started = false;
    const ctx = { receive: (t: Parameters<WorkEngine['receive']>[0]) => void engine.receive(t) };
    const service: WorkService = {
      engine,
      async start() {
        if (started) return;
        started = true;
        engine.recover();
        schedule.start(ctx);
        local.start();
        await feishu.start(ctx);
      },
      async stop() {
        schedule.stop();
        local.stop();
        feishu.stop();
        await engine.shutdown();
        store.close();
      },
    };
    k.provide('work', service);

    // —— 工具：后台工作汇报 ——
    const workOf = (c: ToolContext) => {
      const t = engine.ticketBySession(c.sessionId);
      if (!t) throw new Error('report 只能在后台工作中使用');
      return t;
    };
    const requireMain = (c: ToolContext) => {
      if (!engine.isMainSession(c.sessionId)) throw new Error('只有主 Agent 可以使用这个工具');
    };
    k.tool({
      name: 'report',
      description: '后台工作向人汇报状态（唯一会打扰人的方式）：question 需要决定（一次一个具体问题，可给 options）、ready 交付完成待验收、blocked 无法继续、failed 失败、dropped 无需处理、progress 仅记录进展。',
      readOnly: true,
      parameters: {
        type: 'object',
        properties: {
          status: { type: 'string', enum: REPORT_STATUSES },
          summary: { type: 'string', description: '一两句话：交付了什么 / 卡在哪里 / 为什么' },
          question: { type: 'string', description: 'status=question 时的问题' },
          options: { type: 'array', items: { type: 'string' }, description: '可选的回答选项' },
          title: { type: 'string', description: '可选：给这项工作起一个准确的短标题' },
        },
        required: ['status', 'summary'],
      },
      describe: (i) => `${String(i.status)}：${String(i.summary ?? '').slice(0, 60)}`,
      async execute(input, c) {
        const t = workOf(c);
        const status = String(input.status) as ReportStatus;
        if (!REPORT_STATUSES.includes(status)) return { text: `status 只能是 ${REPORT_STATUSES.join(' / ')}`, isError: true };
        engine.report(t.id, {
          status,
          summary: String(input.summary ?? ''),
          ...(status === 'question' && input.question ? { question: { text: String(input.question), ...(Array.isArray(input.options) ? { options: input.options.map(String) } : {}) } } : {}),
          ...(input.title ? { title: String(input.title) } : {}),
        });
        return { text: status === 'question' ? '已提问，等待回答。本轮可以结束。' : '已汇报。' };
      },
    });

    k.tool({
      name: 'handoff',
      description: '把这项工作交给团队里的另一名成员（例如请 reviewer 核查、请 engineer 实现）。note 写清已完成什么、要对方做什么、交付物在哪里。交接后本轮结束。',
      parameters: { type: 'object', properties: { to: { type: 'string', description: '成员 name' }, note: { type: 'string' } }, required: ['to', 'note'] },
      readOnly: true,
      describe: (i) => `→ ${String(i.to ?? '')}`,
      async execute(input, c) {
        const t = workOf(c);
        const r = engine.handoff(t.id, t.assignee, String(input.to), String(input.note));
        return r.ok ? { text: `已交给 ${engine.memberTitle(String(input.to))}。本轮可以结束。` } : { text: `没有交接：${r.reason}`, isError: !r.reason?.includes('已经是') };
      },
    });
    // 审查专用：只读沙箱里运行验证命令（不能写工作区、无网络、不可越权）
    k.tool({
      name: 'verify_exec',
      description: '在只读沙箱中运行验证命令（运行脚本、测试、检查输出）。不能修改工作区、无网络。',
      readOnly: true,
      parameters: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] },
      describe: (i) => String(i.command ?? ''),
      async execute(input, c) {
        const res = await runtime.workspace(c.sessionId).exec(String(input.command ?? ''), { mode: 'read-only', network: false, timeoutMs: 120_000, signal: c.signal, onOutput: (x) => c.progress(x) });
        return { text: [res.stdout, res.stderr && `[stderr]\n${res.stderr}`, `[exit ${res.exitCode}${res.timedOut ? '，超时' : ''}]`].filter(Boolean).join('\n'), isError: res.exitCode !== 0 };
      },
    });

    // —— 工具：主 Agent ——
    const MAIN_ACTOR: Actor = { id: 'main', name: 'Crab', kind: 'system' };
    k.tool({
      name: 'work_start',
      description: '派出一项后台工作（独立会话与目录，可并行）。brief 写清目标、约束、交付物与完成标准。来自飞书或规则的事要带上 trigger。',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string', description: '短标题' },
          brief: { type: 'string' },
          assignee: { type: 'string', description: '负责人：团队成员的 name（见系统提示里的团队名单），按工作性质选最合适的人' },
          trigger: { type: 'string', description: '对应的 trigger id（来自 <events>）' },
        },
        required: ['title', 'brief', 'assignee'],
      },
      readOnly: true,
      describe: (i) => `${String(i.title ?? '')} → ${String(i.assignee ?? '')}`,
      async execute(input, c) {
        requireMain(c);
        const r = engine.startWork({ title: String(input.title), brief: String(input.brief), ...(input.assignee ? { assignee: String(input.assignee) } : {}), ...(input.trigger ? { triggerId: String(input.trigger) } : {}) });
        if (r.recorded) return { text: '主动工作处于“只记录”模式：已记录为建议，等用户确认后开始。' };
        return { text: `已开始工作 ${r.work?.id}：${r.work?.title}（负责人：${engine.memberTitle(r.work?.assignee ?? '')}）` };
      },
    });
    k.tool({
      name: 'work_message',
      description: '把新信息、补充要求或用户的回答转给某项后台工作。',
      parameters: { type: 'object', properties: { id: { type: 'string' }, text: { type: 'string' } }, required: ['id', 'text'] },
      readOnly: true,
      describe: (i) => `${String(i.id)}：${String(i.text ?? '').slice(0, 40)}`,
      async execute(input, c) {
        requireMain(c);
        engine.message(String(input.id), String(input.text), MAIN_ACTOR);
        return { text: '已转达。' };
      },
    });
    k.tool({
      name: 'work_stop',
      description: '叫停一项后台工作（用户要求停止时使用）。',
      parameters: { type: 'object', properties: { id: { type: 'string' }, reason: { type: 'string' } }, required: ['id'] },
      readOnly: true,
      describe: (i) => String(i.id),
      async execute(input, c) {
        requireMain(c);
        engine.stop(String(input.id), OWNER, input.reason ? String(input.reason) : undefined);
        return { text: '已叫停。' };
      },
    });
    k.tool({
      name: 'work_list',
      description: '列出后台工作及其状态（默认只列进行中的）。',
      parameters: { type: 'object', properties: { all: { type: 'boolean' } } },
      readOnly: true,
      async execute(input, c) {
        requireMain(c);
        const list = engine.works({ ...(input.all ? {} : { open: true }), limit: 30 });
        if (!list.length) return { text: '没有进行中的后台工作。' };
        return { text: list.map((w) => `${w.id}｜${STAGE_LABEL[w.stage]}｜${w.title}${w.report ? `｜最近汇报：${w.report.summary.slice(0, 80)}` : ''}`).join('\n') };
      },
    });
    k.tool({
      name: 'work_read',
      description: '查看一项后台工作的详情：授权、汇报、最近的输出。',
      parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
      readOnly: true,
      async execute(input, c) {
        requireMain(c);
        const t = engine.ticket(String(input.id));
        const last = t.sessionId ? [...runtime.sessions.history(t.sessionId).messages].reverse().find((m) => m.role === 'assistant' && m.content)?.content : undefined;
        return {
          text: [
            `${t.id}｜${STAGE_LABEL[stageOf(t)]}｜${t.title}`,
            `授权：${t.mandate.scope}（${t.mandate.actor.name ?? t.mandate.actor.id}）`,
            ...t.reports.slice(-5).map((r) => `[${fmtTime(r.ts)}] ${r.status}：${r.question?.text ?? r.summary}`),
            last ? `最近输出：\n${last.slice(0, 3000)}` : '',
          ]
            .filter(Boolean)
            .join('\n'),
        };
      },
    });
    k.tool({
      name: 'reply',
      description: '直接回复外部来源（如飞书）里的请求，用于不需要派工作的简单问答。',
      parameters: { type: 'object', properties: { trigger: { type: 'string' }, text: { type: 'string' } }, required: ['trigger', 'text'] },
      readOnly: true,
      describe: (i) => String(i.text ?? '').slice(0, 50),
      async execute(input, c) {
        requireMain(c);
        await engine.replyTo(String(input.trigger), String(input.text));
        return { text: '已回复。' };
      },
    });
    k.tool({
      name: 'ignore',
      description: '不处理某个外部事件，并记录理由（无关、重复、无需行动）。',
      parameters: { type: 'object', properties: { trigger: { type: 'string' }, reason: { type: 'string' } }, required: ['trigger', 'reason'] },
      readOnly: true,
      describe: (i) => String(i.reason ?? ''),
      async execute(input, c) {
        requireMain(c);
        engine.ignore(String(input.trigger), String(input.reason));
        return { text: '已记录。' };
      },
    });

    // —— HTTP ——
    const body = async <T>(c: { body(): Promise<unknown> }) => ((await c.body()) ?? {}) as T;
    const mainView = () => {
      const m = engine.main();
      return { sessionId: m.sessionId ?? null, running: m.run === 'running', pending: m.pending.length };
    };
    const sourceViews = () => {
      const since = Date.now() - 86_400_000;
      const cfg = workCfg();
      return [...engine.sources.values()].map((s) => ({
        id: s.id,
        label: s.label,
        evaluates: s.evaluates,
        status: s.status(),
        last24h: s.id === 'local' ? null : engine.countTriggers(s.id, since),
        ...(s.id === 'schedule' ? { rules: cfg.rules.map((r) => ({ ...r, next: r.enabled && r.cron ? (nextRun(r.cron) ?? null) : null })) } : {}),
        ...(s.id === 'feishu' ? { feishu: { ...cfg.feishu, secretSet: Boolean(secrets.get('FEISHU_APP_SECRET')), ...feishu.identity() } } : {}),
        ...(s.id === 'local' ? { local: { lastCollect: local.lastCollect ?? null, stats: memory.store.stats(), sources: config.load().memory.sources } } : {}),
      }));
    };

    k.route({ method: 'GET', path: '/api/main', handler: (c) => c.json(200, { ...mainView(), attention: engine.attention(), activity: engine.activity() }) });
    k.route({
      method: 'POST',
      path: '/api/main/messages',
      async handler(c) {
        const b = await body<{ text?: string }>(c);
        if (!b.text?.trim()) return c.json(400, { error: 'text 必填' });
        engine.receive(chat.trigger(b.text.trim(), 'chat:main'));
        c.json(200, mainView());
      },
    });
    k.route({ method: 'POST', path: '/api/main/stop', handler: (c) => c.json(200, { stopped: engine.stopMain() }) });
    k.route({
      method: 'GET',
      path: '/api/main/notices',
      handler(c) {
        const before = Number(c.query.get('before') ?? '') || undefined;
        c.json(200, engine.notices({ limit: Number(c.query.get('limit') ?? 300), ...(before ? { before } : {}) }));
      },
    });
    k.route({
      method: 'GET',
      path: '/api/work',
      handler(c) {
        const f = c.query.get('filter') ?? 'open';
        c.json(200, engine.works({ ...(f === 'open' ? { open: true } : f === 'ended' ? { open: false } : {}), limit: 300 }));
      },
    });
    // 你直接把一件事派给某位成员（不经过主 Agent），等同于直接请求
    k.route({
      method: 'POST',
      path: '/api/work',
      async handler(c) {
        const b = await body<{ brief?: string; title?: string; assignee?: string }>(c);
        if (!b.brief?.trim()) return c.json(400, { error: 'brief 必填' });
        const brief = b.brief.trim();
        const title = (b.title?.trim() || brief.split('\n')[0] || '新工作').slice(0, 40);
        const r = engine.startWork({ title, brief, ...(b.assignee ? { assignee: b.assignee } : {}) });
        c.json(200, r.work ?? null);
      },
    });
    k.route({
      method: 'GET',
      path: '/api/work/:id',
      handler(c) {
        const t = engine.ticket(c.params.id ?? '');
        const origin = t.origin.triggerId ? engine.trigger(t.origin.triggerId) : undefined;
        c.json(200, { ...t, stage: stageOf(t), deliverable: deliverableOf(t), origin: { ...t.origin, trigger: origin ?? null, decision: engine.decision(t.origin.decisionId) ?? null }, live: Boolean(t.sessionId && runs.get(t.sessionId) && !runs.get(t.sessionId)?.done) });
      },
    });
    k.route({
      method: 'POST',
      path: '/api/work/:id/messages',
      async handler(c) {
        const b = await body<{ text?: string; kind?: 'message' | 'returned' }>(c);
        if (!b.text?.trim()) return c.json(400, { error: 'text 必填' });
        const t = engine.message(c.params.id ?? '', b.text.trim(), OWNER, b.kind === 'returned' ? 'returned' : 'message');
        c.json(200, { id: t.id, sessionId: engine.ticket(t.id).sessionId ?? null });
      },
    });
    k.route({ method: 'POST', path: '/api/work/:id/accept', handler: async (c) => c.json(200, { stage: stageOf(engine.accept(c.params.id ?? '', OWNER, (await body<{ comment?: string }>(c)).comment)) }) });
    k.route({ method: 'POST', path: '/api/work/:id/stop', handler: async (c) => c.json(200, { stage: stageOf(engine.stop(c.params.id ?? '', OWNER, (await body<{ reason?: string }>(c)).reason)) }) });
    k.route({ method: 'POST', path: '/api/work/:id/retry', handler: (c) => c.json(200, { stage: stageOf(engine.retry(c.params.id ?? '', OWNER)) }) });
    k.route({
      method: 'POST',
      path: '/api/suggestions/:id',
      async handler(c) {
        const b = await body<{ action?: 'start' | 'dismiss' }>(c);
        c.json(200, { work: engine.resolveSuggestion(c.params.id ?? '', b.action === 'dismiss' ? 'dismiss' : 'start', OWNER) ?? null });
      },
    });
    k.route({
      method: 'GET',
      path: '/api/agents',
      handler(c) {
        const all = engine.works({ limit: 1000 });
        c.json(
          200,
          roster().map((m) => {
            const mine = all.filter((w) => w.assignee === m.name);
            const ended = mine.filter((w) => w.ended);
            return {
              ...m,
              working: mine.filter((w) => w.stage === 'working').length,
              queued: mine.filter((w) => w.stage === 'queued').length,
              needsYou: mine.filter((w) => ['answer', 'review', 'blocked', 'failed'].includes(w.stage)).length,
              done: ended.filter((w) => w.ended?.outcome === 'done').length,
              total: mine.length,
              recent: mine.slice(0, 5),
            };
          }),
        );
      },
    });
    k.route({ method: 'GET', path: '/api/sources', handler: (c) => c.json(200, sourceViews()) });
    k.route({
      method: 'GET',
      path: '/api/sources/:id/triggers',
      handler(c) {
        const id = c.params.id ?? '';
        if (id === 'local') {
          const qs = c.query.get('q');
          return c.json(200, memory.store.search({ ...(qs ? { query: qs } : {}), limit: 100 }));
        }
        c.json(200, engine.triggers({ source: id, limit: Number(c.query.get('limit') ?? 100) }));
      },
    });
    k.route({ method: 'POST', path: '/api/sources/local/collect', handler: async (c) => c.json(200, await local.collect()) });
    k.route({
      method: 'POST',
      path: '/api/sources/feishu',
      async handler(c) {
        const b = await body<{ enabled?: boolean; appId?: string; appSecret?: string; allowed?: string[]; openChats?: string[] }>(c);
        if (b.appSecret) secrets.set('FEISHU_APP_SECRET', b.appSecret);
        const cur = workCfg().feishu;
        config.update({
          work: {
            feishu: {
              enabled: b.enabled ?? cur.enabled,
              appId: (b.appId ?? cur.appId).trim(),
              allowed: (b.allowed ?? cur.allowed).map((s) => s.trim()).filter(Boolean),
              openChats: (b.openChats ?? cur.openChats).map((s) => s.trim()).filter(Boolean),
            },
          },
        });
        feishu.stop();
        if (started) await feishu.start(ctx);
        c.json(200, sourceViews().find((s) => s.id === 'feishu'));
      },
    });
    k.route({
      method: 'GET',
      path: '/api/work-settings',
      handler: (c) => {
        const cfg = workCfg();
        c.json(200, { proactive: cfg.proactive, concurrency: cfg.concurrency, assessModel: cfg.assessModel ?? null, rules: cfg.rules });
      },
    });
    k.route({
      method: 'POST',
      path: '/api/work-settings',
      async handler(c) {
        const b = await body<{ proactive?: 'record' | 'act'; concurrency?: number; assessModel?: string | null; rules?: WorkRule[] }>(c);
        const patch: Record<string, unknown> = {};
        if (b.proactive === 'record' || b.proactive === 'act') patch.proactive = b.proactive;
        if (typeof b.concurrency === 'number') patch.concurrency = Math.min(10, Math.max(1, Math.round(b.concurrency)));
        if (b.assessModel !== undefined) patch.assessModel = b.assessModel ?? undefined;
        if (Array.isArray(b.rules)) {
          const { cronMatches } = await import('./sources.ts');
          patch.rules = b.rules.map((r) => {
            if (!r.id || !r.name || !r.instruction) throw new Error('规则需要 id、名称和说明');
            if (r.cron) cronMatches(r.cron, new Date());
            return { id: r.id, name: r.name, instruction: r.instruction, ...(r.cron ? { cron: r.cron } : {}), enabled: Boolean(r.enabled) };
          });
        }
        config.update({ work: patch });
        c.json(200, workCfg());
      },
    });
    k.route({
      method: 'POST',
      path: '/api/rules/:id/run',
      handler(c) {
        engine.receive(schedule.trigger(c.params.id ?? '', new Date()));
        c.json(200, { ok: true });
      },
    });
    k.route({
      method: 'GET',
      path: '/api/events',
      async handler(c) {
        const s = c.sse();
        const off = engine.on((e: WorkEvent) => s.send('event', e));
        const ping = setInterval(() => s.send('ping', Date.now()), 25_000);
        await new Promise<void>((resolve) => s.signal.addEventListener('abort', () => resolve(), { once: true }));
        clearInterval(ping);
        off();
      },
    });

    // —— CLI ——
    const follow = async (sessionIdOf: () => string | undefined, until: () => boolean) => {
      const render = terminalRenderer();
      const seen = new Set<string>();
      for (;;) {
        const sid = sessionIdOf();
        const run = sid ? runs.get(sid) : undefined;
        if (run && !seen.has(String(run.startedAt))) {
          seen.add(String(run.startedAt));
          await new Promise<void>((resolve) => {
            run.subscribe((e: AgentEvent | null) => (e ? render(e) : resolve()), true);
          });
        }
        if (until()) break;
        await new Promise((r) => setTimeout(r, 300));
      }
      process.stdout.write('\n');
    };

    k.command({
      name: 'ask',
      summary: '和 Crab 说话（主对话）；它会直接回答或派出后台工作',
      usage: 'crab ask "帮我整理这周的工作，周五前给我周报草稿"',
      async run(args) {
        const text = args.join(' ').trim();
        if (!text) throw new Error(this.usage);
        engine.recover();
        engine.receive(chat.trigger(text, 'chat:main'));
        await follow(
          () => engine.main().sessionId,
          () => engine.main().run === 'idle' && !engine.main().pending.length,
        );
        const working = engine.works({ open: true }).filter((w) => w.stage === 'working' || w.stage === 'queued');
        if (working.length) {
          console.log(color.dim(`后台工作进行中：${working.map((w) => `${w.id} ${w.title}`).join('；')}`));
          console.log(color.dim('等待完成…（Ctrl+C 退出，工作会在下次启动时恢复）'));
          await engine.idle();
          for (const w of engine.works({ limit: 10 }).filter((x) => working.some((y) => y.id === x.id))) console.log(`${color.bold(w.id)} ${STAGE_LABEL[w.stage]} ${w.title}${w.report ? `\n  ${w.report.question?.text ?? w.report.summary}` : ''}`);
        }
      },
    });
    k.command({
      name: 'work',
      summary: '后台工作列表（需要你的排在前面）',
      async run(args) {
        const p = parseArgs(args);
        const list = engine.works(p.flags.all ? { limit: 50 } : { open: true, limit: 50 });
        if (p.flags.json) return printJson(list);
        if (!list.length) return console.log(color.dim('没有进行中的后台工作'));
        for (const w of list) console.log(`${w.id}  ${STAGE_LABEL[w.stage].padEnd(6)} ${fmtTime(w.updatedAt)}  ${w.title}`);
      },
    });
    k.command({
      name: 'work show',
      summary: '查看一项后台工作',
      async run(args) {
        const t = engine.ticket(args[0] ?? '');
        console.log(color.bold(`${t.title}  [${STAGE_LABEL[stageOf(t)]}]`));
        console.log(color.dim(`授权：${t.mandate.scope}（${t.mandate.actor.name ?? t.mandate.actor.id}）`));
        for (const e of t.events) console.log(`${fmtTime(e.ts)}  ${e.kind}${e.text ? `：${e.text.slice(0, 200)}` : ''}`);
      },
    });
    const act = (name: string, summary: string, fn: (id: string, rest: string) => unknown) =>
      k.command({
        name: `work ${name}`,
        summary,
        async run(args) {
          const [id = '', ...rest] = args;
          fn(id, rest.join(' '));
          await engine.idle();
          const t = engine.ticket(id);
          console.log(`${t.id} ${STAGE_LABEL[stageOf(t)]}${t.reports.at(-1) ? `：${t.reports.at(-1)?.summary}` : ''}`);
        },
      });
    act('reply', '回答 / 补充（crab work reply <id> 内容）', (id, text) => engine.message(id, text, OWNER));
    act('accept', '验收通过', (id, text) => engine.accept(id, OWNER, text || undefined));
    act('return', '验收不通过，附修改意见', (id, text) => engine.message(id, text, OWNER, 'returned'));
    act('stop', '叫停', (id, text) => engine.stop(id, OWNER, text || undefined));
    act('retry', '重试受阻 / 失败的工作', (id) => engine.retry(id, OWNER));
    k.command({
      name: 'sources',
      summary: '来源状态',
      async run() {
        for (const s of sourceViews()) console.log(`${s.status.state === 'ok' ? color.green('●') : s.status.state === 'off' ? color.dim('○') : color.yellow('●')} ${s.label.padEnd(8)} ${s.status.detail ?? ''}${s.last24h ? color.dim(`  24h ${s.last24h} 条`) : ''}`);
      },
    });
    k.command({
      name: 'rule run',
      summary: '立即触发一条规则（测试用）',
      async run(args) {
        engine.recover();
        engine.receive(schedule.trigger(args[0] ?? '', new Date()));
        await follow(
          () => engine.main().sessionId,
          () => engine.main().run === 'idle' && !engine.main().pending.length,
        );
        await engine.idle();
      },
    });
    return () => service.stop();
  },
};
