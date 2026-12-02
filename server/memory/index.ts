/**
 * 工作记忆插件：服务 memory + 工具 memory_search / memory_note + CLI `crab memory …` + HTTP /api/memory/*
 */
import type { AgentRuntime } from '../agent/runtime.ts';
import { color, dayRange, flagStr, fmtTime, parseArgs, printJson } from '../core/cli-utils.ts';
import { homePath, type ConfigStore } from '../core/config.ts';
import type { Plugin } from '../core/kernel.ts';
import { appendFileSync } from 'node:fs';
import { appsCollector, browserCollector, claudeCodeCollector, codexCollector, crabCollector, gitCollector, sampleFrontmost, shellCollector, type Collector } from './collectors.ts';
import { PrivacyFilter } from './privacy.ts';
import { MemoryStore, type MemoryItem, type SearchOptions } from './store.ts';

export interface CollectSummary {
  readonly added: Record<string, number>;
  readonly dropped: number;
  readonly errors: Record<string, string>;
  readonly durationMs: number;
}

export class MemoryService {
  readonly store: MemoryStore;
  private readonly config: ConfigStore;
  private running: Promise<CollectSummary> | null = null;

  constructor(store: MemoryStore, config: ConfigStore) {
    this.store = store;
    this.config = config;
  }

  collectors(): Collector[] {
    const m = this.config.load().memory;
    const list: Collector[] = [];
    if (m.sources.git) list.push(gitCollector(m.gitRoots, m.gitAuthorEmails));
    if (m.sources.shell) list.push(shellCollector());
    if (m.sources.claudeCode) list.push(claudeCodeCollector());
    if (m.sources.codex) list.push(codexCollector());
    if (m.sources.crab) list.push(crabCollector(homePath('sessions')));
    if (m.sources.browser) list.push(browserCollector());
    if (m.sources.apps) list.push(appsCollector(homePath('activity.jsonl')));
    return list;
  }

  private sampler: NodeJS.Timeout | null = null;

  /** 前台应用采样：每分钟一次，只在服务 / 桌面模式运行；黑名单应用不记录 */
  startSampler(): void {
    if (this.sampler || !this.config.load().memory.sources.apps) return;
    const file = homePath('activity.jsonl');
    const tick = () => {
      const s = sampleFrontmost();
      if (!s) return;
      const block = this.config.load().memory.blocklist.map((b) => b.toLowerCase());
      const hay = `${s.app} ${s.title}`.toLowerCase();
      if (block.some((b) => hay.includes(b))) return;
      appendFileSync(file, `${JSON.stringify(s)}\n`);
    };
    tick();
    this.sampler = setInterval(tick, 60_000);
    this.sampler.unref();
  }

  stopSampler(): void {
    if (this.sampler) clearInterval(this.sampler);
    this.sampler = null;
  }

  /** 串行化采集，避免定时任务与手动触发并发写同一游标 */
  collect(only?: readonly string[]): Promise<CollectSummary> {
    if (this.running) return this.running;
    this.running = Promise.resolve()
      .then(() => this.doCollect(only))
      .finally(() => {
        this.running = null;
      });
    return this.running;
  }

  private doCollect(only?: readonly string[]): CollectSummary {
    const started = Date.now();
    const cfg = this.config.load().memory;
    const filter = new PrivacyFilter(cfg.blocklist);
    const added: Record<string, number> = {};
    const errors: Record<string, string> = {};
    for (const c of this.collectors()) {
      if (only?.length && !only.includes(c.name)) continue;
      try {
        const res = c.collect(this.store.getCursor(c.name), Date.now());
        const clean = res.items.map((i) => filter.apply(i)).filter((i): i is MemoryItem => i !== null);
        // 会话类记忆按文件覆盖：同一会话继续对话时替换旧条目，避免重复
        for (const it of clean) {
          const file = it.meta?.file;
          if (it.kind === 'conversation' && typeof file === 'string') {
            this.store.db.prepare("DELETE FROM memories WHERE source = ? AND json_extract(meta, '$.file') = ?").run(it.source, file);
          }
        }
        added[c.name] = this.store.add(clean);
        this.store.setCursor(c.name, res.cursor);
      } catch (error) {
        errors[c.name] = error instanceof Error ? error.message : String(error);
      }
    }
    this.store.prune(Date.now() - cfg.retentionDays * 86_400_000);
    return { added, dropped: filter.dropped, errors, durationMs: Date.now() - started };
  }

