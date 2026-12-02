/**
 * 文档原子能力：保存 / 列出 / 读取 Agent 的产出（周报、日报、复盘、方案…）。
 * 保存的文档同时写入 ~/.crab/docs/*.md，并作为 doc 类记忆回流，供后续技能引用（例如下一期周报参考上一期计划）。
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { color, fmtDate, fmtTime } from '../core/cli-utils.ts';
import { ensureDir, homePath } from '../core/config.ts';
import type { Plugin } from '../core/kernel.ts';
import type { MemoryService } from '../memory/index.ts';
import { dayRange } from '../core/cli-utils.ts';

export const docsPlugin: Plugin = {
  name: 'docs',
  description: '文档产出：保存、列出、读取',
  needs: ['memory'],
  setup(k) {
    const memory = k.get<MemoryService>('memory');
    const store = memory.store;

    const save = (d: { kind: string; title: string; content: string; from?: string; to?: string; skill?: string }) => {
      const from = d.from ? dayRange(d.from).from : Date.now();
      const to = d.to ? dayRange(d.to).to : Date.now();
      const id = store.saveReport({ kind: d.kind, periodStart: from, periodEnd: to, title: d.title, content: d.content, ...(d.skill ? { model: d.skill } : {}) });
      const dir = ensureDir(homePath('docs'));
      const safe = d.title.replaceAll(/[\\/:*?"<>|\s]+/g, '-').slice(0, 60);
      const file = join(dir, `${fmtDate(from)}-${d.kind}-${safe}.md`);
      writeFileSync(file, d.content);
      store.add([{ ts: to - 1, source: 'doc', kind: d.kind, title: d.title, content: d.content, meta: { docId: id } }]);
      return { id, file };
    };
    k.provide('docs', { save });

    k.tool({
      name: 'doc_save',
      description: '保存一份正式产出文档（周报、日报、复盘、方案等）到用户的文档库，便于查看历史与后续引用。kind 用英文短词，如 weekly / daily / review。',
      readOnly: true,
      parameters: {
        type: 'object',
        properties: {
          kind: { type: 'string' },
          title: { type: 'string' },
          content: { type: 'string', description: 'Markdown 正文' },
          from: { type: 'string', description: '覆盖周期起始 YYYY-MM-DD（可选）' },
          to: { type: 'string', description: '覆盖周期结束 YYYY-MM-DD（可选）' },
          skill: { type: 'string', description: '产生该文档的技能名（可选）' },
        },
        required: ['kind', 'title', 'content'],
      },
      describe: (i) => String(i.title),
      async execute(input) {
        const r = save({
          kind: String(input.kind),
          title: String(input.title),
          content: String(input.content),
          ...(typeof input.from === 'string' ? { from: input.from } : {}),
          ...(typeof input.to === 'string' ? { to: input.to } : {}),
          ...(typeof input.skill === 'string' ? { skill: input.skill } : {}),
        });
        return { text: `已保存文档 #${r.id}：${r.file}` };
      },
    });
    k.tool({
      name: 'doc_list',
      description: '列出已保存的文档（可按 kind 过滤），用于找到上一期周报等。',
      readOnly: true,
      parameters: { type: 'object', properties: { kind: { type: 'string' }, limit: { type: 'number' } } },
      async execute(input) {
        const list = store.listReports(typeof input.limit === 'number' ? input.limit : 20).filter((d) => !input.kind || d.kind === input.kind);
        return { text: list.length ? list.map((d) => `#${d.id} [${d.kind}] ${d.title}（${fmtDate(d.periodStart)} ~ ${fmtDate(d.periodEnd)}）`).join('\n') : '暂无文档' };
      },
    });
    k.tool({
      name: 'doc_read',
      description: '读取一份已保存文档的全文。',
      readOnly: true,
      parameters: { type: 'object', properties: { id: { type: 'number' } }, required: ['id'] },
      async execute(input) {
        const d = store.getReport(Number(input.id));
        return d ? { text: `# ${d.title}\n\n${d.content}` } : { text: '文档不存在', isError: true };
      },
    });

    k.command({
      name: 'docs',
      summary: '已保存的文档产出',
      usage: 'crab docs [id]',
      async run(args) {
        if (args[0]) {
          const d = store.getReport(Number(args[0]));
          console.log(d ? d.content : '不存在');
          return;
        }
        for (const d of store.listReports(50)) console.log(`#${String(d.id).padEnd(4)} ${color.cyan(d.kind.padEnd(8))} ${d.title} ${color.dim(fmtTime(d.createdAt))}`);
      },
    });
    k.route({ method: 'GET', path: '/api/docs', handler: (ctx) => ctx.json(200, store.listReports(100)) });
    k.route({
      method: 'GET',
      path: '/api/docs/:id',
      handler(ctx) {
        const d = store.getReport(Number(ctx.params.id));
        if (d) ctx.json(200, d);
        else ctx.json(404, { error: '不存在' });
      },
    });
  },
};
