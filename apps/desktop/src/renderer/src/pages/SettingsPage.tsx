import { useEffect, useState, type ReactNode } from 'react';
import type { AppInfo, GlobalSettings, PermissionMode } from '@agent-studio/contracts';
import { call } from '../api';
import { useApp } from '../app-context';
import { useAction, useAsync } from '../hooks';
import { AgentsPage } from './AgentsPage';
import { AssistantsPage } from './AssistantsPage';
import { SkillsPage } from './SkillsPage';
import { McpPage } from './McpPage';
import { AppIntegrationsSection } from './IntegrationsPage';
import { Badge, Button, ErrorBanner, Field, InfoBanner, Loading, PageHeader, confirmAction } from '../ui';

const lines = (s: string): string[] =>
  s
    .split(/\r?\n|,/)
    .map((x) => x.trim())
    .filter(Boolean);

let stopWatchingSystemTheme = (): void => {};

/** Aplica o tema na janela. `system` acompanha `prefers-color-scheme` e reage quando o sistema muda. */
export const applyTheme = (theme: GlobalSettings['theme']): void => {
  stopWatchingSystemTheme();
  stopWatchingSystemTheme = () => {};
  const media = window.matchMedia('(prefers-color-scheme: dark)');
  const paint = (): void => {
    document.documentElement.dataset.theme = theme === 'system' ? (media.matches ? 'dark' : 'light') : theme;
  };
  paint();
  if (theme !== 'system') return;
  media.addEventListener('change', paint);
  stopWatchingSystemTheme = () => media.removeEventListener('change', paint);
};

type SettingsSection = 'appearance' | 'security' | 'assistants' | 'about' | 'database' | 'projects' | 'integrations' | 'agents' | 'skills' | 'mcp';

const SETTINGS_SECTIONS: readonly SettingsSection[] = ['appearance', 'security', 'assistants', 'about', 'database', 'projects', 'integrations', 'agents', 'skills', 'mcp'];

function settingsSection(id: string | undefined): SettingsSection {
  return SETTINGS_SECTIONS.find((section) => section === id) ?? 'appearance';
}

const SYSTEM_SECTIONS: { id: SettingsSection; label: string; icon: ReactNode }[] = [
  { id: 'appearance', label: 'Aparência', icon: <AppearanceIcon /> },
  { id: 'assistants', label: 'Assistentes', icon: <TerminalIcon /> },
  { id: 'database', label: 'Banco de dados', icon: <DatabaseIcon /> },
  { id: 'projects', label: 'Projetos', icon: <ProjectsIcon /> },
  { id: 'security', label: 'Segurança', icon: <ShieldIcon /> },
  { id: 'about', label: 'Sobre', icon: <InfoIcon /> },
];

const LIBRARY_SECTIONS: { id: SettingsSection; label: string; icon: ReactNode }[] = [
  { id: 'agents', label: 'Agentes', icon: <AgentIcon /> },
  { id: 'skills', label: 'Skills', icon: <SkillIcon /> },
  { id: 'mcp', label: 'MCP', icon: <McpIcon /> },
  { id: 'integrations', label: 'Integrações', icon: <IntegrationsIcon /> },
];

const SUBTITLE: Record<'appearance' | 'security' | 'about' | 'database' | 'projects', string> = {
  appearance: 'Tema claro, escuro ou o do sistema.',
  security: 'Política global de permissão, comandos e concorrência.',
  about: 'Versão, runtime e local do banco neste computador.',
  database: 'Cópia, restauração e limpeza do banco neste computador.',
  projects: 'O que aparece na barra superior depois de escolher um projeto.',
};

