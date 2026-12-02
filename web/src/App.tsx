import { lazy } from 'react';
import { HashRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AppShell } from '@/components/app-shell';
import { ToastHost, TooltipProvider } from '@/components/ui';
import { WorkbenchHome } from '@/views/workbench/home-view';

const TaskView = lazy(() => import('@/views/workbench/task-view').then((m) => ({ default: m.TaskView })));
const MemoryView = lazy(() => import('@/views/workbench/memory-view').then((m) => ({ default: m.MemoryView })));
const SkillsView = lazy(() => import('@/views/workbench/skills-view').then((m) => ({ default: m.SkillsView })));
const ImproveView = lazy(() => import('@/views/workbench/improve-view').then((m) => ({ default: m.ImproveView })));
const MainView = lazy(() => import('@/views/main-view').then((m) => ({ default: m.MainView })));
const WorkView = lazy(() => import('@/views/work-view').then((m) => ({ default: m.WorkView })));
const TeamView = lazy(() => import('@/views/team-view').then((m) => ({ default: m.TeamView })));
const SourcesView = lazy(() => import('@/views/sources-view').then((m) => ({ default: m.SourcesView })));
const SettingsView = lazy(() => import('@/views/settings-view').then((m) => ({ default: m.SettingsView })));

/** v0.6：工作台（任务闭环）· 记忆 · 技能 · 改进；对话 / 工作 / 团队 / 来源 / 设置保留 */
export default function App() {
  return (
    <TooltipProvider>
      <ToastHost>
        <HashRouter>
          <Routes>
            <Route element={<AppShell />}>
              <Route index element={<WorkbenchHome />} />
              <Route path="t/:id" element={<TaskView />} />
              <Route path="memory" element={<MemoryView />} />
              <Route path="skills" element={<SkillsView />} />
              <Route path="skills/:name" element={<SkillsView />} />
              <Route path="improve" element={<ImproveView />} />
              <Route path="chat" element={<MainView />} />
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
