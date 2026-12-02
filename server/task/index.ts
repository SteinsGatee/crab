/**
 * 任务插件：工作台的后端。
 * 服务：facts（长期记忆）、skillRegistry（技能版本）、tasks（流水线）
 * 工具：plan_step / plan_revise（执行者汇报与修订计划）、remember / recall（所有 Agent 可用的长期记忆）
 * CLI：crab task run|list|show|retry|replay · crab facts … · crab skill versions|promote|rollback|diff · crab rsi
 * HTTP：/api/tasks*、/api/task-events（SSE）、/api/facts*、/api/skill-registry*、/api/rsi/metrics
 */
import { existsSync, readFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import type { AgentRuntime } from '../agent/runtime.ts';
import { color, fmtTime, parseArgs, printJson } from '../core/cli-utils.ts';
import { homePath } from '../core/config.ts';
import type { Plugin } from '../core/kernel.ts';
import { FactStore, normalizeScope, type FactKind } from '../memory/facts.ts';
import type { MemoryService } from '../memory/index.ts';
import { SkillRegistry } from '../skills/registry.ts';
import { mimeOf } from './checks.ts';
import type { Task, TaskEvent } from './model.ts';
import { TaskRunner, type RunnerEvent } from './pipeline.ts';
import { TaskStore } from './store.ts';

const str = (v: unknown, d = ''): string => (typeof v === 'string' ? v : d);

export function summarize(t: Task) {
  return {
    id: t.id,
    title: t.title,
    status: t.status,
    phase: t.phase,
    complexity: t.complexity,
    kind: t.kind,
    skill: t.skill ?? null,
    skillVersion: t.skillVersion ?? null,
    project: t.project ?? null,
    steps: t.outline ? { done: t.outline.steps.filter((s) => s.status === 'done').length, total: t.outline.steps.length } : null,
    artifacts: t.artifacts.length,
    memories: t.memories.length,
    error: t.error ?? null,
    metrics: t.metrics,
    createdAt: t.createdAt,
    updatedAt: t.updatedAt,
  };
}

/** 改进指标：按任务顺序计算，便于看“随着任务积累是否变好” */
export function metrics(tasks: readonly Task[], facts: FactStore, registry: SkillRegistry) {
  const real = tasks.filter((t) => t.kind !== 'memory' && (t.status === 'done' || t.status === 'failed'));
  const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
  const block = (ts: readonly Task[]) => ({
    tasks: ts.length,
    successRate: ts.length ? ts.filter((t) => t.status === 'done').length / ts.length : 0,
    firstPassRate: ts.length ? ts.filter((t) => t.metrics.firstPass).length / ts.length : 0,
    avgRepairs: avg(ts.map((t) => t.metrics.repairRounds)),
    avgToolErrors: avg(ts.map((t) => t.metrics.toolErrors)),
    avgInterventions: avg(ts.map((t) => t.metrics.interventions)),
    repeatCorrections: ts.reduce((a, t) => a + t.metrics.repeatCorrections, 0),
    avgDurationMs: avg(ts.map((t) => t.metrics.durationMs)),
    avgMemoriesUsed: avg(ts.map((t) => t.metrics.memoriesUsed)),
  });
  const half = Math.floor(real.length / 2);
  const bySkill = new Map<string, Task[]>();
  for (const t of real) bySkill.set(t.skill ?? '（通用）', [...(bySkill.get(t.skill ?? '（通用）') ?? []), t]);
  return {
    overall: block(real),
    earlier: block(real.slice(0, half)),
    later: block(real.slice(half)),
    series: real.map((t, i) => ({
      i: i + 1,
      id: t.id,
      title: t.title,
      skill: t.skill ?? null,
      version: t.skillVersion ?? null,
      ok: t.status === 'done',
      firstPass: t.metrics.firstPass,
      repairs: t.metrics.repairRounds,
      toolErrors: t.metrics.toolErrors,
      interventions: t.metrics.interventions,
      durationMs: t.metrics.durationMs,
      memories: t.metrics.memoriesUsed,
      createdAt: t.createdAt,
    })),
    bySkill: [...bySkill].map(([skill, ts]) => ({ skill, ...block(ts) })),
    memory: facts.stats(),
    learned: tasks.filter((t) => t.learned && (t.learned.facts.length || t.learned.skill)).map((t) => ({ taskId: t.id, title: t.title, at: t.updatedAt, ...t.learned })).reverse().slice(0, 50),
    skills: registry.all().map(({ manifest, state }) => ({ name: manifest.name, title: manifest.title, active: state.active, stable: state.stable, trial: state.trial ?? null, versions: state.versions.length })),
  };
}

export const taskPlugin: Plugin = {
  name: 'task',
  description: '工作台：任务闭环（规划 → 执行 → 检查 → 复盘 → 沉淀）、长期记忆、技能版本',
  needs: ['runtime', 'memory'],
  setup(k) {
    const runtime = k.get<AgentRuntime>('runtime');
    const memory = k.get<MemoryService>('memory');
    const facts = new FactStore(memory.store.db);
    facts.judge = () => {
      try {
        return runtime.models.resolve(undefined, 'small');
      } catch {
        return undefined;
      }
    };
    const registry = new SkillRegistry({ versionsRoot: homePath('skill-versions'), liveRoot: homePath('skills'), projectDir: process.cwd(), userHome: homePath() });
    try {
      registry.sync(true);
    } catch (error) {
      console.warn(`[crab] 技能同步失败：${error instanceof Error ? error.message : String(error)}`);
    }
    const store = new TaskStore(homePath('task.db'));
    const runner = new TaskRunner({ store, facts, skills: registry, runtime, tracesDir: homePath('tasks') });
    k.provide('facts', facts);
    k.provide('skillRegistry', registry);
    k.provide('tasks', runner);

    // —— 工具 ——
    k.tool({
      name: 'plan_step',
      description: '汇报计划中某一步的状态：开始前 running，完成后 done（note 写完成依据），失败 failed（note 写原因），不需要的 skipped。',
      readOnly: true,
      parameters: { type: 'object', properties: { id: { type: 'string' }, status: { type: 'string', enum: ['running', 'done', 'failed', 'skipped'] }, note: { type: 'string' } }, required: ['id', 'status'] },
      describe: (i) => `${str(i.id)} → ${str(i.status)}`,
      async execute(input, ctx) {
        try {
          return { text: runner.stepUpdate(ctx.sessionId, str(input.id), str(input.status), str(input.note) || undefined) };
        } catch (error) {
          return { text: error instanceof Error ? error.message : String(error), isError: true };
        }
      },
    });
    k.tool({
      name: 'plan_revise',
      description: '发现计划与事实矛盾、信息不足或某一步走不通时修订计划：写清原因，给出修订后的剩余步骤（已完成的步骤自动保留）。',
      readOnly: true,
      parameters: {
        type: 'object',
        properties: {
          reason: { type: 'string', description: '为什么要改计划（发现了什么）' },
          steps: { type: 'array', items: { type: 'object', properties: { id: { type: 'string' }, title: { type: 'string' }, detail: { type: 'string' }, check: { type: 'string' } }, required: ['title'] } },
        },
        required: ['reason', 'steps'],
      },
      describe: (i) => str(i.reason).slice(0, 80),
      async execute(input, ctx) {
        try {
          return { text: runner.revise(ctx.sessionId, str(input.reason), Array.isArray(input.steps) ? input.steps : []) };
        } catch (error) {
          return { text: error instanceof Error ? error.message : String(error), isError: true };
        }
      },
    });
    k.tool({
      name: 'remember',
      description: '把用户明确说出的长期约定 / 偏好 / 事实写入长期记忆（会自动判定与已有记忆是重复、更新还是冲突）。不要记一次性的任务参数。',
      readOnly: true,
      parameters: {
        type: 'object',
        properties: {
          subject: { type: 'string', description: '10 字内主题，如“报告金额单位”' },
          content: { type: 'string', description: '完整的规则' },
          kind: { type: 'string', enum: ['preference', 'convention', 'fact'] },
          scope: { type: 'string', description: 'global 或 project:项目名' },
          quote: { type: 'string', description: '用户原话' },
        },
        required: ['subject', 'content'],
      },
      describe: (i) => str(i.subject),
      async execute(input, ctx) {
        const t = runner.taskBySession(ctx.sessionId);
        const out = await facts.write({
          kind: (['preference', 'convention', 'fact'].includes(str(input.kind)) ? str(input.kind) : 'convention') as FactKind,
          scope: normalizeScope(str(input.scope) || (t?.project ? `project:${t.project}` : 'global')),
          subject: str(input.subject),
          content: str(input.content),
          source: 'user',
          evidence: { sessionId: ctx.sessionId, ...(t ? { taskId: t.id } : {}), quote: str(input.quote).slice(0, 300) },
        });
        return { text: `${{ created: '已记住', reinforced: '已有相同记忆，已强化', superseded: `已更新（取代 #${out.previous?.id}）`, pending: '记为待确认' }[out.action]} [M#${out.fact.id}]：${out.fact.content}` };
      },
    });
    k.tool({
      name: 'recall',
      description: '检索长期记忆（用户约定、偏好、项目事实、过去任务验证过的经验），返回 [M#编号] 与召回理由。',
      readOnly: true,
      parameters: { type: 'object', properties: { query: { type: 'string' }, project: { type: 'string' } }, required: ['query'] },
      describe: (i) => str(i.query),
      async execute(input) {
        const hits = await facts.recall(str(input.query), { ...(str(input.project) ? { project: str(input.project) } : {}) });
        return { text: hits.length ? hits.map((h) => `[M#${h.fact.id}] (${h.fact.scope}/${h.fact.kind}) ${h.fact.subject}：${h.fact.content}  ——${h.why}`).join('\n') : '没有相关的长期记忆' };
      },
    });

    // 主 Agent（对话页）也能用到长期记忆：注入用户级偏好（全局范围、置信度高的少量条目）
    const removeCtx = runtime.addContextProvider((profile) => {
      if (profile.name !== 'crab') return '';
      const list = facts.list({ status: 'active', limit: 200 }).filter((f) => f.scope === 'global' && f.kind === 'preference' && f.confidence >= 0.8).slice(0, 8);
      return list.length ? `<user-preferences>\n${list.map((f) => `[M#${f.id}] ${f.subject}：${f.content}`).join('\n')}\n项目约定和经验用 recall 工具按需检索。\n</user-preferences>` : '';
    });

    // —— HTTP ——
    const taskFileRoute = (download: boolean) => (ctx: Parameters<Parameters<typeof k.route>[0]['handler']>[0]) => {
      const t = runner.get(ctx.params.id ?? '');
      if (!t?.sessionId) return ctx.json(404, { error: '任务不存在' });
      const rel = (ctx.query.get('path') ?? '').replace(/^\/?(workspace\/)?/, '');
      try {
        const buf = runtime.workspace(t.sessionId).read(`/workspace/${rel}`);
        const name = basename(rel);
        const mime = mimeOf(name);
        // 预览 HTML / SVG 时加 CSP：禁止脚本访问本服务（同源）与外部网络
        ctx.raw.res.writeHead(200, {
          'content-type': `${mime}${/^text\/|json|svg|xml/.test(mime) ? '; charset=utf-8' : ''}`,
          'content-security-policy': "default-src 'none'; img-src data: blob:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; font-src data:; sandbox allow-scripts",
          ...(download ? { 'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(name)}` } : {}),
        });
        ctx.raw.res.end(buf);
      } catch (error) {
        ctx.json(400, { error: error instanceof Error ? error.message : String(error) });
      }
    };
    k.route({ method: 'GET', path: '/api/tasks', handler: (ctx) => ctx.json(200, runner ? store.list(Number(ctx.query.get('limit') ?? 100)).map(summarize) : []) });
    k.route({
      method: 'POST',
      path: '/api/tasks',
      async handler(ctx) {
        const b = ((await ctx.body()) ?? {}) as { input?: string; files?: { name: string; base64: string }[]; project?: string };
        try {
          const t = runner.create({ input: str(b.input), ...(Array.isArray(b.files) ? { files: b.files.filter((f) => f && typeof f.name === 'string' && typeof f.base64 === 'string') } : {}), ...(b.project ? { project: b.project } : {}) });
          ctx.json(200, t);
        } catch (error) {
          ctx.json(400, { error: error instanceof Error ? error.message : String(error) });
        }
      },
    });
    k.route({
      method: 'GET',
      path: '/api/task-events',
      handler(ctx) {
        const s = ctx.sse();
        const only = ctx.query.get('task');
        const off = runner.on((e: RunnerEvent) => {
          if (only) {
            const id = e.kind === 'task' ? e.task.id : e.kind === 'event' ? e.event.taskId : e.taskId;
            if (id !== only) return;
          }
          if (e.kind === 'task') s.send('task', only ? e.task : summarize(e.task));
          else if (e.kind === 'event') s.send('event', e.event);
          else if (only) s.send(e.kind, e);
        });
        const ping = setInterval(() => s.send('ping', { ts: Date.now() }), 20_000);
        s.signal.addEventListener('abort', () => {
          clearInterval(ping);
          off();
        });
      },
    });
    k.route({
      method: 'GET',
      path: '/api/tasks/:id',
      handler(ctx) {
        const t = runner.get(ctx.params.id ?? '');
        if (!t) return ctx.json(404, { error: '任务不存在' });
        ctx.json(200, { task: t, events: store.events(t.id), live: runner.isLive(t.id) });
      },
    });
    k.route({ method: 'GET', path: '/api/tasks/:id/file', handler: taskFileRoute(false) });
    k.route({ method: 'GET', path: '/api/tasks/:id/download', handler: taskFileRoute(true) });
    k.route({
      method: 'GET',
      path: '/api/tasks/:id/files',
      handler(ctx) {
        const t = runner.get(ctx.params.id ?? '');
        if (!t?.sessionId) return ctx.json(404, { error: '任务不存在' });
        try {
          ctx.json(200, runtime.workspace(t.sessionId).list(ctx.query.get('path') ?? '/workspace'));
        } catch (error) {
          ctx.json(400, { error: error instanceof Error ? error.message : String(error) });
        }
      },
    });
    const act = (path: string, fn: (id: string, body: Record<string, unknown>) => unknown) =>
      k.route({
        method: 'POST',
        path,
        async handler(ctx) {
          try {
            ctx.json(200, (await fn(ctx.params.id ?? '', ((await ctx.body()) ?? {}) as Record<string, unknown>)) ?? { ok: true });
          } catch (error) {
            ctx.json(400, { error: error instanceof Error ? error.message : String(error) });
          }
        },
      });
    act('/api/tasks/:id/message', (id, b) => runner.message(id, str(b.text)).then((t) => ({ ok: true, id: t.id })));
    act('/api/tasks/:id/retry', (id) => ({ ok: true, id: runner.retry(id).id }));
    act('/api/tasks/:id/stop', (id) => ({ ok: runner.stop(id) }));
    act('/api/tasks/:id/replay', (id) => runner.replay(id));
    k.route({ method: 'DELETE', path: '/api/tasks/:id', handler: (ctx) => ctx.json(200, { removed: !runner.isLive(ctx.params.id ?? '') && store.remove(ctx.params.id ?? '') }) });

    // 记忆
    k.route({
      method: 'GET',
      path: '/api/facts',
      handler(ctx) {
        const q = ctx.query;
        ctx.json(200, { facts: facts.list({ ...(q.get('status') ? { status: q.get('status') as 'all' } : {}), ...(q.get('scope') ? { scope: q.get('scope') as string } : {}), ...(q.get('q') ? { q: q.get('q') as string } : {}) }), stats: facts.stats() });
      },
    });
    k.route({
      method: 'GET',
      path: '/api/facts/:id',
      handler(ctx) {
        const f = facts.get(Number(ctx.params.id));
        if (!f) return ctx.json(404, { error: '不存在' });
        const usedBy = store.list(300).filter((t) => t.memories.some((m) => m.id === f.id)).map((t) => ({ id: t.id, title: t.title, status: t.status, createdAt: t.createdAt }));
        ctx.json(200, { fact: f, ...facts.history(f.id), usedBy });
      },
    });
    act('/api/facts', async (_id, b) => facts.write({ kind: (str(b.kind) || 'convention') as FactKind, scope: normalizeScope(str(b.scope)), subject: str(b.subject), content: str(b.content), source: 'edit', evidence: { note: '用户在记忆页手动添加' } }));
    act('/api/facts/:id', (id, b) => facts.edit(Number(id), { ...(b.content !== undefined ? { content: str(b.content) } : {}), ...(b.subject !== undefined ? { subject: str(b.subject) } : {}), ...(b.scope !== undefined ? { scope: str(b.scope) } : {}), ...(b.kind !== undefined ? { kind: str(b.kind) as FactKind } : {}), ...(b.validUntil !== undefined ? { validUntil: b.validUntil === null ? null : Number(b.validUntil) } : {}) }));
    act('/api/facts/:id/status', (id, b) => facts.setStatus(Number(id), str(b.status) as 'active' | 'deleted' | 'pending', 'user', str(b.reason)));
    act('/api/facts/:id/revert', (id) => facts.revert(Number(id)));
    k.route({ method: 'DELETE', path: '/api/facts/:id', handler: (ctx) => ctx.json(200, facts.setStatus(Number(ctx.params.id), 'deleted', 'user')) });

    // 技能版本
    k.route({
      method: 'GET',
      path: '/api/skill-registry',
      handler: (ctx) => ctx.json(200, registry.all().map(({ manifest: m, state }) => ({ name: m.name, title: m.title, description: m.description, icon: m.icon, category: m.category, triggers: m.triggers, requires: m.requires, outputs: m.outputs, checks: m.checks.length, state, stats: runner.skillStats(m.name) }))),
    });
    k.route({
      method: 'GET',
      path: '/api/skill-registry/:name',
      handler(ctx) {
        const name = ctx.params.name ?? '';
        const state = registry.state(name);
        if (!state) return ctx.json(404, { error: '技能不存在' });
        const m = registry.manifest(name);
        ctx.json(200, {
          manifest: m,
          state,
          versions: state.versions.map((v) => ({ ...v, stats: runner.skillStats(name, v.v) })),
          tasks: store.list(300).filter((t) => t.skill === name).slice(0, 30).map(summarize),
        });
      },
    });
    k.route({
      method: 'GET',
      path: '/api/skill-registry/:name/diff',
      handler(ctx) {
        try {
          ctx.json(200, registry.diff(ctx.params.name ?? '', Number(ctx.query.get('a')), Number(ctx.query.get('b'))));
        } catch (error) {
          ctx.json(400, { error: error instanceof Error ? error.message : String(error) });
        }
      },
    });
    k.route({
      method: 'GET',
      path: '/api/skill-registry/:name/source',
      handler(ctx) {
        const name = ctx.params.name ?? '';
        const v = Number(ctx.query.get('v') ?? registry.state(name)?.active);
        const f = join(registry.versionDir(name, v), 'SKILL.md');
        if (!existsSync(f)) return ctx.json(404, { error: '版本不存在' });
        ctx.json(200, { v, text: readFileSync(f, 'utf8') });
      },
    });
    act('/api/skill-registry/:id/promote', (name, b) => ({ note: registry.promote(name, Number(b.v)) }));
    act('/api/skill-registry/:id/rollback', (name, b) => ({ note: registry.rollback(name, '用户手动回退', b.to === undefined ? undefined : Number(b.to)) }));
    act('/api/skill-registry/:id/pin', (name, b) => {
      registry.pin(name, b.v === null || b.v === undefined ? undefined : Number(b.v));
      return registry.state(name);
    });

    k.route({ method: 'GET', path: '/api/rsi/metrics', handler: (ctx) => ctx.json(200, metrics(store.all(), facts, registry)) });

    // —— CLI ——
    const renderEvent = (e: TaskEvent) => {
      const d = e.data as Record<string, any>;
      const line = (s: string) => console.log(`${color.dim(fmtTime(e.ts).slice(11))} ${s}`);
      switch (e.type) {
        case 'phase':
          if (d.phase !== 'done') line(color.bold(`▸ ${d.phase}${d.note ? ` ${d.note}` : ''}`));
          break;
        case 'triage':
          line(`分诊：${d.kind} / ${d.complexity}${d.project ? ` / 项目 ${d.project}` : ''} —— ${d.reason}`);
          break;
        case 'remember':
          line(color.cyan(`记忆 ${d.action} [M#${d.id}] (${d.scope}) ${d.subject}：${d.content}${d.previous ? `（取代 #${d.previous.id}）` : ''}`));
          break;
        case 'memory':
          for (const h of d.hits ?? []) line(color.cyan(`召回 [M#${h.id}] (${h.scope}) ${h.subject}：${h.content}  —— ${h.why}`));
          if (!(d.hits ?? []).length) line(color.dim('召回：没有相关记忆'));
          break;
        case 'skill':
          line(`技能：${d.picked ? `${d.picked} v${d.version}` : '无'} —— ${d.why ?? ''}`);
          break;
        case 'plan':
          line(color.bold(`大纲 v${d.outline.version}：${d.outline.goal}`));
          for (const c of d.outline.constraints) line(`  约束 · ${c}`);
          for (const s of d.outline.steps) line(`  ${s.id} ${s.title}${s.check ? color.dim(` ✓ ${s.check}`) : ''}`);
          for (const c of d.checks ?? []) line(color.dim(`  检查 · ${c.label ?? c.type}${c.origin ? ` (${c.origin})` : ''}`));
          break;
        case 'step':
          line(`${d.status === 'done' ? color.green('✓') : d.status === 'failed' ? color.red('✗') : '•'} ${d.id} ${d.title} → ${d.status}${d.note ? color.dim(` ${String(d.note).slice(0, 160)}`) : ''}`);
          break;
        case 'revise':
          line(color.yellow(`↺ 修订（${d.kind === 'repair' ? `修复第 ${d.round} 轮` : `计划 v${d.from}→v${d.to}`}）：${d.reason}`));
          for (const f of d.failed ?? []) line(color.yellow(`   ✗ ${f.label}：${String(f.detail).slice(0, 200)}`));
          break;
        case 'tool':
          if (d.phase === 'end') line(`${d.isError ? color.red('✗') : color.dim('·')} ${d.name} ${color.dim(String(d.input?.command ?? d.input?.path ?? d.input?.id ?? '').slice(0, 100))}${d.exit !== undefined ? color.dim(` exit=${d.exit}`) : ''} ${color.dim(`${d.durationMs}ms`)}`);
          break;
        case 'check':
          for (const r of d.results ?? []) line(`${r.ok ? color.green('✓') : color.red('✗')} [${r.kind}] ${r.label} ${color.dim(String(r.detail).slice(0, 200))}`);
          break;
        case 'artifact':
          line(color.green(`产物 ${d.path} ${d.size}B sha256:${String(d.sha256).slice(0, 12)}${d.partial ? '（部分）' : ''}`));
          break;
        case 'error':
          line(color.red(`错误${d.step ? `（${d.step}）` : ''}：${d.message}`));
          break;
        case 'learn':
          line(color.cyan(`复盘：${d.summary}`));
          for (const f of d.facts ?? []) line(color.cyan(`  沉淀 [M#${f.id}] ${f.action}/${f.status}：${f.content}`));
          if (d.skill) line(color.cyan(`  技能 ${d.skill.name}${d.skill.version ? ` v${d.skill.version}` : ''}：${d.skill.decision} —— ${d.skill.reason}`));
          break;
        case 'status':
          line(color.bold(`状态：${d.status}${d.durationMs ? `（${(d.durationMs / 1000).toFixed(1)}s）` : ''}`));
          break;
        default:
      }
    };
    const follow = (id: string) =>
      new Promise<Task>((done) => {
        const off = runner.on((e) => {
          if (e.kind === 'event' && e.event.taskId === id) {
            renderEvent(e.event);
            if (e.event.type === 'status' && ['done', 'failed', 'stopped'].includes(String(e.event.data.status))) {
              off();
              setTimeout(() => done(runner.get(id) as Task), 50);
            }
          }
        });
      });
    const printResult = (t: Task) => {
      if (t.answer) console.log(`\n${t.answer}\n`);
      console.log(color.dim(`任务 ${t.id} · ${t.status} · ${(t.metrics.durationMs / 1000).toFixed(1)}s · 修复 ${t.metrics.repairRounds} 轮 · 计划修订 ${t.metrics.planRevisions} 次 · 工具 ${t.metrics.toolCalls} 次（出错 ${t.metrics.toolErrors}）· 记忆 ${t.metrics.memoriesUsed} 条`));
      if (t.sessionId) console.log(color.dim(`产物目录：${join(runtime.workspace(t.sessionId).hostDir, 'artifacts')}`));
    };

    k.command({
      name: 'task run',
      summary: '交给 Crab 一项任务（规划 → 执行 → 检查 → 交付 → 复盘）',
      usage: 'crab task run "把 sales.csv 做成 Q4 复盘报告" [--file data.csv]... [--project 名称]',
      async run(args) {
        const files: string[] = [];
        const rest: string[] = [];
        for (let i = 0; i < args.length; i += 1) {
          if (args[i] === '--file' && args[i + 1]) files.push(args[++i] as string);
          else rest.push(args[i] as string);
        }
        const p = parseArgs(rest);
        const input = p._.join(' ');
        const t = runner.create({ input, files: files.map((f) => ({ name: basename(f), hostPath: resolve(f) })), ...(typeof p.flags.project === 'string' ? { project: p.flags.project } : {}) });
        console.log(color.dim(`任务 ${t.id}`));
        const fin = await follow(t.id);
        printResult(fin);
        return fin.status === 'done' ? 0 : 1;
      },
    });
    k.command({
      name: 'task say',
      summary: '对任务补充或纠正（在同一会话、同一工作区继续）',
      usage: 'crab task say <id> "补充 / 纠正"',
      async run(args) {
        const [id, ...rest] = args;
        if (!id) throw new Error(this.usage);
        const p = follow(id);
        await runner.message(id, rest.join(' '));
        printResult(await p);
      },
    });
    k.command({
      name: 'task retry',
      summary: '从失败处继续',
      usage: 'crab task retry <id>',
      async run(args) {
        const id = args[0] ?? '';
        const p = follow(id);
        runner.retry(id);
        printResult(await p);
      },
    });
    k.command({
      name: 'task list',
      summary: '任务列表',
      async run() {
        for (const t of store.list(50)) console.log(`${t.id}  ${t.status.padEnd(7)} ${t.complexity.padEnd(7)} ${(t.skill ? `${t.skill}@v${t.skillVersion}` : '-').padEnd(20)} ${t.title}`);
      },
    });
    k.command({
      name: 'task show',
      summary: '任务详情与执行记录',
      usage: 'crab task show <id> [--json]',
      async run(args) {
        const p = parseArgs(args, ['json']);
        const t = runner.get(p._[0] ?? '');
        if (!t) throw new Error('任务不存在');
        if (p.flags.json) return printJson({ task: t, events: store.events(t.id) });
        for (const e of store.events(t.id)) renderEvent(e);
        printResult(t);
      },
    });
    k.command({
      name: 'task replay',
      summary: '用执行记录在全新工作区回放（不调用模型），比对产物哈希',
      usage: 'crab task replay <id>',
      async run(args) {
        const r = await runner.replay(args[0] ?? '');
        for (const l of r.log) console.log(`${l.ok ? color.green('✓') : color.red('✗')} #${l.seq} ${l.name} ${color.dim(l.note)}`);
        console.log(`\n产物一致 ${r.matched.length}，不同 ${r.differed.length}${r.differed.length ? `（${r.differed.join('、')}）` : ''}，缺失 ${r.missing.length}，多出 ${r.extra.length}`);
      },
    });
    k.command({
      name: 'facts',
      summary: '长期记忆（约定 / 偏好 / 经验）',
      usage: 'crab facts [--all] [--scope project:x] [--q 关键词]',
      async run(args) {
        const p = parseArgs(args, ['all']);
        for (const f of facts.list({ ...(p.flags.all ? { status: 'all' as const } : {}), ...(typeof p.flags.scope === 'string' ? { scope: p.flags.scope } : {}), ...(typeof p.flags.q === 'string' ? { q: p.flags.q } : {}) })) {
          console.log(`#${String(f.id).padEnd(4)} ${f.status.padEnd(10)} ${f.scope.padEnd(22)} ${f.kind.padEnd(10)} ${f.subject}：${f.content} ${color.dim(`(${f.source}, 置信 ${f.confidence.toFixed(2)}, 用 ${f.useCount} 次, 重复 ${f.repeatCount})`)}`);
        }
      },
    });
    k.command({
      name: 'facts history',
      summary: '记忆的版本链与审计日志',
      usage: 'crab facts history <id>',
      async run(args) {
        printJson(facts.history(Number(args[0])));
      },
    });
    k.command({
      name: 'facts forget',
      summary: '删除一条长期记忆（软删除，可恢复）',
      usage: 'crab facts forget <id>',
      async run(args) {
        facts.setStatus(Number(args[0]), 'deleted');
        console.log('已删除');
      },
    });
    k.command({
      name: 'skill versions',
      summary: '技能版本与各版本效果',
      usage: 'crab skill versions [name]',
      async run(args) {
        for (const { manifest: m, state } of registry.all().filter((x) => !args[0] || x.manifest.name === args[0])) {
          console.log(color.bold(`${m.name}  当前 v${state.active}（稳定 v${state.stable}${state.trial ? `，试用 v${state.trial.v} 剩 ${state.trial.runsLeft} 次` : ''}${state.pinned ? `，固定 v${state.pinned}` : ''}）`));
          for (const v of state.versions) {
            const s = runner.skillStats(m.name, v.v);
            console.log(`  v${v.v} ${v.status.padEnd(11)} ${v.source.padEnd(10)} ${s.runs ? `${s.ok}/${s.runs} 成功，首次通过 ${s.firstPass}，平均修复 ${s.avgRepairs.toFixed(1)}` : '未使用'} ${color.dim(v.reason)}`);
          }
        }
      },
    });
    k.command({
      name: 'skill promote',
      summary: '把技能的某个版本转正',
      usage: 'crab skill promote <name> <v>',
      async run(args) {
        console.log(registry.promote(args[0] ?? '', Number(args[1])));
      },
    });
    k.command({
      name: 'skill rollback',
      summary: '回退技能版本',
      usage: 'crab skill rollback <name> [v]',
      async run(args) {
        console.log(registry.rollback(args[0] ?? '', '用户手动回退', args[1] ? Number(args[1]) : undefined));
      },
    });
    k.command({
      name: 'rsi',
      summary: '改进指标：成功率、首次通过率、修复轮数、重复纠错、用户介入、耗时（前一半 vs 后一半任务）',
      usage: 'crab rsi [--json]',
      async run(args) {
        const m = metrics(store.all(), facts, registry);
        if (args.includes('--json')) return printJson(m);
        const row = (label: string, b: ReturnType<typeof metrics>['overall']) =>
          console.log(`${label.padEnd(8)} 任务 ${String(b.tasks).padEnd(3)} 成功 ${(b.successRate * 100).toFixed(0).padStart(3)}%  首次通过 ${(b.firstPassRate * 100).toFixed(0).padStart(3)}%  修复 ${b.avgRepairs.toFixed(2)}  工具出错 ${b.avgToolErrors.toFixed(2)}  介入 ${b.avgInterventions.toFixed(2)}  重复纠错 ${b.repeatCorrections}  耗时 ${(b.avgDurationMs / 1000).toFixed(0)}s`);
        row('全部', m.overall);
        row('前一半', m.earlier);
        row('后一半', m.later);
        console.log(color.dim(`记忆：有效 ${m.memory.active}，待确认 ${m.memory.pending}，已取代 ${m.memory.superseded}`));
      },
    });

    return () => {
      removeCtx();
      store.close();
    };
  },
};
