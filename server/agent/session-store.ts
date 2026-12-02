/**
 * 会话存储：每个会话一个仅追加的 JSONL（参考 Codex rollout / dsh session log）。
 * “模型可见即已记录”：模型历史完全由日志重建，可随时 resume / fork。
 */
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type { ChatMessage } from './types.ts';

export type SessionRecord =
  | { t: 'meta'; ts: number; id: string; title?: string; agent: string; model?: string; cwd: string; parent?: string }
  | { t: 'msg'; ts: number; message: ChatMessage }
  | { t: 'compact'; ts: number; summary: string; dropped: number }
  | { t: 'todo'; ts: number; todos: { content: string; status: string }[] }
  | { t: 'title'; ts: number; title: string };

export interface SessionSummary {
  readonly id: string;
  readonly title: string;
  readonly agent: string;
  readonly updatedAt: number;
  readonly messages: number;
}

export class SessionStore {
  readonly dir: string;

  constructor(dir: string) {
    this.dir = dir;
    mkdirSync(dir, { recursive: true });
  }

  private file(id: string): string {
    if (!/^[A-Za-z0-9_-]{4,80}$/.test(id)) throw new Error(`非法会话 id：${id}`);
    return join(this.dir, `${id}.jsonl`);
  }

  create(meta: { agent: string; model?: string; cwd: string; parent?: string; title?: string }): string {
    const id = `${new Date().toISOString().slice(0, 10).replaceAll('-', '')}-${randomUUID().slice(0, 8)}`;
    this.append(id, { t: 'meta', ts: Date.now(), id, ...meta });
    return id;
  }

  exists(id: string): boolean {
    return existsSync(this.file(id));
  }

  append(id: string, rec: SessionRecord): void {
    appendFileSync(this.file(id), `${JSON.stringify(rec)}\n`);
  }

  read(id: string): SessionRecord[] {
    const f = this.file(id);
    if (!existsSync(f)) throw new Error(`会话不存在：${id}`);
    const out: SessionRecord[] = [];
    for (const line of readFileSync(f, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      try {
        out.push(JSON.parse(line));
      } catch {
        // 进程硬中断留下的半行：忽略
      }
    }
    return out;
  }

  /** 由日志派生模型历史：最近一次 compact 之后的消息 + 压缩摘要。 */
  history(id: string): { messages: ChatMessage[]; summary?: string; meta?: Extract<SessionRecord, { t: 'meta' }> } {
    const recs = this.read(id);
    let messages: ChatMessage[] = [];
    let summary: string | undefined;
    let meta: Extract<SessionRecord, { t: 'meta' }> | undefined;
    for (const r of recs) {
      if (r.t === 'meta') meta = r;
      else if (r.t === 'msg') messages.push(r.message);
      else if (r.t === 'compact') {
        summary = r.summary;
        messages = messages.slice(r.dropped);
      }
    }
    return { messages, ...(summary ? { summary } : {}), ...(meta ? { meta } : {}) };
  }

  list(limit = 50): SessionSummary[] {
    const files = readdirSync(this.dir)
      .filter((f) => f.endsWith('.jsonl'))
      .map((f) => ({ f, m: statSync(join(this.dir, f)).mtimeMs }))
      .sort((a, b) => b.m - a.m)
      .slice(0, limit);
    return files.map(({ f, m }) => {
      const id = f.replace(/\.jsonl$/, '');
      const recs = this.read(id);
      const meta = recs.find((r) => r.t === 'meta') as Extract<SessionRecord, { t: 'meta' }> | undefined;
      const titled = [...recs].reverse().find((r) => r.t === 'title') as Extract<SessionRecord, { t: 'title' }> | undefined;
      const firstUser = recs.find((r) => r.t === 'msg' && r.message.role === 'user') as Extract<SessionRecord, { t: 'msg' }> | undefined;
      const title = titled?.title ?? meta?.title ?? (firstUser?.message.content as string | undefined)?.slice(0, 40) ?? '新会话';
      return { id, title, agent: meta?.agent ?? 'crab', updatedAt: m, messages: recs.filter((r) => r.t === 'msg').length };
    });
  }
}
