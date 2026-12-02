import { Suspense, useEffect, useMemo, useState } from 'react';
import { Outlet, useLocation, useNavigate } from 'react-router-dom';
import { GlobalModals } from '@/components/global-modals';
import {
  TopbarSlotContext,
  useTopbarSlotState,
} from '@/components/topbar-slot-context';
import {
  Badge,
  BrandPlaceholder,
  Button,
  Icon,
  Input,
  MobileBackdrop,
  NavItemButton,
  SessionItemButton,
  Skeleton,
  Spinner,
  StatusDot,
  Tooltip,
  toast,
} from '@/components/ui';
import { setAuthToken } from '@/lib/api';
import { DEMO } from '@/lib/demo';
import { cn } from '@/lib/cn';
import { NAV_ITEMS, STAGE_LABEL, useAppStore } from '@/store/use-app-store';
import { useTaskStore } from '@/store/use-task-store';
import { PHASE_LABEL, STATUS_LABEL } from '@/lib/task-types';

function ViewFallback() {
  return (
    <div className="mx-auto max-w-[1080px] px-7 pt-6">
      <Skeleton className="mb-3 h-7 w-40" />
      <Skeleton className="h-44 w-full" />
    </div>
  );
}

function TokenGate() {
  const [tokenInput, setTokenInput] = useState('');

  const handleConnect = () => {
    if (!tokenInput.trim()) return;
    setAuthToken(tokenInput.trim());
  };

  return (
    <div className="mx-auto mt-[13vh] max-w-lg px-6 text-center animate-fade-in">
      <BrandPlaceholder variant="hero" />
      <h2 className="type-display-greeting mt-4 mb-2 text-text-primary">
        需要访问令牌
      </h2>
      <p className="text-[13.5px] text-text-secondary">
        请通过终端执行{' '}
        <Badge tone="accent" className="font-mono">
          crab web
        </Badge>{' '}
        打开，或在下方粘贴访问令牌（保存在{' '}
        <code className="font-mono">~/.crab/server.json</code>）：
      </p>
      <div className="mx-auto mt-5 flex max-w-sm items-center gap-2">
        <Input
          type="password"
          autoComplete="off"
          placeholder="粘贴访问令牌…"
          value={tokenInput}
          onChange={(e) => setTokenInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') handleConnect();
          }}
          className="flex-1 font-mono"
        />
        <Button
          variant="primary"
          disabled={!tokenInput.trim()}
          onClick={handleConnect}
        >
          连接
        </Button>
      </div>
    </div>
  );
}

/**
 * 对齐画板 03 · 应用壳层与空间布局架构（Sidebar 260px · Topbar 56px · react-router-dom Outlet）
 */