export function SettingsPage() {
  const { target, navigate, setShowProjectTopMenu } = useApp();
  const settings = useAsync(() => call('settings.get', {}), []);
  const info = useAsync(() => call('app.info', {}), []);
  const action = useAction();
  const section = settingsSection(target.page === 'settings' ? target.id : undefined);
  const selectSection = (next: SettingsSection) => {
    navigate(next === 'appearance' ? { page: 'settings' } : { page: 'settings', id: next });
  };
  const [draft, setDraft] = useState<GlobalSettings | null>(null);
  const [baseline, setBaseline] = useState<GlobalSettings | null>(null);
  const [execs, setExecs] = useState('');
  const [patterns, setPatterns] = useState('');
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    if (!settings.data) return;
    setDraft(settings.data);
    setBaseline(settings.data);
    setExecs(settings.data.security.allowedExecutables.join('\n'));
    setPatterns(settings.data.security.sensitiveCommandPatterns.join('\n'));
  }, [settings.data]);

  const showSave = section === 'security';
  const cancelEdits = () => {
    if (!baseline) return;
    setDraft(baseline);
    setExecs(baseline.security.allowedExecutables.join('\n'));
    setPatterns(baseline.security.sensitiveCommandPatterns.join('\n'));
    setSaved(false);
    action.clear();
  };
  const embedded = section === 'agents' || section === 'skills' || section === 'mcp' || section === 'assistants' || section === 'integrations';

  const save = () => {
    if (!draft) return;
    const current = draft;
    const security = current.security;
    return action.run(async () => {
      const result = await call('settings.save', {
        ...current,
        security: { ...security, allowedExecutables: lines(execs), sensitiveCommandPatterns: lines(patterns) },
      });
      setDraft(result);
      setBaseline(result);
      applyTheme(result.theme);
      setSaved(true);
    });
  };

  const chooseProjectMenu = (showProjectTopMenu: boolean) => {
    if (!draft || action.busy || draft.showProjectTopMenu === showProjectTopMenu) return;
    const next = { ...draft, showProjectTopMenu };
    setDraft(next);
    setShowProjectTopMenu(showProjectTopMenu);
    void action.run(async () => {
      const result = await call('settings.save', {
        ...next,
        security: { ...next.security, allowedExecutables: lines(execs), sensitiveCommandPatterns: lines(patterns) },
      });
      setDraft(result);
      setBaseline(result);
      setShowProjectTopMenu(result.showProjectTopMenu);
    });
  };

  const chooseTheme = (theme: GlobalSettings['theme']) => {
    if (!draft || action.busy || draft.theme === theme) return;
    const next = { ...draft, theme };
    setDraft(next);
    applyTheme(theme);
    void action.run(async () => {
      const result = await call('settings.save', {
        ...next,
        security: { ...next.security, allowedExecutables: lines(execs), sensitiveCommandPatterns: lines(patterns) },
      });
      setDraft(result);
      setBaseline(result);
      applyTheme(result.theme);
    });
  };

  return (
    <div className="settings-page">
      <aside className="settings-side">
        <SettingsGroup label="Sistema" items={SYSTEM_SECTIONS} section={section} onSelect={selectSection} />
        <SettingsGroup label="Biblioteca" items={LIBRARY_SECTIONS} section={section} onSelect={selectSection} />
      </aside>
      {embedded ? (
        <div className="settings-main" data-testid="settings-panel" data-section={section}>
          {section === 'integrations' ? (
            <AppIntegrationsSection />
          ) : section === 'agents' ? (
            <AgentsPage globalOnly />
          ) : section === 'skills' ? (
            <SkillsPage globalOnly />
          ) : section === 'mcp' ? (
            <McpPage globalOnly />
          ) : (
            <AssistantsPage
              embedded
              onExecutables={(adapterExecutables) => {
                if (!draft) return;
                setDraft({ ...draft, adapterExecutables });
              }}
            />
          )}
        </div>
      ) : (
      <form
        className="settings-main"
        onSubmit={(event) => {
          event.preventDefault();
          if (action.busy || !showSave) return;
          void save();
        }}
      >
        <PageHeader
          title="Configurações"
          subtitle={section === 'appearance' || section === 'security' || section === 'about' || section === 'database' || section === 'projects' ? SUBTITLE[section] : undefined}
          actions={
            showSave ? (
              <>
                {saved ? <Badge tone="success">Salvo</Badge> : null}
                <Button type="button" onClick={cancelEdits} disabled={action.busy || !baseline}>
                  Cancelar
                </Button>
                <Button variant="primary" type="submit" disabled={action.busy || !draft}>
                  Salvar
                </Button>
              </>
            ) : undefined
          }
        />
        <ErrorBanner message={action.error} onClose={action.clear} />
        <div className="settings-sections" data-testid="settings-panel" data-section={section}>
          {section === 'appearance' ? (
            draft ? (
              <GeneralSection draft={draft} onChoose={chooseTheme} />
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
                execs={execs}
                patterns={patterns}
                onExecs={(value) => (setSaved(false), setExecs(value))}
                onPatterns={(value) => (setSaved(false), setPatterns(value))}
                onChange={(patch) => (setSaved(false), setDraft({ ...draft, security: { ...draft.security, ...patch } }))}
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
                applyTheme(savedSettings.theme);
                setShowProjectTopMenu(savedSettings.showProjectTopMenu);
              }}
            />
          ) : null}
          {section === 'projects' ? (
            draft ? (
              <ProjectsSection draft={draft} onChange={chooseProjectMenu} />
            ) : settings.error ? (
              <ErrorBanner message={settings.error} />
            ) : (
              <Loading />
            )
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
            onClick={() => onSelect(item.id)}
          >
            <span className="settings-nav-icon">{item.icon}</span>
            <span className="ellipsis">{item.label}</span>
          </button>
        ))}
      </nav>
    </div>
  );
}

