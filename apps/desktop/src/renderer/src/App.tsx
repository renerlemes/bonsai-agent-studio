import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { Project, ProjectGroup } from '@agent-studio/contracts';
import { call, errorMessage, subscribe } from './api';
import { AppContext, type AppContextValue, type BoardView, type NavTarget, type PageId } from './app-context';
import { ProjectTree } from './components/ProjectTree';
import { ConfirmDialogHost, ErrorBanner } from './ui';
import { DashboardPage } from './pages/DashboardPage';
import { BoardPage } from './pages/BoardPage';
import { ProjectsPage } from './pages/ProjectsPage';
import { TasksPage } from './pages/TasksPage';
import { AssistantsPage } from './pages/AssistantsPage';
import { SettingsPage, applyTheme } from './pages/SettingsPage';

const NAV: { id: PageId; label: string }[] = [
  { id: 'board', label: 'Board' },
  { id: 'tasks', label: 'Tarefas' },
  { id: 'integrations', label: 'Integrações' },
  { id: 'agents', label: 'Agentes' },
  { id: 'skills', label: 'Skills' },
  { id: 'mcp', label: 'MCP' },
  { id: 'workflows', label: 'Workflows' },
  { id: 'runs', label: 'Execuções' },
  { id: 'projects', label: 'Configurações' },
];

/** Só entram no menu depois que um projeto é escolhido. */
const PROJECT_NAV = new Set<PageId>(['board', 'tasks', 'integrations', 'agents', 'skills', 'mcp', 'workflows', 'runs']);

const PAGES: Record<PageId, () => ReactNode> = {
  dashboard: () => <DashboardPage />,
  board: () => <BoardPage />,
  projects: () => <ProjectsPage />,
  tasks: () => <TasksPage />,
  agents: () => <ProjectsPage />,
  skills: () => <ProjectsPage />,
  mcp: () => <ProjectsPage />,
  workflows: () => <ProjectsPage />,
  runs: () => <ProjectsPage />,
  assistants: () => <AssistantsPage />,
  integrations: () => <ProjectsPage />,
  settings: () => <SettingsPage />,
};

