import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { SaveConnectionInputSchema, type BoardColumn, type IntegrationConnection, type ProjectIntegrationBinding, type TaskProviderInfo } from '@agent-studio/contracts';
import { call } from '../api';
import { useAction, useAsync } from '../hooks';
import { Badge, Button, Empty, ErrorBanner, Field, InfoBanner, Loading, PageHeader, TableEmpty, AddCapsule, confirmAction, formatDate, pickTextFile } from '../ui';

const INTEGRATION_CATEGORIES = [{ id: 'tasks', label: 'Tarefas', providers: ['azure_devops', 'linear', 'jira'] }] as const;

type ConnectionDraft = { provider: TaskProviderInfo; connection: IntegrationConnection | null };

function groupedConnections(connections: IntegrationConnection[]) {
  return INTEGRATION_CATEGORIES.map((category) => ({
    ...category,
    items: connections.filter((connection) => (category.providers as readonly string[]).includes(connection.provider)),
  })).filter((category) => category.items.length > 0);
}

function choicesFor(categoryId: string | null, providers: TaskProviderInfo[]) {
  if (categoryId !== 'tasks') return [];
  return providers.filter((provider) => provider.id === 'azure_devops');
}

function useIntegrationSetup(onSaved: () => void) {
  const savedRef = useRef(onSaved);
  savedRef.current = onSaved;
  const [step, setStep] = useState<'category' | 'provider' | null>(null);
  const [categoryId, setCategoryId] = useState<string | null>(null);
  const [draft, setDraft] = useState<ConnectionDraft | null>(null);
  const close = () => {
    setStep(null);
    setCategoryId(null);
    setDraft(null);
  };
  return {
    step,
    categoryId,
    draft,
    busy: step !== null || draft !== null,
    start() {
      setDraft(null);
      setCategoryId(null);
      setStep('category');
    },
    selectCategory(id: string) {
      setCategoryId(id);
      setStep('provider');
    },
    selectProvider(provider: TaskProviderInfo) {
      setStep(null);
      setDraft({ provider, connection: null });
    },
    edit(provider: TaskProviderInfo, connection: IntegrationConnection) {
      setStep(null);
      setCategoryId(null);
      setDraft({ provider, connection });
    },
    saved() {
      close();
      savedRef.current();
    },
    close,
  };
}

const INVALID_INTEGRATION_JSON = 'O JSON não é válido.';

function parseIntegrationFile(text: string) {
  try {
    const parsed: unknown = JSON.parse(text);
    const data =
      parsed && typeof parsed === 'object' && 'kind' in parsed && parsed.kind === 'agent-studio/integration' && 'connection' in parsed
        ? parsed.connection
        : parsed;
    if (!data || typeof data !== 'object') throw new Error(INVALID_INTEGRATION_JSON);
    const record = data as Record<string, unknown>;
    return SaveConnectionInputSchema.parse({
      provider: record.provider,
      name: record.name,
      config: record.config ?? {},
      secret: typeof record.secret === 'string' && record.secret.trim() ? record.secret : undefined,
      allowWrite: record.allowWrite ?? false,
    });
  } catch (err) {
    if (err instanceof Error && err.message === INVALID_INTEGRATION_JSON) throw err;
    throw new Error(INVALID_INTEGRATION_JSON);
  }
}

