import { lazy } from 'react';
import { HashRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AppShell } from '@/components/app-shell';
import { ToastHost, TooltipProvider } from '@/components/ui';
import { MainView } from '@/views/main-view';

const WorkView = lazy(() => import('@/views/work-view').then((m) => ({ default: m.WorkView })));
const TeamView = lazy(() => import('@/views/team-view').then((m) => ({ default: m.TeamView })));
const SourcesView = lazy(() => import('@/views/sources-view').then((m) => ({ default: m.SourcesView })));
const SettingsView = lazy(() => import('@/views/settings-view').then((m) => ({ default: m.SettingsView })));

/** v0.5：对话 · 工作 · 团队 · 来源 · 设置 */
export default function App() {
  return (
    <TooltipProvider>
      <ToastHost>
        <HashRouter>
          <Routes>
            <Route element={<AppShell />}>
              <Route index element={<MainView />} />
              <Route path="work" element={<WorkView />} />
              <Route path="work/:id" element={<WorkView />} />
              <Route path="team" element={<TeamView />} />
              <Route path="sources" element={<SourcesView />} />
              <Route path="settings" element={<SettingsView />} />
              <Route path="*" element={<Navigate to="/" replace />} />
            </Route>
          </Routes>
        </HashRouter>
      </ToastHost>
    </TooltipProvider>
  );
}
