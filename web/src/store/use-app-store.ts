import { create } from 'zustand';
import { get, hasAuthToken, stream, subscribeAuthToken } from '@/lib/api';
import { toast } from '@/lib/toast';
import type { MainInfo, Member, ModelInfo, NavId, Notice, ServerWorkEvent, ThemeMode, WorkView } from '@/types';

/** v0.4：你只面对一个 Crab。四个入口：对话、工作、来源、设置 */
export const NAV_ITEMS: { id: NavId; path: string; label: string; icon: string }[] = [
  { id: 'workbench', path: '/', label: '工作台', icon: 'workbench' },
  { id: 'memory', path: '/memory', label: '记忆', icon: 'memory' },
  { id: 'skills', path: '/skills', label: '技能', icon: 'layers' },
  { id: 'improve', path: '/improve', label: '改进', icon: 'trend' },
  { id: 'main', path: '/chat', label: '对话', icon: 'chat' },
  { id: 'work', path: '/work', label: '工作', icon: 'bolt' },
  { id: 'team', path: '/team', label: '团队', icon: 'team' },
  { id: 'sources', path: '/sources', label: '来源', icon: 'plug' },
  { id: 'settings', path: '/settings', label: '设置', icon: 'settings' },
];

export const STAGE_LABEL: Record<WorkView['stage'], string> = {
  answer: '等你回答',
  review: '待你验收',
  blocked: '受阻',
  failed: '失败',
  queued: '排队中',
  working: '进行中',
  idle: '等待新消息',
  ended: '已结束',
};

export const NEEDS_YOU = new Set<WorkView['stage']>(['answer', 'review', 'blocked', 'failed']);

export function stageTone(stage: WorkView['stage']): 'ok' | 'warn' | 'err' | 'muted' {
  if (stage === 'answer' || stage === 'review') return 'warn';
  if (stage === 'blocked' || stage === 'failed') return 'err';
  if (stage === 'working' || stage === 'queued') return 'ok';
  return 'muted';
}

function readStoredTheme(): ThemeMode {
  try {
    const v = localStorage.getItem('crab.theme');
    if (v === 'light' || v === 'dark' || v === 'auto') return v;
  } catch {
    // ignore
  }
  return 'auto';
}

function applyDomTheme(mode: ThemeMode, persist = false): void {
  if (typeof document === 'undefined') return;
  if (mode === 'light' || mode === 'dark') document.documentElement.dataset.theme = mode;
  else delete document.documentElement.dataset.theme;
  if (persist) {
    try {
      localStorage.setItem('crab.theme', mode);
    } catch {
      // ignore
    }
  }
}

const initialTheme = readStoredTheme();
applyDomTheme(initialTheme, false);

type NoticeListener = (n: Notice) => void;
const noticeListeners = new Set<NoticeListener>();

/** 对话页订阅实时通知（飞书请求、派出工作、工作汇报…） */
export function onNotice(fn: NoticeListener): () => void {
  noticeListeners.add(fn);
  return () => noticeListeners.delete(fn);
}

export interface AppStoreState {
  hasToken: boolean;
  connected: boolean;
  models: ModelInfo[];
  defaultModel: string;
  theme: ThemeMode;
  paletteOpen: boolean;
  main: MainInfo | null;
  /** 未结束的工作（侧栏与对话卡片的实时状态） */
  works: WorkView[];
  /** 工作 id → 最新视图（含已结束），供对话里的卡片显示实时状态 */
  workIndex: Record<string, WorkView>;
  /** 团队成员 */
  members: Member[];
  refreshMembers: () => Promise<void>;

  setTheme: (mode: ThemeMode) => void;
  cycleTheme: () => void;
  setPaletteOpen: (open: boolean) => void;
  togglePalette: () => void;
  openPalette: () => void;
  refreshModels: () => Promise<void>;
  refreshMain: () => Promise<void>;
  refreshWorks: () => Promise<void>;
  connectEvents: () => () => void;
}

let mainTimer = 0;