function systemColorScheme(): 'dark' | 'light' {
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

function GeneralSection({ draft, onChoose }: { draft: GlobalSettings; onChoose: (theme: GlobalSettings['theme']) => void }) {
  const [systemScheme, setSystemScheme] = useState(systemColorScheme);
  const followSystem = draft.theme === 'system';

  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = () => setSystemScheme(media.matches ? 'dark' : 'light');
    media.addEventListener('change', onChange);
    return () => media.removeEventListener('change', onChange);
  }, []);

  return (
    <section className="card stack">
      <h2>Aparência</h2>
      <p className="muted">Escolha um tema ou acompanhe o claro e o escuro do sistema.</p>
      <label className="appearance-follow">
        <span>Seguir a aparência do sistema</span>
        <span className="appearance-switch">
          <input
            type="checkbox"
            role="switch"
            checked={followSystem}
            aria-label="Seguir a aparência do sistema"
            onChange={(event) => onChoose(event.target.checked ? 'system' : systemScheme)}
          />
          <span className="appearance-switch-track" aria-hidden="true" />
        </span>
      </label>
      <p className="theme-label">Tema</p>
      <div className="theme-choices" role="radiogroup" aria-label="Tema">
        <ThemeChoice label="Escuro" mode="dark" selected={draft.theme === 'dark' || (followSystem && systemScheme === 'dark')} onSelect={() => onChoose('dark')} />
        <ThemeChoice label="Claro" mode="light" selected={draft.theme === 'light' || (followSystem && systemScheme === 'light')} onSelect={() => onChoose('light')} />
      </div>
    </section>
  );
}

function ThemeChoice({ label, mode, selected, onSelect }: { label: string; mode: 'dark' | 'light'; selected: boolean; onSelect: () => void }) {
  return (
    <button type="button" className={`theme-choice ${selected ? 'selected' : ''}`} role="radio" aria-checked={selected} onClick={onSelect}>
      <span className={`theme-preview ${mode}`} aria-hidden="true">
        <span className="theme-preview-lines">
          <span />
          <span />
          <span />
        </span>
      </span>
      <span className="theme-choice-name">{label}</span>
    </button>
  );
}

function ProjectsSection({ draft, onChange }: { draft: GlobalSettings; onChange(show: boolean): void }) {
  return (
    <section className="card stack">
      <h2>Projetos</h2>
      <label className="appearance-follow">
        <span>Mostrar menu superior ao selecionar um projeto</span>
        <span className="appearance-switch">
          <input
            type="checkbox"
            role="switch"
            checked={draft.showProjectTopMenu}
            data-testid="show-project-top-menu"
            aria-label="Mostrar menu superior ao selecionar um projeto"
            onChange={(event) => onChange(event.target.checked)}
          />
          <span className="appearance-switch-track" aria-hidden="true" />
        </span>
      </label>
    </section>
  );
}

