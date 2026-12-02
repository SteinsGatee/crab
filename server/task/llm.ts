/**
 * 结构化模型调用：只要一段 JSON。规划、分诊、检索重排、冲突判定、复盘都走这里。
 * 模型不可用或输出不合法时返回 undefined，调用方必须有确定性的兜底（不能因为“判断”失败让任务卡住）。
 */
import type { ChatModel } from '../agent/types.ts';

export function extractJson(text: string): unknown {
  const t = text.trim();
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(t);
  const body = fenced ? (fenced[1] ?? '') : t;
  const start = body.search(/[[{]/);
  if (start < 0) return undefined;
  const open = body[start];
  const close = open === '{' ? '}' : ']';
  let depth = 0;
  let inStr = false;
  for (let i = start; i < body.length; i += 1) {
    const ch = body[i];
    if (inStr) {
      if (ch === '\\') i += 1;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') inStr = true;
    else if (ch === open) depth += 1;
    else if (ch === close) {
      depth -= 1;
      if (depth === 0) {
        try {
          return JSON.parse(body.slice(start, i + 1));
        } catch {
          return undefined;
        }
      }
    }
  }
  return undefined;
}

export async function askJson<T>(model: ChatModel | undefined, system: string, user: string, opts: { signal?: AbortSignal; maxTokens?: number } = {}): Promise<T | undefined> {
  if (!model) return undefined;
  try {
    let text = '';
    for await (const ev of model.stream({ system: `${system}\n\n只输出 JSON，不要任何解释或代码块标记。`, messages: [{ role: 'user', content: user }], ...(opts.signal ? { signal: opts.signal } : {}), maxTokens: opts.maxTokens ?? 4000 })) {
      if (ev.type === 'done') text = ev.message.content;
    }
    return extractJson(text) as T | undefined;
  } catch (error) {
    if (opts.signal?.aborted) throw error;
    return undefined;
  }
}

/** 中文友好的相似度：字符二元组 + 英文/数字词，不依赖分词。返回 [0,1] 及命中的片段（用于解释“为什么召回”）。 */
export function grams(text: string): Set<string> {
  const out = new Set<string>();
  const lower = text.toLowerCase();
  for (const w of lower.match(/[a-z0-9_.-]{2,}/g) ?? []) out.add(w);
  const cjk = lower.replace(/[^一-鿿]+/g, ' ');
  for (const seg of cjk.split(' ')) {
    for (let i = 0; i + 1 < seg.length; i += 1) out.add(seg.slice(i, i + 2));
  }
  return out;
}

const STOP = new Set(['帮我', '一下', '一个', '这个', '那个', '我们', '你们', '可以', '需要', '然后', '的话', '就是', '没有', '什么', '怎么', '请你', '以后', '记住', '之后']);

export function similarity(query: Set<string>, doc: Set<string>): { score: number; hits: string[] } {
  if (!query.size || !doc.size) return { score: 0, hits: [] };
  const hits: string[] = [];
  for (const g of query) if (doc.has(g) && !STOP.has(g)) hits.push(g);
  // 以查询覆盖率为主（文档长短不应压低相关性），兼顾文档覆盖率
  const q = hits.length / Math.max(1, [...query].filter((g) => !STOP.has(g)).length);
  const d = hits.length / doc.size;
  return { score: 0.75 * q + 0.25 * Math.min(1, d * 3), hits };
}
