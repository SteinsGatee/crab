/**
 * 运行管理：Agent 运行与客户端连接解耦（关闭页面 / 切换会话不会中断任务）。
 * - 每次运行缓存事件，任意客户端可通过会话 id 重新附着并回放；
 * - 停止是显式动作（stop），而不是断开连接；
 * - 运行结束后保留 2 分钟供迟到的客户端读取结果。
 */
import type { AgentEvent } from './types.ts';

const MAX_EVENTS = 20_000;
const LINGER_MS = 120_000;

export class Run {
  sessionId: string | undefined;
  readonly startedAt = Date.now();
  readonly events: AgentEvent[] = [];
  readonly controller = new AbortController();
  done = false;
  title: string | undefined;
  private readonly subs = new Set<(e: AgentEvent | null) => void>();
  private readonly onSession: (run: Run) => void;

  constructor(onSession: (run: Run) => void) {
    this.onSession = onSession;
  }

  emit = (e: AgentEvent): void => {
    if (e.type === 'session' && !this.sessionId) {
      this.sessionId = e.sessionId;
      this.onSession(this);
    }
    // 流式文本合并缓存，避免长回答占用过多内存
    const last = this.events.at(-1);
    if (e.type === 'text' && last?.type === 'text' && last.agent === e.agent) last.delta += e.delta;
    else if (e.type === 'thinking' && last?.type === 'thinking' && last.agent === e.agent) last.delta += e.delta;
    else if (this.events.length < MAX_EVENTS) this.events.push({ ...e } as AgentEvent);
    for (const s of this.subs) s(e);
  };

  /** 订阅：先回放已有事件，再跟随；返回取消订阅函数。null 表示运行结束。 */
  subscribe(fn: (e: AgentEvent | null) => void, replay = true): () => void {
    if (replay) for (const e of this.events) fn(e);
    if (this.done) {
      fn(null);
      return () => undefined;
    }
    this.subs.add(fn);
    return () => this.subs.delete(fn);
  }

  finish(): void {
    this.done = true;
    for (const s of this.subs) s(null);
    this.subs.clear();
  }
}

export class RunManager {
  private readonly bySession = new Map<string, Run>();

  start(task: (run: Run) => Promise<unknown>): Run {
    const run = new Run((r) => {
      if (r.sessionId) this.bySession.set(r.sessionId, r);
    });
    void task(run)
      .catch((error: unknown) => {
        if (!run.controller.signal.aborted) run.emit({ type: 'error', message: error instanceof Error ? error.message : String(error) });
      })
      .finally(() => {
        if (run.controller.signal.aborted) run.emit({ type: 'error', message: '已停止' });
        run.finish();
        setTimeout(() => {
          if (run.sessionId && this.bySession.get(run.sessionId) === run) this.bySession.delete(run.sessionId);
        }, LINGER_MS).unref();
      });
    return run;
  }

  get(sessionId: string): Run | undefined {
    return this.bySession.get(sessionId);
  }

  active(): { sessionId: string; startedAt: number; title?: string }[] {
    return [...this.bySession.values()]
      .filter((r) => !r.done && r.sessionId)
      .map((r) => ({ sessionId: r.sessionId as string, startedAt: r.startedAt, ...(r.title ? { title: r.title } : {}) }));
  }

  stop(sessionId: string): boolean {
    const r = this.bySession.get(sessionId);
    if (!r || r.done) return false;
    r.controller.abort();
    return true;
  }
}