function SecuritySection({
  draft,
  execs,
  patterns,
  onExecs,
  onPatterns,
  onChange,
}: {
  draft: GlobalSettings;
  execs: string;
  patterns: string;
  onExecs: (value: string) => void;
  onPatterns: (value: string) => void;
  onChange: (patch: Partial<GlobalSettings['security']>) => void;
}) {
  const sec = draft.security;
  return (
    <>
      <section className="card stack">
        <h2>Segurança global</h2>
        <InfoBanner>Projetos e arquivos de configuração do repositório só podem tornar esta política mais restritiva, nunca removê-la.</InfoBanner>
        <Field label="Permissão máxima de agentes">
          <select value={sec.maxAgentPermission} onChange={(e) => onChange({ maxAgentPermission: e.target.value as PermissionMode })}>
            <option value="read_only">Somente leitura</option>
            <option value="workspace_write">Escrita no workspace</option>
            <option value="full_access">Acesso total (sem sandbox)</option>
          </select>
        </Field>
        <label className="check">
          <input type="checkbox" checked={sec.allowCommandNodes} onChange={(e) => onChange({ allowCommandNodes: e.target.checked })} />
          Permitir nós de comando em workflows
        </label>
        <Field label="Executáveis permitidos em nós de comando" hint="Um por linha. Nome base sem extensão (ex.: git, pnpm). Sempre executados sem shell.">
          <textarea className="mono" rows={5} value={execs} onChange={(e) => onExecs(e.target.value)} />
        </Field>
        <Field label="Padrões de comandos sensíveis (exigem aprovação)" hint="Um por linha; comparação por substring sem diferenciar maiúsculas.">
          <textarea className="mono" rows={6} value={patterns} onChange={(e) => onPatterns(e.target.value)} />
        </Field>
        <div className="grid cols-2">
          <Field label="Execuções simultâneas">
            <input type="number" min={1} max={16} value={sec.maxConcurrentRuns} onChange={(e) => onChange({ maxConcurrentRuns: Math.min(16, Math.max(1, Number(e.target.value) || 1)) })} />
          </Field>
          <Field label="Processos simultâneos">
            <input
              type="number"
              min={1}
              max={32}
              value={sec.maxConcurrentProcesses}
              onChange={(e) => onChange({ maxConcurrentProcesses: Math.min(32, Math.max(1, Number(e.target.value) || 1)) })}
            />
          </Field>
        </div>
        <label className="check">
          <input type="checkbox" checked disabled />
          Redigir segredos nos logs (sempre ativo)
        </label>
      </section>
      <section className="card stack">
        <h2>Limites do isolamento</h2>
        <ul className="small">
          <li>O diretório do projeto não é uma sandbox completa. Agentes rodam com o seu usuário do sistema operacional.</li>
          <li>O isolamento de arquivos e rede de um agente depende da sandbox oferecida pelo próprio assistente (ex.: modos de sandbox do Codex).</li>
          <li>Nós de comando nunca usam shell, aceitam apenas executáveis da allowlist e têm o diretório restrito ao projeto.</li>
          <li>Variáveis de ambiente com aparência de segredo são removidas dos processos filhos, exceto as necessárias para o assistente autenticar.</li>
        </ul>
      </section>
    </>
  );
}

const EXPORT_HINT = 'Grava uma cópia do banco SQLite. Os segredos continuam cifrados com a chave deste computador.';
const IMPORT_HINT = 'Substitui o banco atual pela cópia escolhida. As pastas no disco não mudam. Credenciais cifradas em outro computador podem não abrir.';
const CLEAR_HINT =
  'Apaga o cadastro de todos os projetos e grupos, com tarefas, colunas, workflows, execuções, agentes, skills e MCP desses projetos. As pastas no disco, as configurações, a biblioteca global e as integrações permanecem.';

function DatabaseSection({ onImported }: { onImported: (settings: GlobalSettings) => void }) {
  const { reloadProjects, reloadGroups, refreshApprovals } = useApp();
  const action = useAction();
  const [kind, setKind] = useState<'export' | 'import' | 'clear' | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const run = (next: 'export' | 'import' | 'clear', fn: () => Promise<void>) => {
    setNotice(null);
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
      const result = await call('database.export', {});
      if (result.path) setNotice('Banco exportado.');
    });
  };

  const importDatabase = async () => {
    const ok = await confirmAction(
      'O banco atual será substituído pela cópia escolhida. Projetos, grupos, configurações, biblioteca e integrações passam a ser os do arquivo. As pastas no disco não mudam.',
      { title: 'Importar banco de dados', confirmLabel: 'Importar' },
    );
    if (!ok) return;
    run('import', async () => {
      const result = await call('database.import', {});
      if (!result.imported) return;
      const savedSettings = await call('settings.get', {});
      onImported(savedSettings);
      await Promise.all([reloadProjects(), reloadGroups()]);
      refreshApprovals();
      setNotice('Banco importado.');
    });
  };

  const clearDatabase = async () => {
    const ok = await confirmAction(
      'Todos os projetos e grupos serão removidos do Agent Studio, junto com tarefas, colunas, workflows, execuções, agentes, skills e MCP desses projetos. As pastas no disco não serão apagadas.',
      { title: 'Limpar banco de dados', confirmLabel: 'Limpar dados' },
    );
    if (!ok) return;
    run('clear', async () => {
      await call('database.clear', {});
      await Promise.all([reloadProjects(), reloadGroups()]);
      refreshApprovals();
      setNotice('Dados dos projetos e grupos apagados.');
    });
  };

  return (
    <section className="card data-clear">
      <div className="data-clear-head">
        <DatabaseIcon />
        <div>
          <h2>Banco de dados</h2>
          <p className="muted">Cópia, restauração e limpeza neste computador.</p>
        </div>
      </div>
      <ErrorBanner message={action.error} onClose={action.clear} />
      <div className="data-clear-box data-action">
        <div>
          <div className="data-clear-label">
            <span>Exportar banco de dados</span>
            <button type="button" className="data-clear-info" aria-label="O que é exportado" title={EXPORT_HINT}>
              <InfoIcon />
            </button>
          </div>
        </div>
        <Button type="button" disabled={action.busy} data-testid="export-database" onClick={exportDatabase}>
          <DownloadIcon />
          {kind === 'export' ? 'Exportando…' : 'Exportar'}
        </Button>
      </div>
      <div className="data-clear-box data-action">
        <div>
          <div className="data-clear-label">
            <span>Importar banco de dados</span>
            <button type="button" className="data-clear-info" aria-label="O que a importação substitui" title={IMPORT_HINT}>
              <InfoIcon />
            </button>
          </div>
        </div>
        <Button type="button" disabled={action.busy} data-testid="import-database" onClick={() => void importDatabase()}>
          <UploadIcon />
          {kind === 'import' ? 'Importando…' : 'Importar'}
        </Button>
      </div>
      <div className="data-clear-box data-action">
        <div>
          <div className="data-clear-label">
            <span>Limpar banco de dados</span>
            <button type="button" className="data-clear-info" aria-label="O que é apagado" title={CLEAR_HINT}>
              <InfoIcon />
            </button>
          </div>
        </div>
        <Button type="button" variant="danger" disabled={action.busy} data-testid="clear-database" onClick={() => void clearDatabase()}>
          <TrashIcon />
          {kind === 'clear' ? 'Limpando…' : 'Limpar dados'}
        </Button>
      </div>
      {notice ? <p className="data-clear-done">{notice}</p> : null}
    </section>
  );
}

