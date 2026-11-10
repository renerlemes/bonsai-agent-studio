import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { BoardColumn, IntegrationConnection, ProjectIntegrationBinding, TaskProviderInfo } from '@agent-studio/contracts';
import { call } from '../api';
import { useAction, useAsync } from '../hooks';
import { Badge, Button, Empty, ErrorBanner, Field, InfoBanner, Loading, PageHeader, confirmAction, formatDate } from '../ui';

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

export function AppIntegrationsSection() {
  const providers = useAsync(() => call('integrations.providers', {}), []);
  const connections = useAsync(() => call('integrations.list', {}), []);
  const info = useAsync(() => call('app.info', {}), []);
  const saved = connections.data ?? [];
  const setup = useIntegrationSetup(connections.reload);
  const groups = groupedConnections(saved);

  return (
    <div className="settings-embed stack">
      <PageHeader
        title="Integrações"
        subtitle="A conexão fica neste computador e pode ser usada em vários projetos."
        actions={
          <Button variant="primary" onClick={setup.start} disabled={setup.busy}>
            + Adicionar
          </Button>
        }
      />
      {info.data && !info.data.secureStorageAvailable ? (
        <InfoBanner tone="warn">Armazenamento seguro do sistema indisponível: não é possível salvar credenciais.</InfoBanner>
      ) : null}
      <ErrorBanner message={providers.error ?? connections.error} />
      <IntegrationDialogs providers={providers.data} providersLoading={providers.loading} setup={setup} />
      {(connections.loading && !connections.data) || (providers.loading && !providers.data) ? <Loading /> : null}
      {connections.data && providers.data && saved.length === 0 ? <Empty title="Nenhuma integração" /> : null}
      {providers.data
        ? groups.map((group) => (
            <section key={group.id} className="integration-group" aria-label={group.label}>
              <h3 className="integration-category">{group.label}</h3>
              {group.items.map((connection) => {
                const provider = providers.data?.find((item) => item.id === connection.provider);
                return provider ? (
                  <ConnectionCard
                    key={connection.id}
                    connection={connection}
                    provider={provider}
                    onEdit={() => setup.edit(provider, connection)}
                    onChanged={connections.reload}
                  />
                ) : null;
              })}
            </section>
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
        subtitle="As conexões deste computador. Editar abre o projeto, o time, a coluna da importação e as colunas."
        actions={
          <Button variant="primary" onClick={setup.start} disabled={setup.busy}>
            + Adicionar
          </Button>
        }
      />
      {info.data && !info.data.secureStorageAvailable ? (
        <InfoBanner tone="warn">Armazenamento seguro do sistema indisponível: não é possível salvar credenciais.</InfoBanner>
      ) : null}
      <ErrorBanner message={providers.error ?? connections.error ?? binding.error ?? columns.error} />
      <IntegrationDialogs providers={providers.data} providersLoading={providers.loading} setup={setup} />
      {waiting ? <Loading /> : null}
      {!waiting && connections.data && saved.length === 0 ? <Empty title="Nenhuma integração" /> : null}
      {!waiting && columns.data
        ? groups.map((group) => (
            <section key={group.id} className="integration-group" aria-label={group.label}>
              <h3 className="integration-category">{group.label}</h3>
              {group.items.map((connection) => {
                const provider = providers.data?.find((item) => item.id === connection.provider);
                if (!provider) return null;
                const bound = binding.data?.connectionId === connection.id;
                const editing = editingId === connection.id;
                return (
                  <div key={connection.id} className="card stack">
                    <div className="row between">
                      <div>
                        <h3>{connection.name}</h3>
                        <div className="muted small">{provider.displayName}</div>
                      </div>
                      {bound ? <Badge tone="success">Configurada</Badge> : null}
                    </div>
                    <ConnectionCommands
                      connection={connection}
                      removeLabel="Excluir"
                      onEdit={() => setEditingId(connection.id)}
                      onChanged={() => {
                        connections.reload();
                        binding.reload();
                      }}
                    />
                    {editing ? (
                      <ProjectSettingsDialog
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
                    ) : null}
                  </div>
                );
              })}
            </section>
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

function ConnectionCommands({ connection, onEdit, onChanged, removeLabel }: { connection: IntegrationConnection; onEdit(): void; onChanged(): void; removeLabel: string }) {
  const action = useAction();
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
      <ErrorBanner message={action.error} onClose={action.clear} />
      <div className="row gap wrap">
        <Button onClick={() => void test()} disabled={action.busy}>
          Testar conexão
        </Button>
        <Button onClick={onEdit}>Editar</Button>
        <Button variant="danger" onClick={remove} disabled={action.busy}>
          {removeLabel}
        </Button>
      </div>
    </>
  );
}

function ConnectionCard({ connection, provider, onEdit, onChanged }: { connection: IntegrationConnection; provider: TaskProviderInfo; onEdit(): void; onChanged(): void }) {
  return (
    <div className="card stack">
      <div className="row between">
        <div>
          <h3>{connection.name}</h3>
          <div className="muted small">
            {provider.displayName} · {connection.lastTestedAt ? `testado em ${formatDate(connection.lastTestedAt)}` : 'nunca testado'}
          </div>
        </div>
        <span className="row gap">
          <Badge tone={connection.status === 'connected' ? 'success' : connection.status === 'error' ? 'danger' : 'neutral'}>
            {connection.status === 'connected' ? 'Conectado' : connection.status === 'error' ? 'Erro' : 'Não testado'}
          </Badge>
          <Badge>{connection.hasSecret ? 'Credencial salva' : 'Sem credencial'}</Badge>
        </span>
      </div>
      <ConnectionCommands connection={connection} onEdit={onEdit} onChanged={onChanged} removeLabel="Remover" />
    </div>
  );
}
