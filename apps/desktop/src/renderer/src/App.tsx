import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Project, ProjectGroup } from '@agent-studio/contracts';
import { call, errorMessage, subscribe } from './api';
import { AppContext, type AppContextValue, type BoardView, type NavTarget, type PageId } from './app-context';
import { ProjectTree } from './components/ProjectTree';
import { ConfirmDialogHost, ErrorBanner } from './ui';
import { DashboardPage } from './pages/DashboardPage';
import { BoardPage } from './pages/BoardPage';
import { ChatPage } from './pages/ChatPage';
import { ProjectsPage } from './pages/ProjectsPage';
import { PluginsPage } from './pages/PluginsPage';
import { TasksPage } from './pages/TasksPage';
import { AssistantsPage } from './pages/AssistantsPage';
import { SettingsPage, applyTheme } from './pages/SettingsPage';
import { WelcomeScreen } from './components/WelcomeScreen';
import { greetingDate, greetingForHour } from './dashboard-greeting';
import { clearChat } from './chat-store';
import { FolderIcon } from './icons';

const NAV: { id: PageId; label: string; description: string }[] = [
  { id: 'board', label: 'Tarefas', description: 'Board e lista das tarefas deste projeto' },
  { id: 'chat', label: 'Chat', description: 'Chat deste projeto' },
  { id: 'runs', label: 'Execuções', description: 'Histórico e aprovações' },
  { id: 'plugins', label: 'Plugins', description: 'Agentes, integrações, MCP, skills e workflows deste projeto' },
  { id: 'projects', label: 'Configurações', description: 'Nome, pasta e opções deste projeto' },
];

/** Só entram no menu depois que um projeto é escolhido. */
const PROJECT_NAV = new Set<PageId>(['board', 'chat', 'tasks', 'integrations', 'agents', 'skills', 'mcp', 'plugins', 'workflows', 'runs', 'projects']);
const PLUGIN_PAGES = new Set<PageId>(['plugins', 'agents', 'skills', 'mcp', 'integrations', 'workflows']);

