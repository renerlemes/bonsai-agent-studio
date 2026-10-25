import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { Project } from '@agent-studio/contracts';
import { call, errorMessage, subscribe } from './api';
import { AppContext, type AppContextValue, type NavTarget, type PageId } from './app-context';
import { ErrorBanner } from './ui';
import { DashboardPage } from './pages/DashboardPage';
import { ProjectsPage } from './pages/ProjectsPage';
import { TasksPage } from './pages/TasksPage';
import { AgentsPage } from './pages/AgentsPage';
import { SkillsPage } from './pages/SkillsPage';
import { WorkflowsPage } from './pages/WorkflowsPage';
import { RunsPage } from './pages/RunsPage';
import { IntegrationsPage } from './pages/IntegrationsPage';
import { SettingsPage, applyTheme } from './pages/SettingsPage';

const NAV: { id: PageId; label: string; icon: string }[] = [
  { id: 'dashboard', label: 'Dashboard', icon: '◧' },
  { id: 'projects', label: 'Projetos', icon: '▤' },
  { id: 'tasks', label: 'Central de tarefas', icon: '☰' },
  { id: 'agents', label: 'Agentes', icon: '◉' },
  { id: 'skills', label: 'Skills', icon: '✦' },
  { id: 'workflows', label: 'Workflows', icon: '⇄' },
  { id: 'runs', label: 'Execuções', icon: '▶' },
  { id: 'integrations', label: 'Integrações', icon: '⧉' },
  { id: 'settings', label: 'Configurações', icon: '⚙' },
];

const PAGES: Record<PageId, () => ReactNode> = {
  dashboard: () => <DashboardPage />,
  projects: () => <ProjectsPage />,
  tasks: () => <TasksPage />,
  agents: () => <AgentsPage />,
  skills: () => <SkillsPage />,
  workflows: () => <WorkflowsPage />,
  runs: () => <RunsPage />,
  integrations: () => <IntegrationsPage />,
  settings: () => <SettingsPage />,
};

/** Projeto atual = o aberto mais recentemente (persistido em `projects.last_opened_at`). */
const pickCurrent = (projects: Project[]): Project | null =>
  projects.filter((p) => p.lastOpenedAt).sort((a, b) => (b.lastOpenedAt ?? '').localeCompare(a.lastOpenedAt ?? ''))[0] ?? null;

export function App() {
  const [projects, setProjects] = useState<Project[]>([]);
  const [currentId, setCurrentId] = useState<string | null>(null);
  const [target, setTarget] = useState<NavTarget>({ page: 'dashboard' });
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pendingApprovals, setPendingApprovals] = useState(0);

  const reloadProjects = useCallback(async () => {
    try {
      const list = await call('projects.list', {});
      setProjects(list);
      setCurrentId((prev) => (prev && list.some((p) => p.id === prev) ? prev : (pickCurrent(list)?.id ?? null)));
    } catch (err) {
      setError(errorMessage(err));
    }
  }, []);

  const refreshApprovals = useCallback(() => {
    call('approvals.pending', {}).then(
      (a) => setPendingApprovals(a.length),
      () => undefined,
    );
  }, []);

  useEffect(() => {
    call('settings.get', {}).then(
      (s) => applyTheme(s.theme),
      () => undefined,
    );
    void reloadProjects().finally(() => setReady(true));
    refreshApprovals();
    return subscribe('run.updated', refreshApprovals);
  }, [reloadProjects, refreshApprovals]);

  const selectProject = useCallback(async (id: string | null) => {
    if (!id) {
      setCurrentId(null);
      return;
    }
    try {
      const p = await call('projects.open', { id });
      setProjects((list) => list.map((x) => (x.id === p.id ? p : x)));
      setCurrentId(p.id);
    } catch (err) {
      setError(errorMessage(err));
    }
  }, []);

  const value = useMemo<AppContextValue>(
    () => ({
      projects,
      currentProject: projects.find((p) => p.id === currentId) ?? null,
      selectProject,
      reloadProjects,
      navigate: setTarget,
      target,
    }),
    [projects, currentId, selectProject, reloadProjects, target],
  );

  return (
    <AppContext.Provider value={value}>
      <div className="shell">
        <aside className="sidebar">
          <div className="brand">
            <span className="brand-mark">◆</span> Agent Studio
          </div>
          <label className="project-picker">
            <span className="field-label">Projeto atual</span>
            <select value={currentId ?? ''} onChange={(e) => void selectProject(e.target.value || null)} aria-label="Projeto atual">
              <option value="">— nenhum —</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
          <nav>
            {NAV.map((item) => (
              <button
                key={item.id}
                type="button"
                data-testid="nav-item"
                data-label={item.label}
                className={`nav-item ${target.page === item.id ? 'active' : ''}`}
                onClick={() => setTarget({ page: item.id })}
              >
                <span className="nav-icon" aria-hidden>
                  {item.icon}
                </span>
                <span>{item.label}</span>
                {item.id === 'runs' && pendingApprovals > 0 ? (
                  <span className="nav-count" title="Aprovações pendentes">
                    {pendingApprovals}
                  </span>
                ) : null}
              </button>
            ))}
          </nav>
        </aside>
        <main className="content">
          <ErrorBanner message={error} onClose={() => setError(null)} />
          {ready ? <div data-testid="app-ready" key={`${target.page}:${target.id ?? ''}`}>{PAGES[target.page]()}</div> : null}
        </main>
      </div>
    </AppContext.Provider>
  );
}