  search(opts: SearchOptions): (MemoryItem & { id: number })[] {
    return this.store.search(opts);
  }

  timeline(day?: string): { label: string; items: (MemoryItem & { id: number })[] } {
    const r = dayRange(day);
    return { label: r.label, items: this.store.search({ from: r.from, to: r.to, limit: 500 }).reverse() };
  }

  note(content: string, project?: string): number {
    const filter = new PrivacyFilter([]);
    const item = filter.apply({ ts: Date.now(), source: 'note', kind: 'note', title: content.split('\n')[0]?.slice(0, 80) ?? '笔记', content, project });
    return item ? this.store.add([item]) : 0;
  }
}

/** 把记忆按项目分组压缩成证据清单（供周报 / 复盘类技能使用） */
export function buildDigest(items: readonly (MemoryItem & { id: number })[], maxChars = 60_000): string {
  const groups = new Map<string, (MemoryItem & { id: number })[]>();
  for (const it of items) {
    const key = it.project ?? (it.source === 'shell' ? '终端' : it.source === 'apps' ? '应用使用' : '其他');
    groups.set(key, [...(groups.get(key) ?? []), it]);
  }
  let out = '';
  for (const [project, list] of [...groups.entries()].sort((a, b) => b[1].length - a[1].length)) {
    out += `\n### ${project}（${list.length} 条）\n`;
    for (const it of [...list].sort((a, b) => a.ts - b.ts)) {
      const body = it.kind === 'command' || it.kind === 'activity' ? it.content.split('\n').slice(0, 8).join(' ; ') : it.content.replace(/\s+/g, ' ');
      out += `- [#${it.id}] ${fmtTime(it.ts)} ${it.source}/${it.kind}：${it.title}${body && body !== it.title ? ` —— ${body.slice(0, 280)}` : ''}\n`;
      if (out.length > maxChars) return `${out}\n…（证据过多已截断，可缩小时间范围或按项目检索）`;
    }
  }
  return out.trim();
}

function parseRange(input: Record<string, unknown>): { from?: number; to?: number } {
  return {
    ...(typeof input.from === 'string' && input.from ? { from: dayRange(input.from).from } : {}),
    ...(typeof input.to === 'string' && input.to ? { to: dayRange(input.to).to } : {}),
  };
}

function formatItems(items: readonly (MemoryItem & { id: number })[]): string {
  return items
    .map((i) => `#${i.id} [${fmtTime(i.ts)}] (${i.source}${i.project ? `/${i.project}` : ''}) ${i.title}\n${i.content.slice(0, 600)}`)
    .join('\n\n');
}