const PAGES: Record<PageId, () => ReactNode> = {
  dashboard: () => <DashboardPage />,
  board: () => <BoardPage />,
  chat: () => <ChatPage />,
  projects: () => <ProjectsPage />,
  tasks: () => <TasksPage />,
  agents: () => <PluginsPage />,
  skills: () => <PluginsPage />,
  mcp: () => <PluginsPage />,
  plugins: () => <PluginsPage />,
  workflows: () => <PluginsPage />,
  runs: () => <ProjectsPage />,
  assistants: () => <AssistantsPage />,
  integrations: () => <PluginsPage />,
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
  const [boardView, setBoardView] = useState<BoardView>('board');
  const [introOpen, setIntroOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const cornerRef = useRef<HTMLDivElement>(null);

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
    const settings = call('settings.get', {}).then(
      (s) => {
        applyTheme(s.theme, s.color);
        if (!s.introCompleted) setIntroOpen(true);
      },
      () => undefined,
    );
    void Promise.all([reloadProjects(), reloadGroups(), settings]).finally(() => setReady(true));
    refreshApprovals();
    return subscribe('run.updated', refreshApprovals);
  }, [reloadProjects, reloadGroups, refreshApprovals]);

  useEffect(() => {
    if (!menuOpen) return;
    const close = (event: MouseEvent) => {
      if (cornerRef.current?.contains(event.target as Node)) return;
      setMenuOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMenuOpen(false);
    };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', onKey);
    };
  }, [menuOpen]);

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

  const finishIntro = useCallback(() => {
    setIntroOpen(false);
    void call('settings.get', {})
      .then((current) => (current.introCompleted ? undefined : call('settings.save', { ...current, introCompleted: true })))
      .catch((err) => setError(errorMessage(err)));
  }, []);

  const navigate = useCallback((next: NavTarget) => {
    if (next.page === 'settings') setCurrentId(null);
    setTarget(next);
  }, []);

  const openDashboard = useCallback(() => {
    setMenuOpen(false);
    setCurrentId(null);
    setTarget({ page: 'dashboard' });
  }, []);

  const openSettings = useCallback(() => {
    setMenuOpen(false);
    navigate({ page: 'settings' });
  }, [navigate]);

  const openUsage = useCallback(() => {
    setMenuOpen(false);
    navigate({ page: 'settings', id: 'usage' });
  }, [navigate]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!event.ctrlKey || event.altKey || event.shiftKey || event.metaKey || event.repeat) return;
      const focused = event.target;
      if (focused instanceof HTMLElement && focused.closest('input, textarea, select, [contenteditable="true"]')) return;
      const home = event.code === 'Home';
      const settings = event.code === 'Comma';
      const usage = event.code === 'Slash' || event.key === '/';
      if (!home && !settings && !usage) return;
      event.preventDefault();
      if (introOpen) finishIntro();
      if (home) openDashboard();
      else if (settings) openSettings();
      else openUsage();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [finishIntro, introOpen, openDashboard, openSettings, openUsage]);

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
      boardView,
      setBoardView,
      pendingApprovals,
      openIntro: () => setIntroOpen(true),
    }),
    [projects, groups, currentId, selectProject, reloadProjects, reloadGroups, refreshApprovals, navigate, target, boardView, pendingApprovals],
  );

  const navItems = currentId ? NAV : [];
  const current = projects.find((project) => project.id === currentId) ?? null;
  const groupName = groups.find((group) => group.id === current?.groupId)?.name ?? 'Sem grupo';
  const projectTitle = current ? `${groupName} · ${current.name}` : '';
  const now = new Date();
  const greeting = greetingForHour(now.getHours());
  const greetingWhen = greetingDate(now);

  const appSettings = target.page === 'settings';
  const appMenu = (
    <div className="workspace-corner" ref={cornerRef}>
      <div className="theme-segment theme-segment-icons">
      <button
        type="button"
        className="workspace-corner-btn"
        data-testid="app-menu"
        aria-label="Configurações"
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        onClick={() => setMenuOpen((open) => !open)}
      >
        <DotsIcon />
      </button>
      </div>
      {menuOpen ? (
        <ul className="workspace-corner-menu" role="menu" aria-label="Configurações">
          <li className="workspace-corner-label" role="presentation">
            Visões
          </li>
          <li>
            <button
              type="button"
              role="menuitem"
              data-label="Dashboard"
              aria-keyshortcuts="Control+Home"
              onClick={openDashboard}
            >
              <DashboardIcon />
              <span>Dashboard</span>
              <span className="workspace-corner-shortcut">Ctrl+Home</span>
            </button>
          </li>
          <li>
            <button type="button" role="menuitem" data-label="Consumo" aria-keyshortcuts="Control+/" onClick={openUsage}>
              <UsageMenuIcon />
              <span>Consumo</span>
              <span className="workspace-corner-shortcut">Ctrl+/</span>
            </button>
          </li>
          <li className="workspace-corner-label" role="presentation">
            Aplicativo
          </li>
          <li>
            <button
              type="button"
              role="menuitem"
              data-label="Configurações"
              aria-keyshortcuts="Control+,"
              onClick={openSettings}
            >
              <SettingsIcon />
              <span>Configurações</span>
              <span className="workspace-corner-shortcut">Ctrl+,</span>
            </button>
          </li>
        </ul>
      ) : null}
    </div>
  );

  return (
    <AppContext.Provider value={value}>
      <ConfirmDialogHost />
      {introOpen ? (
        <WelcomeScreen
          onClose={() => {
            finishIntro();
            openDashboard();
          }}
          onSkip={() => {
            finishIntro();
            setCurrentId(null);
            setTarget({ page: 'dashboard' });
          }}
          onLicense={() => {
            finishIntro();
            navigate({ page: 'settings', id: 'about' });
          }}
        />
      ) : null}
      <div className={appSettings ? 'shell shell-settings' : 'shell'}>
        {appSettings ? null : (
        <aside className="sidebar">
          <ProjectTree />
        </aside>
        )}
        <div className="workspace">
          {appSettings ? null : (
          <header className="topbar">
            {projectTitle && current ? (
              <div className="topbar-heading">
                <span className="topbar-title" data-testid="project-title" title={projectTitle}>
                  {projectTitle}
                </span>
                <span className="topbar-path" title={current.path}>
                  <button
                    type="button"
                    className="topbar-path-open"
                    aria-label="Abrir pasta"
                    title="Abrir pasta"
                    onClick={() => {
                      void call('projects.openFolder', { id: current.id }).catch((err) => setError(errorMessage(err)));
                    }}
                  >
                    <FolderIcon />
                  </button>
                  <span className="topbar-path-text">{current.path}</span>
                </span>
              </div>
            ) : (
              <div className="dashboard-hello">
                <h1 data-testid="dashboard-greeting">{greeting}</h1>
                <p data-testid="dashboard-date">{greetingWhen}</p>
              </div>
            )}
            <div className="topbar-end">
              <nav className="topbar-icons theme-segment theme-segment-icons" aria-label="Dashboard">
                <button
                  type="button"
                  className={`top-icon ${target.page === 'dashboard' ? 'on' : ''}`}
                  aria-label="Dashboard. Visão geral, sem um projeto aberto"
                  aria-current={target.page === 'dashboard' ? 'page' : undefined}
                  onClick={openDashboard}
                >
                  <DashboardIcon />
                  <span className="top-icon-tip" aria-hidden="true">
                    <strong>Dashboard</strong>
                    <span>Visão geral, sem um projeto aberto</span>
                  </span>
                </button>
              </nav>
              {navItems.length === 0 ? null : (
              <nav className="topbar-icons theme-segment theme-segment-icons" aria-label="Projeto">
                {navItems.map((item) => {
                  const active = item.id === 'plugins' ? PLUGIN_PAGES.has(target.page) : item.id === 'board' ? target.page === 'board' || target.page === 'tasks' : target.page === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      data-testid="nav-item"
                      data-label={item.label}
                      className={`top-icon ${active ? 'on' : ''}`}
                      aria-label={`${item.label}. ${item.description}`}
                      aria-current={active ? 'page' : undefined}
                      onClick={() => {
                        if (item.id === 'chat' && currentId) clearChat(currentId);
                        setTarget(
                          item.id === 'board' || item.id === 'projects'
                            ? { page: item.id, id: currentId ?? undefined }
                            : { page: item.id },
                        );
                      }}
                    >
                      <NavIcon id={item.id} />
                      {item.id === 'runs' && pendingApprovals > 0 ? (
                        <span className="nav-count" title="Aprovações pendentes">
                          {pendingApprovals}
                        </span>
                      ) : null}
                      <span className="top-icon-tip" aria-hidden="true">
                        <strong>{item.label}</strong>
                        <span>{item.description}</span>
                      </span>
                    </button>
                  );
                })}
              </nav>
              )}
              {appMenu}
            </div>
          </header>
          )}
          <main className="content">
            <ErrorBanner message={error} onClose={() => setError(null)} />
            {ready ? (
              <div data-testid="app-ready" key={target.page === 'settings' || PLUGIN_PAGES.has(target.page) ? target.page === 'settings' ? 'settings' : 'plugins' : `${target.page}:${target.id ?? ''}`}>
                {PAGES[target.page]()}
              </div>
            ) : null}
          </main>
        </div>
      </div>
    </AppContext.Provider>
  );
}

