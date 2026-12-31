import { useEffect, useState, type ReactNode } from 'react';
import type { AppInfo, GlobalSettings, UpdateStatus } from '@bonsai-agent-studio/contracts';
import { call, errorMessage, subscribe } from '../api';
import { useApp } from '../app-context';
import { useAction, useAsync } from '../hooks';
import { AgentsPage } from './AgentsPage';
import { AssistantsPage } from './AssistantsPage';
import { AppsPage } from './AppsPage';
import { SkillsPage } from './SkillsPage';
import { McpPage } from './McpPage';
import { AppIntegrationsSection } from './IntegrationsPage';
import { UsagePage } from './UsagePage';
import { ErrorBanner, ExportIcon, ImportIcon, Loading, PageHeader, confirmAction } from '../ui';

const lines = (s: string): string[] =>
  s
    .split(/\r?\n|,/)
    .map((x) => x.trim())
    .filter(Boolean);

let stopWatchingSystemTheme = (): void => {};

/** Aplica o tema e a cor na janela. `system` acompanha `prefers-color-scheme` e reage quando o sistema muda. */
export const applyTheme = (theme: GlobalSettings['theme'], color: GlobalSettings['color'] = 'gray'): void => {
  stopWatchingSystemTheme();
  stopWatchingSystemTheme = () => {};
  document.documentElement.dataset.color = color;
  const media = window.matchMedia('(prefers-color-scheme: dark)');
  const paint = (): void => {
    document.documentElement.dataset.theme = theme === 'system' ? (media.matches ? 'dark' : 'light') : theme;
  };
  paint();
  if (theme !== 'system') return;
  media.addEventListener('change', paint);
  stopWatchingSystemTheme = () => media.removeEventListener('change', paint);
};

type SettingsSection = 'appearance' | 'security' | 'assistants' | 'about' | 'database' | 'integrations' | 'agents' | 'skills' | 'mcp' | 'apps' | 'chat' | 'usage';

const SETTINGS_SECTIONS: readonly SettingsSection[] = ['appearance', 'security', 'assistants', 'about', 'database', 'integrations', 'agents', 'skills', 'mcp', 'apps', 'chat', 'usage'];

function settingsSection(id: string | undefined): SettingsSection {
  return SETTINGS_SECTIONS.find((section) => section === id) ?? 'about';
}

const SYSTEM_SECTIONS: { id: SettingsSection; label: string; icon: ReactNode }[] = [
  { id: 'appearance', label: 'Geral', icon: <GeneralIcon /> },
  { id: 'chat', label: 'Chat', icon: <ChatIcon /> },
  { id: 'assistants', label: 'Assistentes', icon: <TerminalIcon /> },
  { id: 'database', label: 'Armazenamento', icon: <DatabaseIcon /> },
  { id: 'security', label: 'Segurança', icon: <ShieldIcon /> },
  { id: 'about', label: 'Sobre', icon: <InfoIcon /> },
];

const VISION_SECTIONS: { id: SettingsSection; label: string; icon: ReactNode }[] = [{ id: 'usage', label: 'Consumo', icon: <UsageIcon /> }];

const LIBRARY_SECTIONS: { id: SettingsSection; label: string; icon: ReactNode }[] = [
  { id: 'agents', label: 'Agentes', icon: <AgentIcon /> },
  { id: 'skills', label: 'Skills', icon: <SkillIcon /> },
  { id: 'mcp', label: 'MCP', icon: <McpIcon /> },
  { id: 'integrations', label: 'Integrações', icon: <IntegrationsIcon /> },
  { id: 'apps', label: 'Aplicativos', icon: <AppsIcon /> },
];

const SUBTITLE: Record<'security' | 'about' | 'database', string> = {
  security: 'Política global de permissão, comandos e concorrência',
  about: 'Versão, atualizações e ajuda',
  database: 'Cópia, restauração e limpeza do banco neste computador',
};