export const memoryPlugin: Plugin = {
  name: 'memory',
  description: '工作记忆：采集、检索、时间线',
  needs: ['config'],
  setup(k) {
    const config = k.get<ConfigStore>('config');
    const store = new MemoryStore(homePath('memory.db'));
    const svc = new MemoryService(store, config);
    k.provide('memory', svc);

    k.tool({
      name: 'memory_search',
      description: '检索用户本机的工作记忆（git 提交、终端命令、AI 编程会话、笔记、历史周报）。支持关键词与日期区间（YYYY-MM-DD）。回答“我做过什么”类问题前先调用。',
      readOnly: true,
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: '关键词，空格分隔为 AND' },
          from: { type: 'string', description: '起始日期 YYYY-MM-DD（含）' },
          to: { type: 'string', description: '结束日期 YYYY-MM-DD（含）' },
          source: { type: 'string', enum: ['git', 'shell', 'claude-code', 'codex', 'crab', 'browser', 'apps', 'note', 'report'] },
          project: { type: 'string' },
          limit: { type: 'number' },
        },
      },
      describe: (i) => String(i.query ?? ''),
      async execute(input) {
        const items = svc.search({
          ...(typeof input.query === 'string' ? { query: input.query } : {}),
          ...parseRange(input),
          ...(typeof input.source === 'string' ? { source: input.source } : {}),
          ...(typeof input.project === 'string' ? { project: input.project } : {}),
          limit: typeof input.limit === 'number' ? input.limit : 30,
        });
        return { text: items.length ? formatItems(items) : '没有找到相关记忆（可先执行采集：crab memory collect）' };
      },
    });

    k.tool({
      name: 'memory_collect',
      description: '立即增量采集最新的工作记忆（git、终端、AI 会话、浏览器、应用使用）。生成报告或回答近况前先调用，确保数据最新。',
      readOnly: true,
      parameters: { type: 'object', properties: { sources: { type: 'array', items: { type: 'string' } } } },
      async execute(input) {
        const r = await svc.collect(Array.isArray(input.sources) ? input.sources.map(String) : undefined);
        const total = Object.values(r.added).reduce((a, b) => a + b, 0);
        return { text: `采集完成：新增 ${total} 条（${Object.entries(r.added).map(([k, v]) => `${k} ${v}`).join('，')}）${Object.keys(r.errors).length ? `；失败：${JSON.stringify(r.errors)}` : ''}` };
      },
    });

    k.tool({
      name: 'memory_digest',
      description: '按时间范围把工作记忆按项目分组汇总为“证据清单”，每条带 [#编号]。用于周报、日报、复盘、述职等需要全面回顾的场景。日期格式 YYYY-MM-DD（含首尾）。',
      readOnly: true,
      parameters: {
        type: 'object',
        properties: { from: { type: 'string' }, to: { type: 'string' }, project: { type: 'string' }, exclude_sources: { type: 'array', items: { type: 'string' } } },
        required: ['from', 'to'],
      },
      describe: (i) => `${String(i.from)} ~ ${String(i.to)}`,
      async execute(input) {
        const exclude = new Set(Array.isArray(input.exclude_sources) ? input.exclude_sources.map(String) : ['report', 'doc']);
        const items = svc
          .search({ ...parseRange(input), ...(typeof input.project === 'string' ? { project: input.project } : {}), limit: 2000 })
          .filter((i) => !exclude.has(i.source));
        if (!items.length) return { text: '该时间范围内没有工作记忆。可以先调用 memory_collect，或提醒用户补充。' };
        const bySource: Record<string, number> = {};
        for (const i of items) bySource[i.source] = (bySource[i.source] ?? 0) + 1;
        return { text: `共 ${items.length} 条（${Object.entries(bySource).map(([k, v]) => `${k} ${v}`).join('，')}）\n${buildDigest(items)}` };
      },
    });

    k.tool({
      name: 'memory_timeline',
      description: '查看某一天按时间排序的工作时间线。',
      readOnly: true,
      parameters: { type: 'object', properties: { day: { type: 'string', description: 'YYYY-MM-DD，默认今天' } } },
      async execute(input) {
        const t = svc.timeline(typeof input.day === 'string' ? input.day : undefined);
        return { text: t.items.length ? `${t.label}\n${t.items.map((i) => `[#${i.id}] ${fmtTime(i.ts).slice(11)} ${i.source}${i.project ? `/${i.project}` : ''} ${i.title}`).join('\n')}` : `${t.label} 没有记录` };
      },
    });

    k.tool({
      name: 'memory_note',
      description: '把一条重要信息记入用户的工作记忆（决定、结论、待办、偏好）。',
      readOnly: true,
      parameters: { type: 'object', properties: { content: { type: 'string' }, project: { type: 'string' } }, required: ['content'] },
      async execute(input) {
        svc.note(String(input.content), typeof input.project === 'string' ? input.project : undefined);
        return { text: '已记录' };
      },
    });

    // 给主 Agent 注入“今天的工作概况”，让它天然知道用户在忙什么
    const runtime = k.maybe<AgentRuntime>('runtime');
    let removeCtx: (() => void) | undefined;
    if (runtime) {
      removeCtx = runtime.addContextProvider((profile) => {
          if (profile.name !== 'crab') return '';
          const r = dayRange();
          const items = store.search({ from: r.from - 86_400_000, to: r.to, limit: 12 });
          if (!items.length) return '';
          return `<recent-work>\n用户最近的工作痕迹（自动采集，供参考）：\n${items.map((i) => `- ${fmtTime(i.ts)} [${i.source}${i.project ? `/${i.project}` : ''}] ${i.title}`).join('\n')}\n</recent-work>`;
      });
    }

    // —— CLI ——
    k.command({
      name: 'memory collect',
      summary: '采集工作记忆（git / shell / AI 会话 / 浏览器 / 应用使用）',
      usage: 'crab memory collect [--source git,shell]',
      async run(args) {
        const p = parseArgs(args);
        const only = flagStr(p, 'source')?.split(',');
        const res = await svc.collect(only);
        for (const [n, c] of Object.entries(res.added)) console.log(`${color.green('✓')} ${n.padEnd(12)} +${c}`);
        for (const [n, e] of Object.entries(res.errors)) console.log(`${color.red('✗')} ${n.padEnd(12)} ${e}`);
        console.log(color.dim(`隐私过滤丢弃 ${res.dropped} 条，用时 ${res.durationMs}ms`));
      },
    });
    k.command({
      name: 'memory search',
      summary: '检索工作记忆',
      usage: 'crab memory search <关键词> [--from YYYY-MM-DD] [--to YYYY-MM-DD] [--source git] [--json]',
      async run(args) {
        const p = parseArgs(args, ['json']);
        const items = svc.search({
          query: p._.join(' '),
          ...(flagStr(p, 'from') ? { from: dayRange(flagStr(p, 'from')).from } : {}),
          ...(flagStr(p, 'to') ? { to: dayRange(flagStr(p, 'to')).to } : {}),
          ...(flagStr(p, 'source') ? { source: flagStr(p, 'source') as string } : {}),
          limit: Number(flagStr(p, 'limit', '30')),
        });
        if (p.flags.json) return printJson(items);
        console.log(items.length ? formatItems(items) : '无结果');
      },
    });
    k.command({
      name: 'memory timeline',
      summary: '按天查看工作时间线',
      usage: 'crab memory timeline [YYYY-MM-DD]',
      async run(args) {
        const t = svc.timeline(args[0]);
        console.log(color.bold(`${t.label} · ${t.items.length} 条`));
        for (const i of t.items) console.log(`${color.dim(fmtTime(i.ts).slice(11))} ${color.cyan(i.source.padEnd(11))} ${i.project ? `${i.project} · ` : ''}${i.title}`);
      },
    });
    k.command({
      name: 'memory add',
      summary: '手动记一条笔记',
      usage: 'crab memory add "内容" [--project 名称]',
      async run(args) {
        const p = parseArgs(args);
        svc.note(p._.join(' '), flagStr(p, 'project'));
        console.log('已记录');
      },
    });
    k.command({
      name: 'memory stats',
      summary: '记忆统计',
      async run() {
        printJson(store.stats());
      },
    });
    k.command({
      name: 'memory forget',
      summary: '删除一条记忆',
      usage: 'crab memory forget <id>',
      async run(args) {
        console.log(store.remove(Number(args[0])) ? '已删除' : '不存在');
      },
    });

    // —— HTTP ——
    k.route({
      method: 'GET',
      path: '/api/memory/search',
      handler(ctx) {
        const q = ctx.query;
        ctx.json(
          200,
          svc.search({
            query: q.get('q') ?? '',
            ...(q.get('from') ? { from: dayRange(q.get('from') as string).from } : {}),
            ...(q.get('to') ? { to: dayRange(q.get('to') as string).to } : {}),
            ...(q.get('source') ? { source: q.get('source') as string } : {}),
            limit: Number(q.get('limit') ?? 100),
          }),
        );
      },
    });
    k.route({ method: 'GET', path: '/api/memory/timeline', handler: (ctx) => ctx.json(200, svc.timeline(ctx.query.get('day') ?? undefined)) });
    k.route({ method: 'GET', path: '/api/memory/stats', handler: (ctx) => ctx.json(200, store.stats()) });
    k.route({
      method: 'GET',
      path: '/api/memory/item/:id',
      handler(ctx) {
        const r = store.db.prepare('SELECT * FROM memories WHERE id = ?').get(Number(ctx.params.id)) as any;
        if (!r) return ctx.json(404, { error: '不存在' });
        ctx.json(200, { id: Number(r.id), ts: Number(r.ts), source: r.source, kind: r.kind, title: r.title, content: r.content, project: r.project, meta: JSON.parse(r.meta || '{}') });
      },
    });
    k.route({
      method: 'POST',
      path: '/api/memory/collect',
      async handler(ctx) {
        const body = (await ctx.body()) as { sources?: string[] } | null;
        ctx.json(200, await svc.collect(body?.sources));
      },
    });
    k.route({
      method: 'POST',
      path: '/api/memory/notes',
      async handler(ctx) {
        const body = (await ctx.body()) as { content?: string; project?: string };
        if (!body?.content) return ctx.json(400, { error: 'content 必填' });
        ctx.json(200, { added: svc.note(body.content, body.project) });
      },
    });
    k.route({ method: 'DELETE', path: '/api/memory/:id', handler: (ctx) => ctx.json(200, { removed: store.remove(Number(ctx.params.id)) }) });

    return () => {
      removeCtx?.();
      svc.stopSampler();
      store.close();
    };
  },
};