export function AppIntegrationsSection() {
  const providers = useAsync(() => call('integrations.providers', {}), []);
  const connections = useAsync(() => call('integrations.list', {}), []);
  const info = useAsync(() => call('app.info', {}), []);
  const action = useAction();
  const saved = connections.data ?? [];
  const setup = useIntegrationSetup(connections.reload);
  const groups = groupedConnections(saved);
  const importFile = () =>
    action.run(async () => {
      const text = await pickTextFile();
      if (!text) return;
      await call('integrations.save', parseIntegrationFile(text));
      connections.reload();
    });

  return (
    <div className="settings-embed stack">
      <PageHeader
        title="Integrações"
        subtitle="A conexão fica neste computador e pode ser usada em vários projetos"
        actions={
          <>
            <Button onClick={() => void importFile()} disabled={action.busy || setup.busy}>
              <UploadIcon />
              Importar
            </Button>
            <AddCapsule onClick={setup.start} disabled={setup.busy || action.busy} label="Adicionar Integração" />
          </>
        }
      />
      {info.data && !info.data.secureStorageAvailable ? (
        <InfoBanner tone="warn">Armazenamento seguro do sistema indisponível: não é possível salvar credenciais.</InfoBanner>
      ) : null}
      <ErrorBanner message={action.error ?? providers.error ?? connections.error} onClose={action.clear} />
      <IntegrationDialogs providers={providers.data} providersLoading={providers.loading} setup={setup} />
      {(connections.loading && !connections.data) || (providers.loading && !providers.data) ? <Loading /> : null}
      {connections.data && providers.data && saved.length === 0 ? <TableEmpty>Nenhuma integração</TableEmpty> : null}
      {providers.data
        ? groups.map((group) => (
            <IntegrationTable
              key={group.id}
              label={group.label}
              rows={group.items.flatMap((connection) => {
                const provider = providers.data?.find((item) => item.id === connection.provider);
                return provider ? [{ connection, provider }] : [];
              })}
              onEdit={(provider, connection) => setup.edit(provider, connection)}
              onChanged={connections.reload}
            />
          ))
        : null}
    </div>
  );
}

export function ProjectIntegrationsSection({ projectId }: { projectId: string }) {
  const providers = useAsync(() => call('integrations.providers', {}), []);
  const connections = useAsync(() => call('integrations.list', {}), []);
  const binding = useAsync(() => call('integrations.binding', { projectId }), [projectId]);
  const columns = useAsync(() => call('columns.list', { projectId }), [projectId]);
  const info = useAsync(() => call('app.info', {}), []);
  const saved = connections.data ?? [];
  const setup = useIntegrationSetup(() => {
    connections.reload();
  });
  const [editingId, setEditingId] = useState<string | null>(null);
  const waiting =
    (connections.loading && connections.data === undefined) ||
    (providers.loading && providers.data === undefined) ||
    (binding.loading && binding.data === undefined) ||
    (columns.loading && columns.data === undefined);
  const groups = groupedConnections(saved);

  return (
    <div className="stack">
      <PageHeader
        title="Integrações"
        count={connections.data ? saved.length : undefined}
        actions={
          <AddCapsule
            onClick={setup.start}
            disabled={setup.busy || editingId !== null}
            label="Adicionar Integração"
            importItems={saved.map((connection) => ({
              id: connection.id,
              label: connection.name,
              title: providers.data?.find((item) => item.id === connection.provider)?.displayName,
            }))}
            importLabel="Importar Integração global"
            onImport={setEditingId}
          />
        }
      />
      {info.data && !info.data.secureStorageAvailable ? (
        <InfoBanner tone="warn">Armazenamento seguro do sistema indisponível: não é possível salvar credenciais.</InfoBanner>
      ) : null}
      <ErrorBanner message={providers.error ?? connections.error ?? binding.error ?? columns.error} />
      <IntegrationDialogs providers={providers.data} providersLoading={providers.loading} setup={setup} />
      {waiting ? <Loading /> : null}
      {!waiting && connections.data && saved.length === 0 ? <TableEmpty>Nenhuma integração nesse projeto</TableEmpty> : null}
      {!waiting && columns.data
        ? groups.map((group) => (
            <div key={group.id}>
              <IntegrationTable
                label={group.label}
                rows={group.items.flatMap((connection) => {
                  const provider = providers.data?.find((item) => item.id === connection.provider);
                  return provider ? [{ connection, provider, configured: binding.data?.connectionId === connection.id }] : [];
                })}
                onEdit={(_provider, connection) => setEditingId(connection.id)}
                onChanged={() => {
                  connections.reload();
                  binding.reload();
                }}
              />
              {group.items.map((connection) => {
                const provider = providers.data?.find((item) => item.id === connection.provider);
                if (!provider || editingId !== connection.id) return null;
                const bound = binding.data?.connectionId === connection.id;
                return (
                  <ProjectSettingsDialog
                    key={connection.id}
                    connection={connection}
                    provider={provider}
                    projectId={projectId}
                    initial={bound ? (binding.data ?? null) : null}
                    columns={columns.data ?? []}
                    blocked={Boolean(binding.error)}
                    onClose={() => setEditingId(null)}
                    onSaved={() => {
                      binding.reload();
                      setEditingId(null);
                    }}
                  />
                );
              })}
            </div>
          ))
        : null}
    </div>
  );
}

