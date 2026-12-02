/** 持久化：触发、评估决定、工单（SQLite，单文件 work.db）。引擎是唯一写入者。 */
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Decision, Notice, Ticket, Trigger } from './model.ts';

export class WorkStore {
  private readonly db: DatabaseSync;

  constructor(file: string) {
    if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS triggers (
        id TEXT PRIMARY KEY, source TEXT NOT NULL, external_id TEXT NOT NULL, thread TEXT NOT NULL,
        ts INTEGER NOT NULL, data TEXT NOT NULL, disposition TEXT, ticket_id TEXT, decision_id TEXT,
        UNIQUE(source, external_id)
      );
      CREATE INDEX IF NOT EXISTS triggers_thread ON triggers(thread, ts);
      CREATE INDEX IF NOT EXISTS triggers_ts ON triggers(ts);
      CREATE TABLE IF NOT EXISTS decisions (id TEXT PRIMARY KEY, thread TEXT NOT NULL, ts INTEGER NOT NULL, data TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS decisions_ts ON decisions(ts);
      CREATE TABLE IF NOT EXISTS tickets (id TEXT PRIMARY KEY, open INTEGER NOT NULL, updated_at INTEGER NOT NULL, data TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS tickets_open ON tickets(open, updated_at);
      CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS notices (id TEXT PRIMARY KEY, ts INTEGER NOT NULL, data TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS notices_ts ON notices(ts);
    `);
  }

  close(): void {
    this.db.close();
  }

  tx<T>(fn: () => T): T {
    this.db.exec('BEGIN');
    try {
      const r = fn();
      this.db.exec('COMMIT');
      return r;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  // —— 触发 ——
  /** 幂等写入：同一来源同一 externalId 只存一次 */
  insertTrigger(t: Trigger): boolean {
    const r = this.db
      .prepare('INSERT OR IGNORE INTO triggers (id, source, external_id, thread, ts, data) VALUES (?, ?, ?, ?, ?, ?)')
      .run(t.id, t.source, t.externalId, t.thread, t.ts, JSON.stringify(t));
    return Number(r.changes) > 0;
  }

  setDisposition(triggerId: string, disposition: string, ref: { ticketId?: string; decisionId?: string } = {}): void {
    this.db.prepare('UPDATE triggers SET disposition = ?, ticket_id = COALESCE(?, ticket_id), decision_id = COALESCE(?, decision_id) WHERE id = ?').run(disposition, ref.ticketId ?? null, ref.decisionId ?? null, triggerId);
  }

  trigger(id: string): (Trigger & { disposition?: string; ticketId?: string; decisionId?: string }) | undefined {
    const row = this.db.prepare('SELECT data, disposition, ticket_id, decision_id FROM triggers WHERE id = ?').get(id) as unknown as Row | undefined;
    return row ? hydrate(row) : undefined;
  }

  triggers(opts: { source?: string; thread?: string; since?: number; limit?: number; pending?: boolean } = {}): (Trigger & { disposition?: string; ticketId?: string; decisionId?: string })[] {
    const where: string[] = [];
    const args: (string | number)[] = [];
    if (opts.source) (where.push('source = ?'), args.push(opts.source));
    if (opts.thread) (where.push('thread = ?'), args.push(opts.thread));
    if (opts.since) (where.push('ts >= ?'), args.push(opts.since));
    if (opts.pending) where.push("disposition = 'queued'");
    const sql = `SELECT data, disposition, ticket_id, decision_id FROM triggers ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY ts ${opts.pending ? 'ASC' : 'DESC'} LIMIT ?`;
    args.push(opts.limit ?? 200);
    return (this.db.prepare(sql).all(...args) as unknown as Row[]).map(hydrate);
  }

  countTriggers(source: string, since: number): number {
    return Number((this.db.prepare('SELECT COUNT(*) AS n FROM triggers WHERE source = ? AND ts >= ?').get(source, since) as { n: number }).n);
  }

  // —— 决定 ——
  saveDecision(d: Decision): void {
    this.db.prepare('INSERT OR REPLACE INTO decisions (id, thread, ts, data) VALUES (?, ?, ?, ?)').run(d.id, d.thread, d.ts, JSON.stringify(d));
  }

  decision(id: string): Decision | undefined {
    const row = this.db.prepare('SELECT data FROM decisions WHERE id = ?').get(id) as { data: string } | undefined;
    return row ? (JSON.parse(row.data) as Decision) : undefined;
  }

  decisions(opts: { since?: number; limit?: number } = {}): Decision[] {
    return (this.db.prepare('SELECT data FROM decisions WHERE ts >= ? ORDER BY ts DESC LIMIT ?').all(opts.since ?? 0, opts.limit ?? 200) as { data: string }[]).map((r) => JSON.parse(r.data) as Decision);
  }

  // —— 工单 ——
  saveTicket(t: Ticket): void {
    t.updatedAt = Date.now();
    this.db.prepare('INSERT OR REPLACE INTO tickets (id, open, updated_at, data) VALUES (?, ?, ?, ?)').run(t.id, t.ended ? 0 : 1, t.updatedAt, JSON.stringify(t));
  }

  ticket(id: string): Ticket | undefined {
    const row = this.db.prepare('SELECT data FROM tickets WHERE id = ?').get(id) as { data: string } | undefined;
    return row ? (JSON.parse(row.data) as Ticket) : undefined;
  }

  tickets(opts: { open?: boolean; limit?: number } = {}): Ticket[] {
    const sql = opts.open === undefined ? 'SELECT data FROM tickets ORDER BY updated_at DESC LIMIT ?' : 'SELECT data FROM tickets WHERE open = ? ORDER BY updated_at DESC LIMIT ?';
    const args = opts.open === undefined ? [opts.limit ?? 200] : [opts.open ? 1 : 0, opts.limit ?? 200];
    return (this.db.prepare(sql).all(...args) as { data: string }[]).map((r) => JSON.parse(r.data) as Ticket);
  }

  // —— 通知 ——
  addNotice(n: Notice): void {
    this.db.prepare('INSERT OR REPLACE INTO notices (id, ts, data) VALUES (?, ?, ?)').run(n.id, n.ts, JSON.stringify(n));
  }

  notices(opts: { since?: number; before?: number; limit?: number } = {}): Notice[] {
    const rows = this.db.prepare('SELECT data FROM notices WHERE ts > ? AND ts < ? ORDER BY ts DESC LIMIT ?').all(opts.since ?? 0, opts.before ?? Number.MAX_SAFE_INTEGER, opts.limit ?? 200) as { data: string }[];
    return rows.map((r) => JSON.parse(r.data) as Notice).reverse();
  }

  // —— 键值（来源读取位置、主 Agent 状态等） ——
  get(key: string): string | undefined {
    return (this.db.prepare('SELECT value FROM kv WHERE key = ?').get(key) as { value: string } | undefined)?.value;
  }

  set(key: string, value: string): void {
    this.db.prepare('INSERT OR REPLACE INTO kv (key, value) VALUES (?, ?)').run(key, value);
  }
}

interface Row {
  data: string;
  disposition: string | null;
  ticket_id: string | null;
  decision_id: string | null;
}

function hydrate(r: Row): Trigger & { disposition?: string; ticketId?: string; decisionId?: string } {
  return {
    ...(JSON.parse(r.data) as Trigger),
    ...(r.disposition ? { disposition: r.disposition } : {}),
    ...(r.ticket_id ? { ticketId: r.ticket_id } : {}),
    ...(r.decision_id ? { decisionId: r.decision_id } : {}),
  };
}
