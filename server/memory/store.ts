/**
 * 工作记忆存储：node:sqlite（WAL）+ FTS5 trigram 全文索引（中文可检索）。
 * 记忆按 hash 去重，采集器用游标增量拉取。
 */
import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export interface MemoryItem {
  readonly id?: number;
  readonly ts: number;
  /** 来源：git / shell / claude-code / codex / crab / note / report */
  readonly source: string;
  /** 类别：commit / command / conversation / note / report / doc */
  readonly kind: string;
  readonly title: string;
  readonly content: string;
  readonly project?: string | undefined;
  readonly meta?: Record<string, unknown>;
}

export interface SearchOptions {
  readonly query?: string;
  readonly from?: number;
  readonly to?: number;
  readonly source?: string;
  readonly project?: string;
  readonly limit?: number;
}

const SCHEMA = `
PRAGMA journal_mode = WAL;
CREATE TABLE IF NOT EXISTS memories (
  id INTEGER PRIMARY KEY,
  ts INTEGER NOT NULL,
  source TEXT NOT NULL,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  content TEXT NOT NULL,
  project TEXT,
  meta TEXT,
  hash TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_memories_ts ON memories(ts);
CREATE INDEX IF NOT EXISTS idx_memories_source ON memories(source, ts);
CREATE VIRTUAL TABLE IF NOT EXISTS memories_fts USING fts5(title, content, project, content='memories', content_rowid='id', tokenize='trigram');
CREATE TRIGGER IF NOT EXISTS memories_ai AFTER INSERT ON memories BEGIN
  INSERT INTO memories_fts(rowid, title, content, project) VALUES (new.id, new.title, new.content, coalesce(new.project, ''));
END;
CREATE TRIGGER IF NOT EXISTS memories_ad AFTER DELETE ON memories BEGIN
  INSERT INTO memories_fts(memories_fts, rowid, title, content, project) VALUES ('delete', old.id, old.title, old.content, coalesce(old.project, ''));
END;
CREATE TABLE IF NOT EXISTS collector_state (name TEXT PRIMARY KEY, cursor TEXT NOT NULL, updated_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS reports (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL,
  period_start INTEGER NOT NULL,
  period_end INTEGER NOT NULL,
  title TEXT NOT NULL,
  content TEXT NOT NULL,
  model TEXT,
  created_at INTEGER NOT NULL
);
`;

function rowToItem(r: any): MemoryItem & { id: number } {
  return {
    id: Number(r.id),
    ts: Number(r.ts),
    source: String(r.source),
    kind: String(r.kind),
    title: String(r.title),
    content: String(r.content),
    project: r.project ? String(r.project) : undefined,
    meta: r.meta ? JSON.parse(String(r.meta)) : {},
  };
}

export class MemoryStore {
  readonly db: DatabaseSync;

  constructor(file: string) {
    if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec(SCHEMA);
  }

  static hash(item: Pick<MemoryItem, 'source' | 'title' | 'content' | 'ts'>): string {
    return createHash('sha256').update(`${item.source}\u0000${item.ts}\u0000${item.title}\u0000${item.content}`).digest('hex').slice(0, 32);
  }