export const useAppStore = create<AppStoreState>((set, getState) => ({
  hasToken: hasAuthToken(),
  connected: false,
  models: [],
  defaultModel: '',
  theme: initialTheme,
  paletteOpen: false,
  main: null,
  works: [],
  workIndex: {},
  members: [],
  refreshMembers: async () => {
    if (!getState().hasToken) return;
    try {
      set({ members: await get<Member[]>('/api/agents') });
    } catch {
      // ignore
    }
  },

  setTheme: (theme) => {
    applyDomTheme(theme, true);
    set({ theme });
  },
  cycleTheme: () => {
    const cur = getState().theme;
    const next: ThemeMode = cur === 'auto' ? 'dark' : cur === 'dark' ? 'light' : 'auto';
    applyDomTheme(next, true);
    set({ theme: next });
    toast(`主题：${{ auto: '跟随系统', dark: '深色', light: '浅色' }[next]}`);
  },
  setPaletteOpen: (paletteOpen) => set({ paletteOpen }),
  togglePalette: () => set((s) => ({ paletteOpen: !s.paletteOpen })),
  openPalette: () => set({ paletteOpen: true }),

  refreshModels: async () => {
    if (!getState().hasToken) return;
    const m = await get<{ models: ModelInfo[]; defaultModel: string }>('/api/models');
    set({ models: m.models, defaultModel: m.defaultModel });
  },
  refreshMain: async () => {
    if (!getState().hasToken) return;
    try {
      set({ main: await get<MainInfo>('/api/main') });
    } catch {
      // 轮询失败忽略
    }
  },
  refreshWorks: async () => {
    if (!getState().hasToken) return;
    try {
      const works = await get<WorkView[]>('/api/work?filter=open');
      set((s) => ({ works, workIndex: { ...s.workIndex, ...Object.fromEntries(works.map((w) => [w.id, w])) } }));
    } catch {
      // ignore
    }
  },

  /** 订阅服务端事件流；断线自动重连 */
  connectEvents: () => {
    let stopped = false;
    let handle: { abort: () => void } | null = null;
    const scheduleMain = () => {
      window.clearTimeout(mainTimer);
      mainTimer = window.setTimeout(() => void getState().refreshMain(), 150);
    };
    const onEvent = (name: string, data: unknown) => {
      if (name !== 'event') return;
      const e = data as ServerWorkEvent;
      if (e.type === 'work') {
        set((s) => {
          const others = s.works.filter((w) => w.id !== e.work.id);
          return {
            works: e.work.stage === 'ended' ? others : [e.work, ...others].sort((a, b) => b.updatedAt - a.updatedAt),
            workIndex: { ...s.workIndex, [e.work.id]: e.work },
          };
        });
        scheduleMain();
      } else if (e.type === 'notice') {
        for (const fn of noticeListeners) fn(e.notice);
        scheduleMain();
      } else if (e.type === 'main') {
        set((s) => ({ main: s.main ? { ...s.main, running: e.state.running, sessionId: e.state.sessionId ?? s.main.sessionId } : s.main }));
        scheduleMain();
      }
    };
    const loop = async () => {
      let delay = 1000;
      while (!stopped) {
        try {
          const h = stream('/api/events', undefined, onEvent);
          handle = h;
          set({ connected: true });
          delay = 1000;
          await h.done;
        } catch {
          // 断开
        }
        set({ connected: false });
        if (stopped) break;
        await new Promise((r) => setTimeout(r, delay));
        delay = Math.min(delay * 2, 15_000);
        void getState().refreshMain();
        void getState().refreshWorks();
      }
    };
    void loop();
    return () => {
      stopped = true;
      handle?.abort();
    };
  },
}));

subscribeAuthToken((has) => {
  useAppStore.setState({ hasToken: has });
});

/** 成员的显示信息（名字、头像）；成员列表还没加载时退回到 name */
export function useMember(name: string | undefined): { title: string; avatar: string } {
  const m = useAppStore((s) => s.members.find((x) => x.name === name));
  return { title: m?.title ?? name ?? '', avatar: m?.avatar ?? '🤖' };
}