export function App() {
  const [projects, setProjects] = useState<Project[]>([]);
  const [groups, setGroups] = useState<ProjectGroup[]>([]);
  const [currentId, setCurrentId] = useState<string | null>(null);
  const [target, setTarget] = useState<NavTarget>({ page: 'dashboard' });
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pendingApprovals, setPendingApprovals] = useState(0);
  const [showProjectTopMenu, setShowProjectTopMenu] = useState(false);
  const [boardView, setBoardView] = useState<BoardView>('board');
  const [appVersion, setAppVersion] = useState<string | null>(null);

  const reloadProjects = useCallback(async () => {
    try {
      const list = await call('projects.list', {});
      setProjects(list);
      setCurrentId((prev) => (prev && list.some((p) => p.id === prev) ? prev : null));
    } catch (err) {
      setError(errorMessage(err));
    }
  }, []);

  const reloadGroups = useCallback(async () => {
    try {
      setGroups(await call('groups.list', {}));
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
      (s) => {
        applyTheme(s.theme);
        setShowProjectTopMenu(s.showProjectTopMenu);
      },
      () => undefined,
    );
    call('app.info', {}).then(
      (info) => setAppVersion(info.version),
      () => undefined,
    );
    void Promise.all([reloadProjects(), reloadGroups()]).finally(() => setReady(true));
    refreshApprovals();
    return subscribe('run.updated', refreshApprovals);
  }, [reloadProjects, reloadGroups, refreshApprovals]);

  useEffect(() => {
    if (currentId) return;
    setTarget((current) => (PROJECT_NAV.has(current.page) ? { page: 'dashboard' } : current));
  }, [currentId]);

  // O teste de fumaça cria o projeto pelo IPC com a tela já aberta. O evento só atualiza a lista.
  useEffect(() => {
    const reload = () => {
      void reloadProjects();
    };
    window.addEventListener('agent-studio:reload-projects', reload);
    return () => window.removeEventListener('agent-studio:reload-projects', reload);
  }, [reloadProjects]);

  const navigate = useCallback((next: NavTarget) => {
    if (next.page === 'settings') setCurrentId(null);
    setTarget(next);
  }, []);

  const selectProject = useCallback(async (id: string | null) => {
    if (!id) {
      setCurrentId(null);
      return;
    }
    setCurrentId(id);
    try {
      const p = await call('projects.open', { id });
      setProjects((list) => list.map((x) => (x.id === p.id ? p : x)));
      setCurrentId(p.id);
    } catch (err) {
      setCurrentId((current) => (current === id ? null : current));
      setError(errorMessage(err));
    }
  }, []);

  const value = useMemo<AppContextValue>(
    () => ({
      projects,
      groups,
      currentProject: projects.find((p) => p.id === currentId) ?? null,
      selectProject,
      reloadProjects,
      reloadGroups,
      refreshApprovals,
      navigate,
      target,
      showProjectTopMenu,
      setShowProjectTopMenu,
      boardView,
      setBoardView,
      pendingApprovals,
    }),
    [projects, groups, currentId, selectProject, reloadProjects, reloadGroups, refreshApprovals, navigate, target, showProjectTopMenu, boardView, pendingApprovals],
  );

  const current = projects.find((project) => project.id === currentId) ?? null;
  const groupName = groups.find((group) => group.id === current?.groupId)?.name ?? 'Sem grupo';
  const projectTitle = current ? `${groupName} · ${current.name}` : '';
  const navItems = currentId && showProjectTopMenu ? NAV : [];

  return (
    <AppContext.Provider value={value}>
      <ConfirmDialogHost />
      <div className="shell">
        <aside className="sidebar">
          <button
            type="button"
            className="brand"
            title="Voltar ao início"
            onClick={() => {
              setCurrentId(null);
              setTarget({ page: 'dashboard' });
            }}
          >
            <span className="brand-mark">◆</span> Agent Studio
          </button>
          <ProjectTree />
        </aside>
        <div className="workspace">
          <header className="topbar">
            {navItems.map((item) => (
              <span key={item.id} className="topbar-slot">
                <button
                  type="button"
                  data-testid="nav-item"
                  data-label={item.label}
                  className={`top-tab ${target.page === item.id ? 'active' : ''}`}
                  onClick={() =>
                    setTarget(
                      item.id === 'board' || item.id === 'projects'
                        ? { page: item.id, id: currentId ?? undefined }
                        : { page: item.id },
                    )
                  }
                >
                  {item.label}
                  {item.id === 'runs' && pendingApprovals > 0 ? (
                    <span className="nav-count" title="Aprovações pendentes">
                      {pendingApprovals}
                    </span>
                  ) : null}
                </button>
              </span>
            ))}
            {target.page === 'settings' ? (
              <span className="topbar-project" data-testid="app-settings-title">
                Configurações do Aplicativo
              </span>
            ) : currentId && !showProjectTopMenu ? (
              <span className="topbar-project" data-testid="project-title" title={projectTitle}>
                {projectTitle}
              </span>
            ) : null}
          </header>
          <main className="content">
            <ErrorBanner message={error} onClose={() => setError(null)} />
            {ready ? (
              <div data-testid="app-ready" key={target.page === 'settings' ? 'settings' : `${target.page}:${target.id ?? ''}`}>
                {PAGES[target.page]()}
              </div>
            ) : null}
          </main>
        </div>
        <footer className="status-bar" aria-label="Barra de status">
          <StatusButton
            active={target.page === 'settings'}
            testId="status-settings"
            label="Configurações"
            title="Configurações"
            onClick={() => navigate({ page: 'settings' })}
          >
            <SettingsIcon />
          </StatusButton>
          {appVersion ? (
            <>
              <span className="status-sep" data-testid="status-sep" aria-hidden />
              <span className="status-version" data-testid="status-version">
                {appVersion.startsWith('v') ? appVersion : `v${appVersion}`}
              </span>
            </>
          ) : null}
        </footer>
      </div>
    </AppContext.Provider>
  );
}

function StatusButton({
  active,
  testId,
  label,
  title,
  onClick,
  children,
}: {
  active: boolean;
  testId: string;
  label: string;
  title: string;
  onClick(): void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      className={`status-icon${active ? ' active' : ''}`}
      data-testid={testId}
      aria-label={label}
      title={title}
      aria-current={active ? 'page' : undefined}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

function SettingsIcon() {
  return (
    <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true">
      <path
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"
      />
      <circle cx="12" cy="12" r="3" fill="none" stroke="currentColor" strokeWidth="2" />
    </svg>
  );
}