export function SettingsPage() {
  const { target, navigate } = useApp();
  const settings = useAsync(() => call('settings.get', {}), []);
  const info = useAsync(() => call('app.info', {}), []);
  const action = useAction();
  const section = settingsSection(target.page === 'settings' ? target.id : undefined);
  const selectSection = (next: SettingsSection) => {
    navigate(next === 'about' ? { page: 'settings' } : { page: 'settings', id: next });
  };
  const [draft, setDraft] = useState<GlobalSettings | null>(null);
  const [baseline, setBaseline] = useState<GlobalSettings | null>(null);
  const [execs, setExecs] = useState('');
  const [patterns, setPatterns] = useState('');
  useEffect(() => {
    if (!settings.data) return;
    setDraft(settings.data);
    setBaseline(settings.data);
    setExecs(settings.data.security.allowedExecutables.join('\n'));
    setPatterns(settings.data.security.sensitiveCommandPatterns.join('\n'));
  }, [settings.data]);

  const sectionLabel = [...SYSTEM_SECTIONS, ...VISION_SECTIONS, ...LIBRARY_SECTIONS].find((item) => item.id === section)?.label ?? 'Geral';
  const embedded = section === 'agents' || section === 'skills' || section === 'mcp' || section === 'assistants' || section === 'integrations' || section === 'apps';
  const library = LIBRARY_SECTIONS.some((item) => item.id === section);

  const persistSettings = (next: GlobalSettings) => {
    setDraft(next);
    void action.run(async () => {
      const result = await call('settings.save', next);
      setDraft(result);
      setBaseline(result);
      applyTheme(result.theme, result.color);
    });
  };

  const chooseTheme = (theme: GlobalSettings['theme']) => {
    if (!draft || action.busy || draft.theme === theme) return;
    persistSettings({
      ...draft,
      theme,
      security: { ...draft.security, allowedExecutables: lines(execs), sensitiveCommandPatterns: lines(patterns) },
    });
    applyTheme(theme, draft.color);
  };

  const chooseColor = (color: GlobalSettings['color']) => {
    if (!draft || action.busy || draft.color === color) return;
    persistSettings({
      ...draft,
      color,
      security: { ...draft.security, allowedExecutables: lines(execs), sensitiveCommandPatterns: lines(patterns) },
    });
    applyTheme(draft.theme, color);
  };

  const chooseChatNotifications = (enabled: boolean) => {
    if (!draft || action.busy || draft.chatNotifications === enabled) return;
    persistSettings({
      ...draft,
      chatNotifications: enabled,
      security: { ...draft.security, allowedExecutables: lines(execs), sensitiveCommandPatterns: lines(patterns) },
    });
  };

  const chooseChatCreatesTask = (enabled: boolean) => {
    if (!draft || action.busy || draft.chatCreatesTask === enabled) return;
    persistSettings({
      ...draft,
      chatCreatesTask: enabled,
      security: { ...draft.security, allowedExecutables: lines(execs), sensitiveCommandPatterns: lines(patterns) },
    });
  };

  const chooseCloseAction = (closeAction: GlobalSettings['closeAction']) => {
    if (!draft || action.busy || draft.closeAction === closeAction) return;
    persistSettings({
      ...draft,
      closeAction,
      security: { ...draft.security, allowedExecutables: lines(execs), sensitiveCommandPatterns: lines(patterns) },
    });
  };

  return (
    <div className="settings-page">
      <aside className="settings-side">
        <div className="settings-side-head">
          <button type="button" className="settings-back" aria-label="Voltar ao início" onClick={() => navigate({ page: 'dashboard' })}>
            <BackIcon />
          </button>
          <h1 data-testid="page-title">Configurações</h1>
        </div>
        <SettingsGroup label="Sistema" items={SYSTEM_SECTIONS} section={section} onSelect={selectSection} />
        <SettingsGroup label="Visão" items={VISION_SECTIONS} section={section} onSelect={selectSection} />
        <SettingsGroup label="Recursos" items={LIBRARY_SECTIONS} section={section} onSelect={selectSection} />
      </aside>
      {embedded ? (
        <div className={library ? 'settings-main settings-centered' : 'settings-main'} data-testid="settings-panel" data-section={section}>
          {section === 'integrations' ? (
            <AppIntegrationsSection />
          ) : section === 'agents' ? (
            <AgentsPage globalOnly />
          ) : section === 'skills' ? (
            <SkillsPage globalOnly />
          ) : section === 'mcp' ? (
            <McpPage globalOnly />
          ) : section === 'apps' ? (
            <AppsPage embedded />
          ) : (
            <AssistantsPage
              embedded
              onExecutables={(adapterExecutables) => {
                if (!draft) return;
                setDraft({ ...draft, adapterExecutables });
              }}
              onDisabledAdapters={(disabledAdapters) => {
                if (!draft) return;
                setDraft({ ...draft, disabledAdapters });
              }}
              onEnabledModels={(enabledModels) => {
                if (!draft) return;
                setDraft({ ...draft, enabledModels });
              }}
            />
          )}
        </div>
      ) : section === 'usage' ? (
        <div className="settings-main" data-testid="settings-panel" data-section={section}>
          <UsagePage />
        </div>
      ) : (
        <form className="settings-main settings-centered" onSubmit={(event) => event.preventDefault()}>
          <PageHeader title={sectionLabel} subtitle={section === 'security' || section === 'about' || section === 'database' ? SUBTITLE[section] : undefined} />
          <ErrorBanner message={action.error} onClose={action.clear} />
          <div className="settings-sections" data-testid="settings-panel" data-section={section}>
            {section === 'appearance' ? (
              draft ? (
                <GeneralSection draft={draft} onChoose={chooseTheme} onChooseColor={chooseColor} onChooseClose={chooseCloseAction} />
              ) : settings.error ? (
                <ErrorBanner message={settings.error} />
              ) : (
                <Loading />
              )
            ) : null}
            {section === 'chat' ? (
              draft ? (
                <ChatSection notifications={draft.chatNotifications} createsTask={draft.chatCreatesTask} onChooseNotifications={chooseChatNotifications} onChooseCreatesTask={chooseChatCreatesTask} />
              ) : settings.error ? (
                <ErrorBanner message={settings.error} />
              ) : (
                <Loading />
              )
            ) : null}
            {section === 'security' ? (
              draft ? (
                <SecuritySection
                  draft={draft}
                  baseline={baseline}
                  execs={execs}
                  patterns={patterns}
                  onExecs={setExecs}
                  onPatterns={setPatterns}
                  onCommit={(patch) =>
                    persistSettings({
                      ...draft,
                      security: {
                        ...draft.security,
                        ...patch,
                        allowedExecutables: lines(execs),
                        sensitiveCommandPatterns: lines(patterns),
                      },
                    })
                  }
                />
              ) : settings.error ? (
                <ErrorBanner message={settings.error} />
              ) : (
                <Loading />
              )
            ) : null}
            {section === 'about' ? <AboutSection info={info.data} loading={!info.data && !info.error} error={info.error} /> : null}
            {section === 'database' ? (
              <DatabaseSection
                onImported={(savedSettings) => {
                  settings.setData(savedSettings);
                  applyTheme(savedSettings.theme, savedSettings.color);
                }}
              />
            ) : null}
          </div>
        </form>
      )}
    </div>
  );
}