export function AppShell() {
  const location = useLocation();
  const navigate = useNavigate();

  const hasToken = useAppStore((s) => s.hasToken);
  const models = useAppStore((s) => s.models);
  const works = useAppStore((s) => s.works);
  const main = useAppStore((s) => s.main);
  const connected = useAppStore((s) => s.connected);
  const theme = useAppStore((s) => s.theme);
  const cycleTheme = useAppStore((s) => s.cycleTheme);
  const openPalette = useAppStore((s) => s.openPalette);
  const togglePalette = useAppStore((s) => s.togglePalette);
  const refreshModels = useAppStore((s) => s.refreshModels);
  const refreshMain = useAppStore((s) => s.refreshMain);
  const refreshWorks = useAppStore((s) => s.refreshWorks);
  const connectEvents = useAppStore((s) => s.connectEvents);
  const refreshMembers = useAppStore((s) => s.refreshMembers);

  const [mobileOpen, setMobileOpen] = useState(false);
  const tasks = useTaskStore((s) => s.tasks);
  const refreshTasks = useTaskStore((s) => s.refresh);
  const connectTasks = useTaskStore((s) => s.connect);
  useEffect(() => {
    if (!hasToken) return;
    void refreshTasks();
    return connectTasks();
  }, [hasToken, refreshTasks, connectTasks]);

  const slotState = useTopbarSlotState();
  const slotContextValue = useMemo(
    () => ({
      badgeHost: slotState.badgeHost,
      actionsHost: slotState.actionsHost,
      overrideTitle: slotState.overrideTitle,
      setOverrideTitle: slotState.setOverrideTitle,
    }),
    [
      slotState.badgeHost,
      slotState.actionsHost,
      slotState.overrideTitle,
      slotState.setOverrideTitle,
    ],
  );

  // 初始化：模型、主 Agent、进行中的工作；之后靠服务端事件流实时更新
  useEffect(() => {
    if (!hasToken) return;
    void Promise.all([refreshModels(), refreshMain(), refreshWorks(), refreshMembers()]).catch((err) => {
      toast(`连接本地服务失败：${err instanceof Error ? err.message : String(err)}`, 'err');
    });
    const disconnect = connectEvents();
    return disconnect;
  }, [hasToken, refreshModels, refreshMain, refreshWorks, refreshMembers, connectEvents]);

  // 全局快捷键：macOS 仅识别 ⌘（不劫持原生 Ctrl+N / Ctrl+K 光标编辑），非 macOS 识别 Ctrl
  useEffect(() => {
    const isMac = /mac|iphone|ipad|ipod/i.test(navigator.userAgent);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing) return;
      const mod = isMac
        ? e.metaKey && !e.ctrlKey && !e.altKey
        : e.ctrlKey && !e.metaKey && !e.altKey;
      if (!mod) return;
      const key = e.key.toLowerCase();
      if (key === 'k') {
        e.preventDefault();
        togglePalette();
      } else if (key === 'n') {
        e.preventDefault();
        navigate('/');
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [navigate, togglePalette]);

  const readyModels = models.filter((m) => m.ready);
  const workMatch = /^\/work\/([^/?#]+)/.exec(location.pathname);
  const activeWorkId = workMatch?.[1] ?? '';
  const activeTaskId = /^\/t\/([^/?#]+)/.exec(location.pathname)?.[1] ?? '';
  const isActive = (path: string) => (path === '/' ? location.pathname === '/' : location.pathname === path || location.pathname.startsWith(`${path}/`));
  const matchedNav = NAV_ITEMS.find((item) => isActive(item.path));
  const attentionCount = (main?.attention.works.length ?? 0) + (main?.attention.suggestions.length ?? 0);
  const displayTitle = !hasToken
    ? 'Crab'
    : (slotState.overrideTitle ?? matchedNav?.label ?? (activeWorkId ? '工作' : activeTaskId ? '任务' : '工作台'));

  const themeIcon =
    theme === 'dark' ? 'moon' : theme === 'light' ? 'sun' : 'monitor';
  const themeLabel =
    theme === 'dark' ? '深色模式' : theme === 'light' ? '浅色模式' : '跟随系统';

  const handleNav = (path: string) => {
    setMobileOpen(false);
    navigate(path);
  };

  return (
    <TopbarSlotContext value={slotContextValue}>
      <div className="relative grid h-screen w-screen grid-cols-1 overflow-hidden bg-bg-canvas min-[861px]:grid-cols-[var(--sidebar-w)_minmax(0,1fr)]">
        {mobileOpen && <MobileBackdrop onClose={() => setMobileOpen(false)} />}

        {/* 左侧导航栏 260px */}
        <aside
          className={cn(
            'z-40 flex h-screen w-[var(--sidebar-w)] flex-col overflow-hidden border-r border-border-subtle bg-bg-sidebar transition-transform duration-200 max-[860px]:fixed max-[860px]:inset-y-0 max-[860px]:left-0 max-[860px]:shadow-3',
            mobileOpen ? 'max-[860px]:translate-x-0' : 'max-[860px]:-translate-x-full',
          )}
        >
          <div className="app-drag flex items-center gap-2.5 px-3.5 pt-4 pb-2">
            <BrandPlaceholder variant="sidebar" />
            <div className="min-w-0">
              <div className="text-[14.5px] font-semibold tracking-tight text-text-primary">
                Crab
              </div>
              <div className="text-[11px] text-text-muted">你的 super agent</div>
            </div>
          </div>

          <nav className="flex flex-col gap-0.5 px-2.5 pt-2 pb-1">
            {NAV_ITEMS.map((item) => (
              <NavItemButton
                key={item.id}
                active={isActive(item.path) || (item.id === 'work' && Boolean(activeWorkId)) || (item.id === 'workbench' && Boolean(activeTaskId))}
                icon={<Icon name={item.icon} size={17} />}
                onClick={() => handleNav(item.path)}
              >
                <span className="flex-1">{item.label}</span>
                {item.id === 'main' && attentionCount > 0 && <Badge tone="warn">{attentionCount}</Badge>}
                {item.id === 'work' && works.some((w) => w.stage === 'working') && <Spinner />}
                {item.id === 'workbench' && tasks.some((t) => t.status === 'running' || t.status === 'queued') && <Spinner />}
              </NavItemButton>
            ))}
          </nav>

          <div className="px-4 pt-4 pb-1 text-[11px] font-semibold tracking-wider text-text-muted uppercase">
            最近任务
          </div>
          <div className="max-h-[42%] shrink-0 overflow-y-auto px-2.5 pb-2">
            {tasks.length === 0 ? (
              <div className="px-2.5 py-2 text-[12px] leading-relaxed text-text-muted">还没有。在工作台交给 Crab 一件事。</div>
            ) : (
              <div className="flex flex-col gap-0.5">
                {tasks.slice(0, 30).map((t) => (
                  <SessionItemButton
                    key={t.id}
                    active={t.id === activeTaskId}
                    titleText={t.title}
                    metaText={t.status === 'running' || t.status === 'queued' ? PHASE_LABEL[t.phase] : STATUS_LABEL[t.status]}
                    onClick={() => handleNav(`/t/${t.id}`)}
                  />
                ))}
              </div>
            )}
          </div>
          <div className="px-4 pt-2 pb-1 text-[11px] font-semibold tracking-wider text-text-muted uppercase">
            后台工作
          </div>
          <div className="flex-1 overflow-y-auto px-2.5 pb-2">
            {works.length === 0 ? (
              <div className="px-2.5 py-2 text-[12px] leading-relaxed text-text-muted">
                还没有。把耗时的事交给 Crab，它会在后台并行去做。
              </div>
            ) : (
              <div className="flex flex-col gap-0.5">
                {works.slice(0, 40).map((w) => (
                  <SessionItemButton
                    key={w.id}
                    active={w.id === activeWorkId}
                    titleText={w.title}
                    metaText={STAGE_LABEL[w.stage]}
                    onClick={() => handleNav(`/work/${w.id}`)}
                  />
                ))}
              </div>
            )}
          </div>

          <div className="flex h-[44px] items-center gap-2 border-t border-border-subtle px-3">
            <StatusDot tone={!connected ? 'err' : readyModels.length > 0 ? 'ok' : 'warn'} />
            <div
              className="min-w-0 flex-1 truncate text-[12px] text-text-secondary"
              title={readyModels.map((m) => m.id).join(', ')}
            >
              {!connected ? '与本地服务断开，重连中…' : readyModels.length > 0 ? `${readyModels.length} 个模型就绪` : '未配置模型'}
            </div>
            <Tooltip content={`切换主题（当前：${themeLabel}）`}>
              <Button
                variant="ghost"
                size="icon-sm"
                onClick={cycleTheme}
                aria-label="切换主题"
              >
                <Icon name={themeIcon} size={14} />
              </Button>
            </Tooltip>
            <Tooltip content="命令面板 ⌘K">
              <Button
                variant="ghost"
                size="icon-sm"
                onClick={openPalette}
                aria-label="命令面板"
              >
                <Icon name="command" size={14} />
              </Button>
            </Tooltip>
          </div>
        </aside>

        {/* 右侧主画布 */}
        <main className="relative flex h-screen min-w-0 flex-col bg-bg-canvas">
          <header className="app-drag flex h-[var(--topbar-h)] shrink-0 items-center gap-2.5 border-b border-border-subtle bg-bg-canvas/90 px-4 backdrop-blur-md">
            <div className="app-no-drag min-[861px]:hidden">
              <Button
                variant="ghost"
                size="icon"
                onClick={() => setMobileOpen((v) => !v)}
                aria-label="打开导航菜单"
              >
                <Icon name="menu" size={18} />
              </Button>
            </div>
            <div className="app-no-drag flex min-w-0 items-center gap-2">
              <h1 className="type-card-title m-0 truncate text-text-primary">
                {displayTitle}
              </h1>
              <div ref={slotState.setBadgeHost} className="flex items-center" />
            </div>
            {DEMO && (
              <a href="https://github.com/SteinsGatee/crab" target="_blank" rel="noreferrer" className="app-no-drag ml-2 hidden sm:block">
                <Badge tone="info">在线演示 · 数据为虚构，发消息体验完整流程</Badge>
              </a>
            )}
            <div
              ref={slotState.setActionsHost}
              className="app-no-drag ml-auto flex items-center gap-2"
            />
          </header>

          <div data-scroll-root className="relative min-h-0 flex-1 overflow-y-auto">
            {!hasToken ? (
              <TokenGate />
            ) : (
              <Suspense fallback={<ViewFallback />}>
                <Outlet />
              </Suspense>
            )}
          </div>
        </main>

        <GlobalModals />
      </div>
    </TopbarSlotContext>
  );
}