function NavIcon({ id }: { id: PageId }) {
  if (id === 'board' || id === 'tasks') {
    return (
      <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
        <rect x="2" y="2.6" width="3.3" height="10.8" rx="0.7" fill="none" stroke="currentColor" strokeWidth="1.3" />
        <rect x="6.35" y="2.6" width="3.3" height="7.2" rx="0.7" fill="none" stroke="currentColor" strokeWidth="1.3" />
        <rect x="10.7" y="2.6" width="3.3" height="9" rx="0.7" fill="none" stroke="currentColor" strokeWidth="1.3" />
      </svg>
    );
  }
  if (id === 'integrations') {
    return (
      <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
        <path d="M5.2 3.2h5.6v3.1H5.2zM3 9.7h4.2v3.1H3zM8.8 9.7H13v3.1H8.8z" fill="none" stroke="currentColor" strokeWidth="1.3" />
        <path d="M8 6.3v3.4M5.1 9.7V8h5.8" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
      </svg>
    );
  }
  if (id === 'agents') {
    return (
      <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
        <circle cx="8" cy="5.2" r="2.2" fill="none" stroke="currentColor" strokeWidth="1.3" />
        <path d="M3.4 12.6c.8-2.1 2.4-3.1 4.6-3.1s3.8 1 4.6 3.1" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
      </svg>
    );
  }
  if (id === 'skills') {
    return (
      <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
        <path d="M4.2 2.4h5.2L12.6 5.6v8H4.2z" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
        <path d="M9.2 2.6v3.1h3.2M6 8.2h4.2M6 10.6h4.2" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }
  if (id === 'mcp' || id === 'plugins') {
    return (
      <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
        <path d="M5.2 2.4v2.2M10.8 2.4v2.2" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
        <path d="M3.6 4.6h8.8v2.6a4.4 4.4 0 0 1-8.8 0V4.6z" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
        <path d="M8 11.6v2" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
      </svg>
    );
  }
  if (id === 'workflows') {
    return (
      <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
        <circle cx="4" cy="4" r="1.6" fill="none" stroke="currentColor" strokeWidth="1.3" />
        <circle cx="12" cy="8" r="1.6" fill="none" stroke="currentColor" strokeWidth="1.3" />
        <circle cx="4" cy="12" r="1.6" fill="none" stroke="currentColor" strokeWidth="1.3" />
        <path d="M5.5 4.6 10.4 7.4M5.5 11.4 10.4 8.6" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
      </svg>
    );
  }
  if (id === 'chat') {
    return (
      <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
        <path d="M2.8 3.2h10.4a1 1 0 0 1 1 1v6.1a1 1 0 0 1-1 1H7.1L4.4 13.7v-2.3H2.8a1 1 0 0 1-1-1V4.2a1 1 0 0 1 1-1z" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
      </svg>
    );
  }
  if (id === 'runs') {
    return (
      <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
        <circle cx="8" cy="8" r="5.2" fill="none" stroke="currentColor" strokeWidth="1.3" />
        <path d="M6.8 5.6v4.8L11 8z" fill="currentColor" />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
      <path fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" />
      <circle cx="12" cy="12" r="3" fill="none" stroke="currentColor" strokeWidth="2" />
    </svg>
  );
}

function DotsIcon() {
  return (
    <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
      <circle cx="3.1" cy="8" r="1.15" fill="currentColor" />
      <circle cx="8" cy="8" r="1.15" fill="currentColor" />
      <circle cx="12.9" cy="8" r="1.15" fill="currentColor" />
    </svg>
  );
}

function UsageMenuIcon() {
  return (
    <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
      <path d="M2.4 13.2h11.2" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
      <path d="M4.2 13.2V9.1M8 13.2V6.2M11.8 13.2V3.6" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
    </svg>
  );
}

function DashboardIcon() {
  return (
    <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
      <rect x="2.2" y="2.2" width="5" height="5" rx="1" fill="none" stroke="currentColor" strokeWidth="1.3" />
      <rect x="8.8" y="2.2" width="5" height="5" rx="1" fill="none" stroke="currentColor" strokeWidth="1.3" />
      <rect x="2.2" y="8.8" width="5" height="5" rx="1" fill="none" stroke="currentColor" strokeWidth="1.3" />
      <rect x="8.8" y="8.8" width="5" height="5" rx="1" fill="none" stroke="currentColor" strokeWidth="1.3" />
    </svg>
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