function SettingsGroup({
  label,
  items,
  section,
  onSelect,
  sorted = true,
}: {
  label: string;
  items: { id: SettingsSection; label: string; icon: ReactNode }[];
  section: SettingsSection;
  onSelect: (id: SettingsSection) => void;
  sorted?: boolean;
}) {
  const ordered = sorted ? [...items].sort((a, b) => a.label.localeCompare(b.label, 'pt-BR')) : items;
  return (
    <div className="settings-group">
      <p className="settings-kicker" data-testid="settings-kicker">
        {label}
      </p>
      <nav className="settings-nav" aria-label={label}>
        {ordered.map((item) => (
          <button
            key={item.id}
            type="button"
            className={`settings-nav-item ${section === item.id ? 'active' : ''}`}
            data-testid="settings-nav"
            data-section={item.id}
            aria-current={section === item.id ? 'page' : undefined}
            onClick={() => onSelect(item.id)}>
            <span className="settings-nav-icon">{item.icon}</span>
            <span className="ellipsis">{item.label}</span>
          </button>
        ))}
      </nav>
    </div>
  );
}

function GeneralSection({
  draft,
  onChoose,
  onChooseColor,
  onChooseClose,
}: {
  draft: GlobalSettings;
  onChoose: (theme: GlobalSettings['theme']) => void;
  onChooseColor: (color: GlobalSettings['color']) => void;
  onChooseClose: (action: GlobalSettings['closeAction']) => void;
}) {
  return (
    <div className="about-groups">
      <section className="about-group">
        <h2>Aparência</h2>
        <div className="settings-sheet">
          <div className="settings-row">
            <span className="settings-row-label">Tema</span>
            <div className="theme-segment" role="radiogroup" aria-label="Tema">
              <button type="button" role="radio" aria-checked={draft.theme === 'system'} className={draft.theme === 'system' ? 'on' : ''} onClick={() => onChoose('system')}>
                <MonitorIcon />
                Sistema
              </button>
              <button type="button" role="radio" aria-checked={draft.theme === 'light'} className={draft.theme === 'light' ? 'on' : ''} onClick={() => onChoose('light')}>
                <SunIcon />
                Claro
              </button>
              <button type="button" role="radio" aria-checked={draft.theme === 'dark'} className={draft.theme === 'dark' ? 'on' : ''} onClick={() => onChoose('dark')}>
                <MoonIcon />
                Escuro
              </button>
            </div>
          </div>
          <div className="settings-row">
            <span className="settings-row-label">Cor</span>
            <div className="theme-segment" role="radiogroup" aria-label="Cor">
              <button type="button" role="radio" aria-checked={draft.color === 'gray'} className={draft.color === 'gray' ? 'on' : ''} onClick={() => onChooseColor('gray')}>
                Cinza
              </button>
              <button type="button" role="radio" aria-checked={draft.color === 'brown'} className={draft.color === 'brown' ? 'on' : ''} onClick={() => onChooseColor('brown')}>
                Marrom
              </button>
            </div>
          </div>
        </div>
      </section>
      <section className="about-group">
        <h2>Aplicativo</h2>
        <div className="settings-sheet">
          <div className="settings-row">
            <span className="settings-row-label">Ao fechar</span>
            <div className="theme-segment" role="radiogroup" aria-label="Ao fechar o aplicativo">
              <button type="button" role="radio" aria-checked={draft.closeAction === 'quit'} className={draft.closeAction === 'quit' ? 'on' : ''} onClick={() => onChooseClose('quit')}>
                Fechar
              </button>
              <button type="button" role="radio" aria-checked={draft.closeAction === 'minimize'} className={draft.closeAction === 'minimize' ? 'on' : ''} onClick={() => onChooseClose('minimize')}>
                Minimizar
              </button>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}

function ChatSection({
  notifications,
  createsTask,
  onChooseNotifications,
  onChooseCreatesTask,
}: {
  notifications: boolean;
  createsTask: boolean;
  onChooseNotifications: (enabled: boolean) => void;
  onChooseCreatesTask: (enabled: boolean) => void;
}) {
  return (
    <div className="about-groups">
      <section className="about-group">
        <h2>Conversa</h2>
        <div className="settings-sheet">
          <div className="settings-row">
            <div>
              <span className="settings-row-label">Tarefa</span>
              <p className="about-note">Criar uma tarefa ao iniciar um novo chat</p>
            </div>
            <div className="theme-segment" role="radiogroup" aria-label="Criar uma tarefa ao iniciar um novo chat">
              <button type="button" role="radio" aria-checked={createsTask} className={createsTask ? 'on' : ''} onClick={() => onChooseCreatesTask(true)}>
                Sim
              </button>
              <button type="button" role="radio" aria-checked={!createsTask} className={createsTask ? '' : 'on'} onClick={() => onChooseCreatesTask(false)}>
                Não
              </button>
            </div>
          </div>
        </div>
      </section>
      <section className="about-group">
        <h2>Notificações</h2>
        <div className="settings-sheet">
          <div className="settings-row">
            <div>
              <span className="settings-row-label">Agente</span>
              <p className="about-note">Enviar notificação quando o agente finalizar ou precisar de atenção</p>
            </div>
            <div className="theme-segment" role="radiogroup" aria-label="Enviar notificação quando o agente finalizar ou precisar de atenção">
              <button type="button" role="radio" aria-checked={notifications} className={notifications ? 'on' : ''} onClick={() => onChooseNotifications(true)}>
                Sim
              </button>
              <button type="button" role="radio" aria-checked={!notifications} className={notifications ? '' : 'on'} onClick={() => onChooseNotifications(false)}>
                Não
              </button>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}

function SecuritySection({
  draft,
  baseline,
  execs,
  patterns,
  onExecs,
  onPatterns,
  onCommit,
}: {
  draft: GlobalSettings;
  baseline: GlobalSettings | null;
  execs: string;
  patterns: string;
  onExecs: (value: string) => void;
  onPatterns: (value: string) => void;
  onCommit: (patch: Partial<GlobalSettings['security']>) => void;
}) {
  const sec = draft.security;
  const commitLists = () => {
    if (!baseline) return;
    const sameExecs = lines(execs).join('\n') === baseline.security.allowedExecutables.join('\n');
    const samePatterns = lines(patterns).join('\n') === baseline.security.sensitiveCommandPatterns.join('\n');
    if (sameExecs && samePatterns) return;
    onCommit({});
  };
  return (
    <div className="about-groups">
      <section className="about-group">
        <h2>Política</h2>
        <div className="settings-sheet">
          <div className="settings-row">
            <div>
              <span className="settings-row-label">Permissão máxima de agentes</span>
              <p className="about-note">Projetos só podem tornar esta política mais restritiva</p>
            </div>
            <div className="theme-segment" role="radiogroup" aria-label="Permissão máxima de agentes">
              <button
                type="button"
                role="radio"
                aria-checked={sec.maxAgentPermission === 'read_only'}
                className={sec.maxAgentPermission === 'read_only' ? 'on' : ''}
                onClick={() => onCommit({ maxAgentPermission: 'read_only' })}>
                Somente leitura
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={sec.maxAgentPermission === 'workspace_write'}
                className={sec.maxAgentPermission === 'workspace_write' ? 'on' : ''}
                onClick={() => onCommit({ maxAgentPermission: 'workspace_write' })}>
                Leitura e escrita
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={sec.maxAgentPermission === 'full_access'}
                className={sec.maxAgentPermission === 'full_access' ? 'on' : ''}
                onClick={() => onCommit({ maxAgentPermission: 'full_access' })}>
                Acesso total
              </button>
            </div>
          </div>
          <div className="settings-row">
            <div>
              <span className="settings-row-label">Segredos nos logs</span>
              <p className="about-note">Oculta tokens e senhas nos registros</p>
            </div>
            <div className="theme-segment" role="radiogroup" aria-label="Segredos nos logs">
              <button type="button" role="radio" aria-checked={sec.redactSecretsInLogs} className={sec.redactSecretsInLogs ? 'on' : ''} onClick={() => onCommit({ redactSecretsInLogs: true })}>
                Ocultar
              </button>
              <button type="button" role="radio" aria-checked={!sec.redactSecretsInLogs} className={sec.redactSecretsInLogs ? '' : 'on'} onClick={() => onCommit({ redactSecretsInLogs: false })}>
                Mostrar
              </button>
            </div>
          </div>
        </div>
      </section>
      <section className="about-group">
        <h2>Comandos</h2>
        <div className="settings-sheet">
          <div className="settings-row about-key-row">
            <div>
              <span className="settings-row-label">Executáveis</span>
              <p className="about-note">Um por linha, sem extensão. Ex.: git, pnpm. Sempre sem shell</p>
            </div>
            <textarea rows={5} value={execs} onChange={(e) => onExecs(e.target.value)} onBlur={commitLists} />
          </div>
          <div className="settings-row about-key-row">
            <div>
              <span className="settings-row-label">Padrões sensíveis</span>
              <p className="about-note">Um por linha. A comparação ignora maiúsculas e exige aprovação</p>
            </div>
            <textarea rows={6} value={patterns} onChange={(e) => onPatterns(e.target.value)} onBlur={commitLists} />
          </div>
        </div>
      </section>
      <section className="about-group">
        <h2>Concorrência</h2>
        <div className="settings-sheet">
          <div className="settings-row">
            <span className="settings-row-label">Execuções simultâneas</span>
            <input type="number" min={1} max={16} value={sec.maxConcurrentRuns} onChange={(e) => onCommit({ maxConcurrentRuns: Math.min(16, Math.max(1, Number(e.target.value) || 1)) })} />
          </div>
          <div className="settings-row">
            <span className="settings-row-label">Processos simultâneos</span>
            <input type="number" min={1} max={32} value={sec.maxConcurrentProcesses} onChange={(e) => onCommit({ maxConcurrentProcesses: Math.min(32, Math.max(1, Number(e.target.value) || 1)) })} />
          </div>
        </div>
      </section>
    </div>
  );
}

function DatabaseSection({ onImported }: { onImported: (settings: GlobalSettings) => void }) {
  const { reloadProjects, reloadGroups, refreshApprovals } = useApp();
  const action = useAction();
  const [kind, setKind] = useState<'export' | 'import' | 'clear' | null>(null);

  const run = (next: 'export' | 'import' | 'clear', fn: () => Promise<void>) => {
    setKind(next);
    void action.run(async () => {
      try {
        await fn();
      } finally {
        setKind(null);
      }
    });
  };

  const exportDatabase = () => {
    run('export', async () => {
      await call('database.export', {});
    });
  };

  const importDatabase = () => {
    run('import', async () => {
      const result = await call('database.import', {});
      if (!result.imported) return;
      const savedSettings = await call('settings.get', {});
      onImported(savedSettings);
      await Promise.all([reloadProjects(), reloadGroups()]);
      refreshApprovals();
    });
  };

  const clearDatabase = async () => {
    const ok = await confirmAction(
      'Todos os projetos e grupos serão removidos do Bonsai Agent Studio, junto com tarefas, colunas, workflows, execuções, agentes, skills e MCP desses projetos. As pastas no disco não serão apagadas.',
      { title: 'Limpar banco de dados', confirmLabel: 'Limpar dados' },
    );
    if (!ok) return;
    run('clear', async () => {
      await call('database.clear', {});
      await Promise.all([reloadProjects(), reloadGroups()]);
      refreshApprovals();
    });
  };

  return (
    <div className="about-groups">
      <ErrorBanner message={action.error} onClose={action.clear} />
      <section className="about-group">
        <h2>Banco de dados</h2>
        <div className="settings-sheet">
          <div className="settings-row">
            <div>
              <span className="settings-row-label">Exportar</span>
              <p className="about-note">Grava uma cópia do banco neste computador</p>
            </div>
            <button type="button" className="about-action" disabled={action.busy} data-testid="export-database" onClick={exportDatabase}>
              <ExportIcon />
              {kind === 'export' ? 'Exportando…' : 'Exportar'}
            </button>
          </div>
          <div className="settings-row">
            <div>
              <span className="settings-row-label">Importar</span>
              <p className="about-note">Substitui o banco atual pela cópia escolhida. As pastas no disco não mudam</p>
            </div>
            <button type="button" className="about-action" disabled={action.busy} data-testid="import-database" onClick={importDatabase}>
              <ImportIcon />
              {kind === 'import' ? 'Importando…' : 'Importar'}
            </button>
          </div>
          <div className="settings-row">
            <div>
              <span className="settings-row-label">Limpar</span>
              <p className="about-note">Remove projetos, grupos e os dados deles. As pastas no disco não são apagadas</p>
            </div>
            <button type="button" className="about-action danger" disabled={action.busy} data-testid="clear-database" onClick={() => void clearDatabase()}>
              {kind === 'clear' ? 'Limpando…' : 'Limpar'}
            </button>
          </div>
        </div>
      </section>
    </div>
  );
}

const RELEASES_URL = 'https://github.com/renerlemes/bonsai-agent-studio/releases';

function formatVersion(version: string | undefined): string {
  return version ? `v${version}` : '—';
}

function formatReleaseDate(iso: string): string {
  const date = new Date(iso);
  return `${date.toLocaleDateString('pt-BR')} ${date.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}`;
}

function AboutSection({ info, loading, error }: { info: AppInfo | undefined; loading: boolean; error: string | null }) {
  const restart = useAction();
  const { openIntro } = useApp();
  const relaunch = () => restart.run(() => call('app.relaunch', {}));
  const [update, setUpdate] = useState<UpdateStatus>({ version: null, releaseDate: null, checked: false, progress: null, busy: false, error: null });
  useEffect(() => subscribe('update.status', setUpdate), []);
  useEffect(() => {
    // Ao entrar na tela o botão volta a ser "Verificar"; só uma operação em andamento é mantida.
    void call('update.status', {})
      .then((status) => setUpdate(status.busy ? status : { ...status, version: null, releaseDate: null, checked: false, error: null }))
      .catch(() => undefined);
  }, []);
  const checkOrDownload = () => {
    setUpdate((current) => ({ ...current, busy: true, error: null, progress: current.version ? 0 : null }));
    void call(update.version ? 'update.download' : 'update.check', {})
      .then(setUpdate)
      .catch((err) => setUpdate((current) => ({ ...current, busy: false, progress: null, error: errorMessage(err) })));
  };
  const updateNote = update.error
    ? update.error
    : update.busy && update.progress === null
      ? 'Verificando…'
      : update.version
        ? `Disponível: v${update.version}${update.releaseDate ? ` (lançada em ${formatReleaseDate(update.releaseDate)})` : ''}`
        : update.checked
          ? 'Nenhuma atualização encontrada'
          : '';
  return (
    <div className="about-groups">
      <ErrorBanner message={error ?? restart.error} />
      <section className="about-group">
        <h2>Atualizações</h2>
        <div className="settings-sheet">
          <div className="settings-row">
            <span className="settings-row-label">Versão</span>
            <span className="about-value">
              {loading ? '…' : formatVersion(info?.version)}
              {info?.buildDate ? ` (${formatReleaseDate(info.buildDate)})` : ''}
            </span>
          </div>
          <div className="settings-row">
            <div>
              <span className="settings-row-label">Atualizações</span>
              <p className="about-note">{updateNote}</p>
            </div>
            <span className="about-update">
              {update.progress !== null ? (
                <span className="update-progress-wrap">
                  <progress className="update-progress" max={100} value={update.progress} />
                  <span className="update-progress-value">{update.progress}%</span>
                </span>
              ) : null}
              <button type="button" className="about-action" disabled={update.busy} onClick={checkOrDownload}>
                {update.version ? (
                  'Atualizar'
                ) : (
                  <>
                    <RefreshIcon />
                    Verificar atualizações
                  </>
                )}
              </button>
            </span>
          </div>
          <div className="settings-row">
            <span className="settings-row-label">Novidades</span>
            {/* O processo principal abre links https de target="_blank" no navegador do sistema. */}
            <a className="about-link" href={RELEASES_URL} target="_blank" rel="noreferrer">
              Ver todas as novidades
              <ExternalIcon />
            </a>
          </div>
        </div>
      </section>
      <section className="about-group">
        <h2>Ajuda</h2>
        <div className="settings-sheet">
          <div className="settings-row">
            <span className="settings-row-label">Introdução</span>
            <button type="button" className="about-action" onClick={openIntro}>
              Iniciar
            </button>
          </div>
          <div className="settings-row">
            <div>
              <span className="settings-row-label">Reiniciar</span>
            </div>
            <button type="button" className="about-action" disabled={restart.busy} onClick={() => void relaunch()}>
              Reiniciar
            </button>
          </div>
          <div className="settings-row">
            <span className="settings-row-label">Suporte</span>
            <a className="about-link" href="mailto:renerlemess@gmail.com">
              renerlemess@gmail.com
            </a>
          </div>
          <div className="settings-row">
            <span className="settings-row-label">Documentos</span>
            <span className="about-docs">
              <span className="about-link is-disabled">Termos de uso</span>
              <span className="about-link is-disabled">Privacidade</span>
              <span className="about-link is-disabled">Reembolso</span>
            </span>
          </div>
        </div>
      </section>
    </div>
  );
}

function RefreshIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path d="M13.2 8a5.2 5.2 0 1 1-1.4-3.5" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
      <path d="M12.2 2.6v2.6H9.6" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function ExternalIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path d="M6.2 3.4H3.6v9h9V9.8M8.2 3.4h4.4V7.8M12.4 3.6 7.2 8.8" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function IntegrationsIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path d="M5.2 3.2h5.6v3.1H5.2zM3 9.7h4.2v3.1H3zM8.8 9.7H13v3.1H8.8z" fill="none" stroke="currentColor" strokeWidth="1.3" />
      <path d="M8 6.3v3.4M5.1 9.7V8h5.8" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
    </svg>
  );
}

function DatabaseIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <ellipse cx="8" cy="3.6" rx="4.6" ry="1.7" fill="none" stroke="currentColor" strokeWidth="1.3" />
      <path d="M3.4 3.6v8.8c0 .94 2.06 1.7 4.6 1.7s4.6-.76 4.6-1.7V3.6" fill="none" stroke="currentColor" strokeWidth="1.3" />
      <path d="M3.4 8c0 .94 2.06 1.7 4.6 1.7s4.6-.76 4.6-1.7" fill="none" stroke="currentColor" strokeWidth="1.3" />
    </svg>
  );
}

function UsageIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path d="M2.4 13.2h11.2" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
      <path d="M4.2 13.2V9.1M8 13.2V6.2M11.8 13.2V3.6" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
    </svg>
  );
}

function ChatIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path
        d="M2.4 3.4h11.2a.8.8 0 0 1 .8.8v6.2a.8.8 0 0 1-.8.8H7.1L4.2 13.2V11.2H2.4a.8.8 0 0 1-.8-.8V4.2a.8.8 0 0 1 .8-.8z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function GeneralIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path d="M2.2 4.2h11.6M2.2 8h11.6M2.2 11.8h11.6" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
      <circle cx="5.2" cy="4.2" r="1.35" fill="var(--bg)" stroke="currentColor" strokeWidth="1.3" />
      <circle cx="10.6" cy="8" r="1.35" fill="var(--bg)" stroke="currentColor" strokeWidth="1.3" />
      <circle cx="6.4" cy="11.8" r="1.35" fill="var(--bg)" stroke="currentColor" strokeWidth="1.3" />
    </svg>
  );
}

function MonitorIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <rect x="2.2" y="2.6" width="11.6" height="8.2" rx="1.2" fill="none" stroke="currentColor" strokeWidth="1.3" />
      <path d="M6 13.2h4M8 10.8v2.4" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
    </svg>
  );
}

function SunIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="8" cy="8" r="2.3" fill="none" stroke="currentColor" strokeWidth="1.3" />
      <path d="M8 2.4v1.4M8 12.2v1.4M2.4 8h1.4M12.2 8h1.4M4 4l1 1M11 11l1 1M12 4l-1 1M5 11l-1 1" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
    </svg>
  );
}

function MoonIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path d="M9.2 2.4a4.8 4.8 0 1 0 4.4 6.6 3.8 3.8 0 0 1-4.4-6.6z" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
    </svg>
  );
}

function BackIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path d="M13 8H3.2M6.4 4.6 3 8l3.4 3.4" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function TerminalIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <rect x="2.2" y="3" width="11.6" height="10" rx="1.4" fill="none" stroke="currentColor" strokeWidth="1.3" />
      <path d="M4.6 6.3 6.5 8 4.6 9.7M8.2 10h3" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function ShieldIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path d="M8 2.2 12.8 4v4.1c0 2.7-1.9 4.5-4.8 5.5-2.9-1-4.8-2.8-4.8-5.5V4L8 2.2z" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
    </svg>
  );
}

function AgentIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="8" cy="5.2" r="2.2" fill="none" stroke="currentColor" strokeWidth="1.3" />
      <path d="M3.4 12.6c.8-2.1 2.4-3.1 4.6-3.1s3.8 1 4.6 3.1" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
    </svg>
  );
}

function AppsIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <rect x="2.2" y="2.2" width="4.6" height="4.6" rx="1" fill="none" stroke="currentColor" strokeWidth="1.3" />
      <rect x="9.2" y="2.2" width="4.6" height="4.6" rx="1" fill="none" stroke="currentColor" strokeWidth="1.3" />
      <rect x="2.2" y="9.2" width="4.6" height="4.6" rx="1" fill="none" stroke="currentColor" strokeWidth="1.3" />
      <rect x="9.2" y="9.2" width="4.6" height="4.6" rx="1" fill="none" stroke="currentColor" strokeWidth="1.3" />
    </svg>
  );
}

function McpIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path d="M5.2 2.4v2.2M10.8 2.4v2.2" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
      <path d="M3.6 4.6h8.8v2.6a4.4 4.4 0 0 1-8.8 0V4.6z" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
      <path d="M8 11.6v2" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
    </svg>
  );
}

function SkillIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path d="M4.2 2.4h5.2L12.6 5.6v8H4.2z" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
      <path d="M9.2 2.6v3.1h3.2M6 8.2h4.2M6 10.6h4.2" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function InfoIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="8" cy="8" r="5.3" fill="none" stroke="currentColor" strokeWidth="1.3" />
      <path d="M8 7.2v3.5" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
      <circle cx="8" cy="5.15" r="0.7" fill="currentColor" />
    </svg>
  );
}
