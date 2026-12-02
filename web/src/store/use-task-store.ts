import { create } from 'zustand';
import { get, hasAuthToken, stream } from '@/lib/api';
import type { TaskSummary } from '@/lib/task-types';

/** 工作台任务列表：首屏拉取，之后靠 /api/task-events 实时更新（断线指数退避重连） */
interface TaskStoreState {
  tasks: TaskSummary[];
  loaded: boolean;
  refresh: () => Promise<void>;
  connect: () => () => void;
}

export const useTaskStore = create<TaskStoreState>((set, getState) => ({
  tasks: [],
  loaded: false,
  refresh: async () => {
    if (!hasAuthToken()) return;
    try {
      set({ tasks: await get<TaskSummary[]>('/api/tasks?limit=100'), loaded: true });
    } catch {
      set({ loaded: true });
    }
  },
  connect: () => {
    let stopped = false;
    let handle: { abort: () => void } | null = null;
    const onEvent = (name: string, data: unknown) => {
      if (name !== 'task') return;
      const t = data as TaskSummary;
      set((s) => ({ tasks: [t, ...s.tasks.filter((x) => x.id !== t.id)].sort((a, b) => b.createdAt - a.createdAt) }));
    };
    const loop = async () => {
      let delay = 1000;
      while (!stopped) {
        try {
          const h = stream('/api/task-events', undefined, onEvent);
          handle = h;
          delay = 1000;
          await h.done;
        } catch {
          // 断开后重连
        }
        if (stopped) break;
        await new Promise((r) => setTimeout(r, delay));
        delay = Math.min(delay * 2, 15_000);
        void getState().refresh();
      }
    };
    void loop();
    return () => {
      stopped = true;
      handle?.abort();
    };
  },
}));