function ProjectSettingsDialog({
  connection,
  provider,
  projectId,
  initial,
  columns,
  blocked,
  onClose,
  onSaved,
}: {
  connection: IntegrationConnection;
  provider: TaskProviderInfo;
  projectId: string;
  initial: ProjectIntegrationBinding | null;
  columns: BoardColumn[];
  blocked: boolean;
  onClose(): void;
  onSaved(): void;
}) {
  if (provider.id !== 'azure_devops' || blocked) {
    return (
      <Dialog title={connection.name} testId="project-integration-settings" onClose={onClose} actions={<Button onClick={onClose}>Cancelar</Button>}>
        <p className="muted small">A configuração neste projeto está disponível para o Azure DevOps.</p>
      </Dialog>
    );
  }
  return (
    <ProjectBindingForm
      title={connection.name}
      projectId={projectId}
      connectionId={connection.id}
      initial={initial}
      columns={columns}
      onClose={onClose}
      onSaved={onSaved}
    />
  );
}

function ProjectBindingForm({
  title,
  projectId,
  connectionId,
  initial,
  columns,
  onClose,
  onSaved,
}: {
  title: string;
  projectId: string;
  connectionId: string;
  initial: ProjectIntegrationBinding | null;
  columns: BoardColumn[];
  onClose(): void;
  onSaved(): void;
}) {
  const action = useAction();
  const [externalProjectId, setExternalProjectId] = useState(initial?.externalProjectId ?? '');
  const [teamId, setTeamId] = useState(initial?.teamId ?? '');
  const [pushState, setPushState] = useState(initial?.pushState ?? false);
  const [importColumnId, setImportColumnId] = useState(initial?.importColumnId ?? '');
  const [columnStates, setColumnStates] = useState<Record<string, string>>(initial?.columnStates ?? {});
  const [azureProjects, setAzureProjects] = useState<{ externalId: string; name: string; key: string | null }[] | null>(null);
  const [projectsLoading, setProjectsLoading] = useState(true);
  const [teams, setTeams] = useState<{ id: string; name: string }[]>([]);
  const [teamsLoading, setTeamsLoading] = useState(Boolean(initial?.externalProjectId));
  const [states, setStates] = useState<string[]>([]);

  const projectsFor = useRef('');
  const loadProjects = (id: string) => {
    projectsFor.current = id;
    setProjectsLoading(true);
    return action.run(async () => {
      try {
        const list = await call('integrations.projects', { id });
        if (projectsFor.current === id) setAzureProjects(list);
      } finally {
        if (projectsFor.current === id) setProjectsLoading(false);
      }
    });
  };

  const detailsFor = useRef('');
  const loadTeams = (id: string, project: string) => {
    const token = `${id}:${project}`;
    detailsFor.current = token;
    setTeamsLoading(true);
    void call('integrations.states', { connectionId: id, externalProjectId: project }).then(
      (nextStates) => {
        if (detailsFor.current === token) setStates(nextStates);
      },
      () => undefined,
    );
    return action.run(async () => {
      try {
        const nextTeams = await call('integrations.teams', { connectionId: id, externalProjectId: project });
        if (detailsFor.current !== token) return;
        setTeams(nextTeams);
      } finally {
        if (detailsFor.current === token) setTeamsLoading(false);
      }
    });
  };

  useEffect(() => {
    void loadProjects(connectionId);
    // A lista de projetos acompanha a conexão aberta.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connectionId]);

  useEffect(() => {
    if (!externalProjectId) return;
    void loadTeams(connectionId, externalProjectId);
    // A lista de times acompanha o projeto escolhido.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connectionId, externalProjectId]);

  const save = () =>
    action.run(async () => {
      const columnStatesToSave = Object.fromEntries(Object.entries(columnStates).filter(([, state]) => state.trim()));
      await call('integrations.bindingSave', {
        projectId,
        connectionId,
        externalProjectId: externalProjectId || null,
        teamId: teamId || null,
        iterationId: null,
        columnStates: columnStatesToSave,
        importColumnId: importColumnId || null,
        pushState,
      });
      onSaved();
    });

  const canSave = Boolean(externalProjectId && teamId && columns.some((column) => column.id === importColumnId));
  return (
    <Dialog
      title={title}
      testId="project-integration-settings"
      onClose={onClose}
      actions={
        <>
          <Button onClick={onClose} disabled={action.busy}>
            Cancelar
          </Button>
          <Button variant="primary" type="submit" form="project-integration-fields" disabled={action.busy || !canSave}>
            Salvar
          </Button>
        </>
      }
    >
      <form
        id="project-integration-fields"
        className="stack"
        onSubmit={(event) => {
          event.preventDefault();
          if (action.busy || !canSave) return;
          void save();
        }}
      >
      <Field label="Projeto">
        <SearchSelect
          label="Projeto"
          value={externalProjectId}
          loading={projectsLoading}
          options={(azureProjects ?? []).map((project) => ({ value: project.externalId, label: project.name }))}
          onChange={(next) => {
            detailsFor.current = '';
            setExternalProjectId(next);
            setTeamId('');
            setPushState(false);
            setColumnStates({});
            setTeams([]);
            setStates([]);
            setTeamsLoading(Boolean(next));
          }}
        />
      </Field>
      <Field label="Time">
        <SearchSelect
          label="Time"
          value={teamId}
          disabled={!externalProjectId}
          loading={teamsLoading}
          options={teams.map((team) => ({ value: team.id, label: team.name }))}
          onChange={setTeamId}
        />
      </Field>
      <Field label="Coluna da importação" required>
        <select
          aria-label="Coluna da importação"
          required
          value={columns.some((column) => column.id === importColumnId) ? importColumnId : ''}
          onChange={(event) => setImportColumnId(event.target.value)}
        >
          <option value="">Selecione</option>
          {columns.map((column) => (
            <option key={column.id} value={column.id}>
              {column.name}
            </option>
          ))}
        </select>
      </Field>
      <div className="cm-toggle-row integration-push-row">
        <div>
          <strong>Atualizar o estado no Azure</strong>
          <p className="field-hint">Quando um cartão importado entra numa coluna marcada, o work item recebe o estado escolhido.</p>
        </div>
        <button type="button" role="switch" className={pushState ? 'switch on' : 'switch'} aria-checked={pushState} aria-label="Atualizar o estado no Azure" onClick={() => setPushState((current) => !current)}>
          <span />
        </button>
      </div>
      <div className="stack">
        {columns.map((column) => (
          <Field key={column.id} label={column.name}>
            <select
              aria-label={`Estado de ${column.name}`}
              value={columnStates[column.id] ?? ''}
              onChange={(event) => setColumnStates((current) => ({ ...current, [column.id]: event.target.value }))}
            >
              <option value="">Não atualiza</option>
              {states.map((state) => (
                <option key={state} value={state}>
                  {state}
                </option>
              ))}
            </select>
          </Field>
        ))}
      </div>
      <ErrorBanner message={action.error} onClose={action.clear} />
      </form>
    </Dialog>
  );
}

function IntegrationDialogs({
  providers,
  providersLoading,
  setup,
}: {
  providers: TaskProviderInfo[] | undefined;
  providersLoading: boolean;
  setup: ReturnType<typeof useIntegrationSetup>;
}) {
  const choices = choicesFor(setup.categoryId, providers ?? []);
  return (
    <>
      {setup.step === 'category' ? (
        <Dialog
          title="Tipo de integração"
          testId="integration-category"
          onClose={setup.close}
          actions={<Button onClick={setup.close}>Cancelar</Button>}
        >
          <div className="integration-choices">
            {INTEGRATION_CATEGORIES.map((category) => (
              <button key={category.id} type="button" className="integration-choice" onClick={() => setup.selectCategory(category.id)}>
                {category.label}
              </button>
            ))}
          </div>
        </Dialog>
      ) : null}
      {setup.step === 'provider' ? (
        <Dialog
          title="Adicionar integração"
          testId="integration-picker"
          onClose={setup.close}
          actions={<Button onClick={setup.close}>Cancelar</Button>}
        >
          <div className="integration-choices">
            {choices.map((provider) => (
              <button key={provider.id} type="button" className="integration-choice" onClick={() => setup.selectProvider(provider)}>
                {provider.displayName}
              </button>
            ))}
          </div>
          {providersLoading ? <Loading /> : null}
          {!providersLoading && choices.length === 0 ? <Empty title="Nenhuma integração" /> : null}
        </Dialog>
      ) : null}
      {setup.draft ? (
        <ConnectionForm
          key={setup.draft.connection?.id ?? setup.draft.provider.id}
          provider={setup.draft.provider}
          connection={setup.draft.connection}
          onDone={setup.saved}
        />
      ) : null}
    </>
  );
}

const SAVED_SECRET_MASK = '••••••••••••';

export function SearchSelect({ label, value, options, disabled, loading = false, onChange }: { label: string; value: string; options: { value: string; label: string }[]; disabled?: boolean; loading?: boolean; onChange(value: string): void }) {
  const selected = options.find((option) => option.value === value);
  const [query, setQuery] = useState(selected?.label ?? '');
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const menuRef = useRef<HTMLUListElement>(null);
  useEffect(() => {
    if (!editing) setQuery(selected?.label ?? '');
  }, [editing, selected?.label]);
  useLayoutEffect(() => {
    if (!open || editing) return;
    const menu = menuRef.current;
    const target =
      menu?.querySelector<HTMLElement>('[aria-selected="true"]') ??
      [...(menu?.querySelectorAll<HTMLElement>('[role="option"]') ?? [])].find((option) => option.textContent?.trim().endsWith('(atual)'));
    const item = target?.closest('li');
    if (!menu || !item) return;
    menu.scrollTop = Math.max(0, item.offsetTop - menu.clientHeight / 2 + item.clientHeight / 2);
  }, [open, editing, value, options]);
  const blocked = disabled || loading;
  const needle = editing ? query.trim().toLocaleLowerCase('pt-BR') : '';
  const visible = options.filter((option) => option.label.toLocaleLowerCase('pt-BR').includes(needle));
  return (
    <div className="search-select">
      <input
        role="combobox"
        aria-label={label}
        aria-expanded={open}
        aria-busy={loading}
        disabled={blocked}
        value={loading ? '' : query}
        placeholder={loading ? 'Carregando...' : options.length === 0 ? 'Nenhum registro...' : 'Selecione'}
        onFocus={(event) => {
          setOpen(true);
          setEditing(false);
          event.currentTarget.select();
        }}
        onChange={(event) => {
          setQuery(event.target.value);
          setEditing(true);
          setOpen(true);
          if (!event.target.value.trim()) onChange('');
        }}
        onBlur={() => {
          window.setTimeout(() => {
            setOpen(false);
            setEditing(false);
            setQuery(selected?.label ?? '');
          }, 120);
        }}
        onKeyDown={(event) => {
          if (event.key === 'Escape') setOpen(false);
        }}
      />
      {!blocked && (value || query.trim()) ? (
        <button
          type="button"
          className="search-select-clear"
          aria-label={`Limpar ${label}`}
          onMouseDown={(event) => {
            event.preventDefault();
            setQuery('');
            setEditing(false);
            setOpen(false);
            onChange('');
          }}
        >
          ×
        </button>
      ) : null}
      {open && !blocked ? (
        <ul ref={menuRef} className="search-select-menu" role="listbox">
          {visible.length === 0 ? <li className="muted">Nenhum registro...</li> : null}
          {visible.map((option) => (
            <li key={option.value}>
              <button
                type="button"
                role="option"
                aria-selected={option.value === value}
                className={option.value === value ? 'active' : undefined}
                onMouseDown={(event) => {
                  event.preventDefault();
                  onChange(option.value);
                  setQuery(option.label);
                  setOpen(false);
                }}
              >
                {option.label}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function ConnectionForm({ provider, connection, onDone }: { provider: TaskProviderInfo; connection: IntegrationConnection | null; onDone(): void }) {
  const [name, setName] = useState(connection?.name ?? provider.displayName);
  const [config, setConfig] = useState<Record<string, string>>(connection?.config ?? {});
  const [secret, setSecret] = useState(connection?.hasSecret ? SAVED_SECRET_MASK : '');
  const action = useAction();
  const missing = provider.configFields.filter((field) => field.required && !config[field.key]?.trim());
  const keptSecret = connection?.hasSecret === true && (secret === SAVED_SECRET_MASK || secret === '');
  const needsSecret = !connection?.hasSecret && !secret;

  const save = () =>
    action.run(async () => {
      await call('integrations.save', {
        id: connection?.id,
        provider: provider.id,
        name,
        config,
        secret: keptSecret ? undefined : secret || undefined,
        allowWrite: false,
      });
      setSecret('');
      onDone();
    });

  return (
    <Dialog
      title={provider.displayName}
      testId="integration-form"
      onClose={onDone}
      actions={
        <>
          <Button onClick={onDone} disabled={action.busy}>
            Cancelar
          </Button>
          <Button variant="primary" type="submit" form="integration-form-fields" disabled={action.busy || !name.trim() || missing.length > 0 || needsSecret}>
            Salvar
          </Button>
        </>
      }
    >
      <form
        id="integration-form-fields"
        className="stack"
        onSubmit={(event) => {
          event.preventDefault();
          if (action.busy || !name.trim() || missing.length > 0 || needsSecret) return;
          void save();
        }}
      >
        <Field label="Nome da conexão" required>
          <input value={name} onChange={(event) => setName(event.target.value)} maxLength={120} />
        </Field>
        {provider.configFields.map((field) => (
          <Field key={field.key} label={field.label} required={field.required}>
            <input value={config[field.key] ?? ''} placeholder={field.placeholder} onChange={(event) => setConfig({ ...config, [field.key]: event.target.value })} />
          </Field>
        ))}
        <Field label={provider.secretLabel} required={!connection?.hasSecret} hint={connection?.hasSecret ? 'Já existe uma credencial salva. Preencha apenas para substituí-la.' : 'Será cifrada pelo sistema operacional.'}>
          <input
            type="password"
            autoComplete="off"
            value={secret}
            onFocus={() => {
              if (secret === SAVED_SECRET_MASK) setSecret('');
            }}
            onBlur={() => {
              if (connection?.hasSecret && secret === '') setSecret(SAVED_SECRET_MASK);
            }}
            onChange={(event) => setSecret(event.target.value)}
          />
        </Field>
        <a className="small" href={provider.docsUrl} target="_blank" rel="noreferrer">
          Como gerar a credencial (documentação oficial)
        </a>
        <ErrorBanner message={action.error} onClose={action.clear} />
      </form>
    </Dialog>
  );
}

function Dialog({ title, testId, onClose, actions, children }: { title: string; testId: string; onClose(): void; actions?: ReactNode; children: ReactNode }) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="confirm-backdrop" onMouseDown={onClose}>
      <div className="form-dialog" role="dialog" aria-modal="true" aria-labelledby={testId} data-testid={testId} onMouseDown={(event) => event.stopPropagation()}>
        <div className="form-dialog-head">
          <h2 id={testId}>{title}</h2>
          <button type="button" className="confirm-close" aria-label="Fechar" onClick={onClose}>
            <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
              <path d="M4.5 4.5 11.5 11.5M11.5 4.5 4.5 11.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
            </svg>
          </button>
        </div>
        <div className="form-dialog-body stack">{children}</div>
        {actions ? <div className="form-dialog-actions">{actions}</div> : null}
      </div>
    </div>
  );
}

function IntegrationTable({
  label,
  rows,
  onEdit,
  onChanged,
}: {
  label: string;
  rows: { connection: IntegrationConnection; provider: TaskProviderInfo; configured?: boolean }[];
  onEdit(provider: TaskProviderInfo, connection: IntegrationConnection): void;
  onChanged(): void;
}) {
  if (rows.length === 0) return null;
  return (
    <section className="integration-group" aria-label={label}>
      <h3 className="integration-category">
        {label}
        <Badge>{rows.length}</Badge>
      </h3>
      <div className="task-table integration-table">
        <div className="task-table-head">
          <span>Tipo</span>
          <span>Nome</span>
          <span>Última validação</span>
          <span />
        </div>
        {rows.map((row) => (
          <IntegrationRow key={row.connection.id} {...row} onEdit={() => onEdit(row.provider, row.connection)} onChanged={onChanged} />
        ))}
      </div>
    </section>
  );
}

function IntegrationRow({
  connection,
  provider,
  configured,
  onEdit,
  onChanged,
}: {
  connection: IntegrationConnection;
  provider: TaskProviderInfo;
  configured?: boolean;
  onEdit(): void;
  onChanged(): void;
}) {
  const action = useAction();
  const connected = connection.status === 'connected';
  const authenticated = connection.hasSecret;
  const test = () =>
    action.run(async () => {
      await call('integrations.test', { id: connection.id });
      onChanged();
    });
  const remove = () => {
    void (async () => {
      const ok = await confirmAction(`A conexão “${connection.name}” será removida. A credencial cifrada também será apagada. Tarefas já importadas permanecem.`, {
        title: 'Excluir conexão',
      });
      if (!ok) return;
      await action.run(async () => {
        await call('integrations.delete', { id: connection.id });
        onChanged();
      });
    })();
  };
  return (
    <>
      <div className="task-row">
        <span className="ellipsis">{provider.displayName}</span>
        <span className="ellipsis">
          {connection.name}
          {configured ? <span className="muted"> · Configurada</span> : null}
        </span>
        <span className="ellipsis">{formatDate(connection.lastTestedAt)}</span>
        <div className="task-actions">
          <button type="button" className="task-icon" title="Testar conexão" aria-label={`Testar conexão ${connection.name}`} disabled={action.busy} onClick={() => void test()}>
            <TestIcon />
          </button>
          <span className={`task-icon integration-state ${connected ? 'on' : 'off'}`} title={connected ? 'Conectado' : 'Desconectado'} aria-label={connected ? 'Conectado' : 'Desconectado'}>
            <StatusIcon connected={connected} />
          </span>
          <span className={`task-icon integration-state ${authenticated ? 'on' : 'off'}`} title={authenticated ? 'Autenticado' : 'Não autenticado'} aria-label={authenticated ? 'Autenticado' : 'Não autenticado'}>
            <AuthIcon />
          </span>
          <button type="button" className="task-icon" title="Editar" aria-label={`Editar ${connection.name}`} onClick={onEdit}>
            <PencilIcon />
          </button>
          <button type="button" className="task-icon danger" title="Excluir" aria-label={`Excluir ${connection.name}`} disabled={action.busy} onClick={remove}>
            <TrashIcon />
          </button>
        </div>
      </div>
      {action.error ? (
        <div className="integration-row-error">
          <ErrorBanner message={action.error} onClose={action.clear} />
        </div>
      ) : null}
    </>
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

function TestIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path d="M6.1 2.2v2.7M9.9 2.2v2.7" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
      <path d="M3.8 5.1h8.4v2.2a4.2 4.2 0 0 1-8.4 0Z" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
      <path d="M8 11.5v2.3" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
    </svg>
  );
}

function StatusIcon({ connected }: { connected: boolean }) {
  return connected ? (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="8" cy="8" r="5.2" fill="none" stroke="currentColor" strokeWidth="1.3" />
      <path d="M5.4 8.1 7.1 9.8 10.7 6.2" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  ) : (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="8" cy="8" r="5.2" fill="none" stroke="currentColor" strokeWidth="1.3" />
      <path d="M5.6 5.6 10.4 10.4M10.4 5.6 5.6 10.4" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
    </svg>
  );
}

function AuthIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="8" cy="5.5" r="2.2" fill="none" stroke="currentColor" strokeWidth="1.3" />
      <path d="M3.6 12.8c.8-2.2 2.4-3.3 4.4-3.3s3.6 1.1 4.4 3.3" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
    </svg>
  );
}

function PencilIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path d="M9.2 3.3 12.7 6.8 6.1 13.4 2.4 13.6 2.6 9.9Z" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
      <path d="M8.2 4.3 11.7 7.8" fill="none" stroke="currentColor" strokeWidth="1.3" />
    </svg>
  );
}

function TrashIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path d="M3.2 4.2h9.6M6.2 4.2V2.8h3.6v1.4M4.2 4.2l.6 9h6.4l.6-9" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