function AboutSection({ info, loading, error }: { info: AppInfo | undefined; loading: boolean; error: string | null }) {
  const folder = useAction();
  return (
    <section className="card stack">
      <h2>Sobre</h2>
      <ErrorBanner message={error ?? folder.error} />
      {info ? (
        <dl className="about-info">
          <div>
            <dt>Versão</dt>
            <dd>{info.version}</dd>
          </div>
          <div>
            <dt>Electron / Chrome / Node</dt>
            <dd>
              {info.electron} / {info.chrome} / {info.node}
            </dd>
          </div>
          <div>
            <dt>Plataforma</dt>
            <dd>{info.platform}</dd>
          </div>
          <div>
            <dt>SQLite</dt>
            <dd>{info.sqliteVersion}</dd>
          </div>
          <div>
            <dt>Banco de dados</dt>
            <dd className="about-path">
              <span>{info.databasePath}</span>
              <button
                type="button"
                className="task-icon"
                title="Abrir pasta"
                aria-label="Abrir pasta do banco de dados"
                disabled={folder.busy}
                onClick={() => void folder.run(() => call('app.openDataFolder', {}))}
              >
                <FolderIcon />
              </button>
            </dd>
          </div>
        </dl>
      ) : loading ? (
        <Loading />
      ) : null}
    </section>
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

function DownloadIcon() {
  return (
    <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
      <path d="M8 2.4v7.1M5.1 6.7 8 9.6l2.9-2.9" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M3.2 11.4v1.1a.9.9 0 0 0 .9.9h7.8a.9.9 0 0 0 .9-.9v-1.1" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function UploadIcon() {
  return (
    <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
      <path d="M8 9.4V2.6M5.2 5.2 8 2.4l2.8 2.8" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M3.2 11.2v1.1a.9.9 0 0 0 .9.9h7.8a.9.9 0 0 0 .9-.9v-1.1" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function TrashIcon() {
  return (
    <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
      <path d="M3.2 4.2h9.6M6.2 4.1V3h3.6v1.1M4.4 4.2l.6 8.2h5.9l.6-8.2" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function AppearanceIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="8" cy="8" r="5.2" fill="none" stroke="currentColor" strokeWidth="1.3" />
      <path d="M8 2.8a5.2 5.2 0 0 1 0 10.4V2.8z" fill="currentColor" />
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

function ProjectsIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path d="M2.2 4.2h4.1l1.1 1.3h6.2v6.4H2.2z" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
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

function FolderIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path d="M2.25 4.25h4l1.2 1.4h6.3v6.1a.8.8 0 0 1-.8.8H3.05a.8.8 0 0 1-.8-.8Z" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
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