  /** 批量写入，返回新增条数（重复的按 hash 忽略） */
  add(items: readonly MemoryItem[]): number {
    const stmt = this.db.prepare(
      'INSERT OR IGNORE INTO memories(ts, source, kind, title, content, project, meta, hash, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    );
    let added = 0;
    this.db.exec('BEGIN');
    try {
      for (const it of items) {
        const r = stmt.run(it.ts, it.source, it.kind, it.title.slice(0, 500), it.content.slice(0, 20_000), it.project ?? null, JSON.stringify(it.meta ?? {}), MemoryStore.hash(it), Date.now());
        added += Number(r.changes);
      }
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
    return added;
  }

  search(opts: SearchOptions = {}): (MemoryItem & { id: number })[] {
    const where: string[] = [];
    const params: (string | number)[] = [];
    let from = 'memories m';
    const q = opts.query?.trim();
    if (q) {
      // trigram 需要至少 3 个字符；更短的词退化为 LIKE
      const terms = q.split(/\s+/).filter(Boolean);
      const long = terms.filter((t) => [...t].length >= 3);
      const short = terms.filter((t) => [...t].length < 3);
      if (long.length) {
        from = 'memories_fts f JOIN memories m ON m.id = f.rowid';
        where.push('memories_fts MATCH ?');
        params.push(long.map((t) => `"${t.replaceAll('"', '""')}"`).join(' AND '));
      }
      for (const t of short) {
        where.push('(m.title LIKE ? OR m.content LIKE ? OR m.project LIKE ?)');
        params.push(`%${t}%`, `%${t}%`, `%${t}%`);
      }
    }
    if (opts.from !== undefined) {
      where.push('m.ts >= ?');
      params.push(opts.from);
    }
    if (opts.to !== undefined) {
      where.push('m.ts < ?');
      params.push(opts.to);
    }
    if (opts.source) {
      where.push('m.source = ?');
      params.push(opts.source);
    }
    if (opts.project) {
      where.push('m.project LIKE ?');
      params.push(`%${opts.project}%`);
    }
    const sql = `SELECT m.* FROM ${from}${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY m.ts DESC LIMIT ?`;
    params.push(Math.min(opts.limit ?? 50, 2000));
    return this.db.prepare(sql).all(...params).map(rowToItem);
  }

  remove(id: number): boolean {
    return Number(this.db.prepare('DELETE FROM memories WHERE id = ?').run(id).changes) > 0;
  }

  prune(beforeTs: number): number {
    return Number(this.db.prepare('DELETE FROM memories WHERE ts < ? AND source != ?').run(beforeTs, 'note').changes);
  }

  stats(): { total: number; bySource: Record<string, number>; firstTs?: number; lastTs?: number; byDay: { day: string; count: number }[] } {
    const total = Number((this.db.prepare('SELECT count(*) AS c FROM memories').get() as any).c);
    const bySource: Record<string, number> = {};
    for (const r of this.db.prepare('SELECT source, count(*) AS c FROM memories GROUP BY source').all() as any[]) bySource[r.source] = Number(r.c);
    const range = this.db.prepare('SELECT min(ts) AS a, max(ts) AS b FROM memories').get() as any;
    const since = Date.now() - 30 * 86_400_000;
    const byDay = (this.db
      .prepare("SELECT strftime('%Y-%m-%d', ts / 1000, 'unixepoch', 'localtime') AS day, count(*) AS c FROM memories WHERE ts >= ? GROUP BY day ORDER BY day")
      .all(since) as any[]).map((r) => ({ day: String(r.day), count: Number(r.c) }));
    return { total, bySource, ...(range?.a ? { firstTs: Number(range.a), lastTs: Number(range.b) } : {}), byDay };
  }

  getCursor(name: string): string | undefined {
    const r = this.db.prepare('SELECT cursor FROM collector_state WHERE name = ?').get(name) as any;
    return r ? String(r.cursor) : undefined;
  }

  setCursor(name: string, cursor: string): void {
    this.db.prepare('INSERT INTO collector_state(name, cursor, updated_at) VALUES (?, ?, ?) ON CONFLICT(name) DO UPDATE SET cursor = excluded.cursor, updated_at = excluded.updated_at').run(name, cursor, Date.now());
  }

  saveReport(r: { kind: string; periodStart: number; periodEnd: number; title: string; content: string; model?: string }): number {
    const res = this.db
      .prepare('INSERT INTO reports(kind, period_start, period_end, title, content, model, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(r.kind, r.periodStart, r.periodEnd, r.title, r.content, r.model ?? null, Date.now());
    return Number(res.lastInsertRowid);
  }

  listReports(limit = 50): { id: number; kind: string; title: string; periodStart: number; periodEnd: number; createdAt: number; model?: string }[] {
    return (this.db.prepare('SELECT id, kind, title, period_start, period_end, created_at, model FROM reports ORDER BY created_at DESC LIMIT ?').all(limit) as any[]).map((r) => ({
      id: Number(r.id),
      kind: String(r.kind),
      title: String(r.title),
      periodStart: Number(r.period_start),
      periodEnd: Number(r.period_end),
      createdAt: Number(r.created_at),
      ...(r.model ? { model: String(r.model) } : {}),
    }));
  }

  getReport(id: number): { id: number; kind: string; title: string; content: string; periodStart: number; periodEnd: number } | undefined {
    const r = this.db.prepare('SELECT * FROM reports WHERE id = ?').get(id) as any;
    return r ? { id: Number(r.id), kind: String(r.kind), title: String(r.title), content: String(r.content), periodStart: Number(r.period_start), periodEnd: Number(r.period_end) } : undefined;
  }

  close(): void {
    this.db.close();
  }
}
