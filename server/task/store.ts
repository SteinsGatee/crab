/**
 * task.db：任务快照（JSON）+ 只追加的执行事件。事件是执行记录的唯一来源：
 * 界面时间线、失败定位、复盘、回放复现都从事件读。
 */
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Task, TaskEvent, TaskEventType } from './model.ts';

const SCHEMA = `
PRAGMA journal_mode = WAL;
CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY,
  status TEXT NOT NULL,
  skill TEXT,
  skill_version INTEGER,
  data TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tasks_created ON tasks(created_at);
CREATE TABLE IF NOT EXISTS task_events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id TEXT NOT NULL,
  ts INTEGER NOT NULL,
  type TEXT NOT NULL,
  data TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_task_events ON task_events(task_id, seq);
`;

export class TaskStore {
  readonly db: DatabaseSync;

  constructor(file: string) {
    if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec(SCHEMA);
  }

  save(t: Task): void {
    t.updatedAt = Date.now();
    this.db
      .prepare('INSERT INTO tasks(id, status, skill, skill_version, data, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET status = excluded.status, skill = excluded.skill, skill_version = excluded.skill_version, data = excluded.data, updated_at = excluded.updated_at')
      .run(t.id, t.status, t.skill ?? null, t.skillVersion ?? null, JSON.stringify(t), t.createdAt, t.updatedAt);
  }

  get(id: string): Task | undefined {
    const r = this.db.prepare('SELECT data FROM tasks WHERE id = ?').get(id) as any;
    return r ? (JSON.parse(String(r.data)) as Task) : undefined;
  }

  list(limit = 100): Task[] {
    return (this.db.prepare('SELECT data FROM tasks ORDER BY created_at DESC LIMIT ?').all(limit) as any[]).map((r) => JSON.parse(String(r.data)) as Task);
  }

  all(since = 0): Task[] {
    return (this.db.prepare('SELECT data FROM tasks WHERE created_at >= ? ORDER BY created_at').all(since) as any[]).map((r) => JSON.parse(String(r.data)) as Task);
  }

  bySkill(skill: string, version?: number): Task[] {
    const rows = version === undefined
      ? this.db.prepare("SELECT data FROM tasks WHERE skill = ? AND status IN ('done', 'failed') ORDER BY created_at").all(skill)
      : this.db.prepare("SELECT data FROM tasks WHERE skill = ? AND skill_version = ? AND status IN ('done', 'failed') ORDER BY created_at").all(skill, version);
    return (rows as any[]).map((r) => JSON.parse(String(r.data)) as Task);
  }

  remove(id: string): boolean {
    this.db.prepare('DELETE FROM task_events WHERE task_id = ?').run(id);
    return Number(this.db.prepare('DELETE FROM tasks WHERE id = ?').run(id).changes) > 0;
  }

  event(taskId: string, type: TaskEventType, data: Record<string, unknown>): TaskEvent {
    const ts = Date.now();
    const r = this.db.prepare('INSERT INTO task_events(task_id, ts, type, data) VALUES (?, ?, ?, ?)').run(taskId, ts, type, JSON.stringify(data));
    return { seq: Number(r.lastInsertRowid), taskId, ts, type, data };
  }

  events(taskId: string, after = 0): TaskEvent[] {
    return (this.db.prepare('SELECT * FROM task_events WHERE task_id = ? AND seq > ? ORDER BY seq').all(taskId, after) as any[]).map((r) => ({
      seq: Number(r.seq),
      taskId: String(r.task_id),
      ts: Number(r.ts),
      type: r.type as TaskEventType,
      data: JSON.parse(String(r.data)),
    }));
  }

  close(): void {
    this.db.close();
  }
}
