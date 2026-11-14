import { useEffect, useRef, useState, type ReactNode } from 'react';
import { SaveConnectionInputSchema, type BoardColumn, type IntegrationConnection, type ProjectIntegrationBinding, type TaskProviderInfo } from '@agent-studio/contracts';
import { call, errorMessage } from '../api';
import { useApp } from '../app-context';
import { useAction, useAsync } from '../hooks';
import { AzureDevOpsIcon, LinearIcon } from '../icons';
import {
  Badge,
  Button,
  ErrorBanner,
  Field,
  ImportIcon,
  InfoBanner,
  Loading,
  MenuSelect,
  PasswordInput,
  PageHeader,
  PencilIcon,
  TableEmpty,
  TrashIcon,
  AddCapsule,
  confirmAction,
  formatDate,
  projectNames,
  pickTextFile,
} from '../ui';

const INTEGRATION_CATEGORIES = [{ id: 'tasks', label: 'Tarefas', typeLabel: 'Tarefa', providers: ['azure_devops', 'linear', 'jira'] }] as const;

type ConnectionDraft = { provider: TaskProviderInfo; connection: IntegrationConnection | null };

function integrationImportItems(globals: IntegrationConnection[], saved: IntegrationConnection[], providers: TaskProviderInfo[]) {
  const typeOf = (providerId: string) => providers.find((item) => item.id === providerId)?.displayName ?? providerId;
  const iconOf = (providerId: string) => {
    if (providerId === 'azure_devops') return <AzureDevOpsIcon />;
    if (providerId === 'linear') return <LinearIcon />;
    return undefined;
  };
  const typeGroup = (providerId: string) => INTEGRATION_CATEGORIES.find((category) => (category.providers as readonly string[]).includes(providerId))?.label ?? 'Integração';
  return globals
    .filter((connection) => (connection.provider === 'azure_devops' || connection.provider === 'linear') && !saved.some((item) => item.id === connection.id))
    .sort((a, b) => typeGroup(a.provider).localeCompare(typeGroup(b.provider), 'pt') || typeOf(a.provider).localeCompare(typeOf(b.provider), 'pt') || a.name.localeCompare(b.name, 'pt'))
    .map((connection) => ({
      id: connection.id,
      label: typeOf(connection.provider),
      description: connection.name,
      group: typeGroup(connection.provider),
      icon: iconOf(connection.provider),
    }));
}

function groupedConnections(connections: IntegrationConnection[]) {
  return INTEGRATION_CATEGORIES.map((category) => ({
    ...category,
    items: connections.filter((connection) => (category.providers as readonly string[]).includes(connection.provider)),
  })).filter((category) => category.items.length > 0);
}

function bindingConfigured(providerId: string, binding: ProjectIntegrationBinding | null, columns: { id: string }[]): boolean {
  if (!binding?.externalProjectId || !columns.some((column) => column.id === binding.importColumnId)) return false;
  if (providerId === 'azure_devops') return Boolean(binding.teamId);
  return providerId === 'linear';
}

function integrationKind(provider: TaskProviderInfo): string {
  const category = INTEGRATION_CATEGORIES.find((item) => (item.providers as readonly string[]).includes(provider.id));
  return `${category?.typeLabel ?? 'Integração'} - ${provider.displayName}`;
}

const statesInflight = new Map<string, Promise<string[]>>();

function loadStatesOnce(connectionId: string, externalProjectId: string): Promise<string[]> {
  const token = `${connectionId}:${externalProjectId}`;
  const current = statesInflight.get(token);
  if (current) return current;
  const request = call('integrations.states', { connectionId, externalProjectId }).finally(() => {
    if (statesInflight.get(token) === request) statesInflight.delete(token);
  });
  statesInflight.set(token, request);
  return request;
}

function withSavedOption(options: { id: string; label: string }[], id: string, name: string): { id: string; label: string }[] {
  if (!id || !name || options.some((option) => option.id === id)) return options;
  return [{ id, label: name }, ...options];
}


function choicesFor(categoryId: string | null, providers: TaskProviderInfo[]) {
  if (categoryId !== 'tasks') return [];
  const offered = ['azure_devops', 'linear'] as const;
  return offered.flatMap((id) => {
    const provider = providers.find((item) => item.id === id);
    return provider ? [provider] : [];
  });
}

function useIntegrationSetup(onSaved: (created?: IntegrationConnection) => void) {
  const savedRef = useRef(onSaved);
  savedRef.current = onSaved;
  const [step, setStep] = useState<'pick' | null>(null);
  const [draft, setDraft] = useState<ConnectionDraft | null>(null);
  const close = () => {
    setStep(null);
    setDraft(null);
  };
  return {
    step,
    draft,
    busy: step !== null || draft !== null,
    start() {
      setDraft(null);
      setStep('pick');
    },
    selectProvider(provider: TaskProviderInfo) {
      setStep(null);
      setDraft({ provider, connection: null });
    },
    edit(provider: TaskProviderInfo, connection: IntegrationConnection) {
      setStep(null);
      setDraft({ provider, connection });
    },
    saved(created?: IntegrationConnection) {
      close();
      savedRef.current(created);
    },
    close,
  };
}

const INVALID_INTEGRATION_JSON = 'O JSON não é válido.';

function parseIntegrationFile(text: string) {
  try {
    const parsed: unknown = JSON.parse(text);
    const data = parsed && typeof parsed === 'object' && 'kind' in parsed && parsed.kind === 'agent-studio/integration' && 'connection' in parsed ? parsed.connection : parsed;
    if (!data || typeof data !== 'object') throw new Error(INVALID_INTEGRATION_JSON);
    const record = data as Record<string, unknown>;
    return SaveConnectionInputSchema.parse({
      provider: record.provider,
      name: record.name,
      config: record.config ?? {},
      secret: typeof record.secret === 'string' && record.secret.trim() ? record.secret : undefined,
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
  const setup = useIntegrationSetup(() => {
    connections.reload();
  });
  const groups = groupedConnections(saved);
  const importFile = async () => {
    const text = await pickTextFile();
    if (!text) return;
    await action.run(async () => {
      const created = await call('integrations.save', parseIntegrationFile(text));
      if (created) connections.reload();
    });
  };

  return (
    <div className="settings-embed stack">
      <PageHeader
        title="Integrações"
        subtitle="A conexão fica neste computador e pode ser usada em vários projetos"
        actions={
          <>
            <Button onClick={() => void importFile()} disabled={action.busy || setup.busy}>
              <ImportIcon />
              Importar
            </Button>
            <AddCapsule onClick={setup.start} disabled={setup.busy || action.busy} label="Adicionar Integração" />
          </>
        }
      />
      {info.data && !info.data.secureStorageAvailable ? <InfoBanner tone="warn">Armazenamento seguro do sistema indisponível: não é possível salvar credenciais.</InfoBanner> : null}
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
  const connections = useAsync(() => call('integrations.projectList', { projectId }), [projectId]);
  const globals = useAsync(() => call('integrations.list', {}), []);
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
            importItems={integrationImportItems(globals.data ?? [], saved, providers.data ?? [])}
            importLabel="Importar Integração global"
            onImport={(id) => {
              void call('integrations.link', { projectId, connectionId: id }).then((result) => {
                connections.reload();
                setEditingId(result.connection.id);
              });
            }}
          />
        }
      />
      {info.data && !info.data.secureStorageAvailable ? <InfoBanner tone="warn">Armazenamento seguro do sistema indisponível: não é possível salvar credenciais.</InfoBanner> : null}
      <ErrorBanner message={providers.error ?? connections.error ?? binding.error ?? columns.error} />
      <IntegrationDialogs providers={providers.data} providersLoading={providers.loading} setup={setup} projectId={projectId} />
      {waiting ? <Loading /> : null}
      {!waiting && connections.data && saved.length === 0 ? <TableEmpty>Nenhuma integração neste projeto</TableEmpty> : null}
      {!waiting && columns.data
        ? groups.map((group) => (
            <div key={group.id}>
              <IntegrationTable
                label={group.label}
                rows={group.items
                  .flatMap((connection) => {
                    const provider = providers.data?.find((item) => item.id === connection.provider);
                    const bound = binding.data?.find((item) => item.connectionId === connection.id) ?? null;
                    return provider ? [{ connection, provider, configured: bindingConfigured(provider.id, bound, columns.data ?? []) }] : [];
                  })
                  .sort((a, b) => {
                    const type = a.provider.displayName.localeCompare(b.provider.displayName, 'pt', { sensitivity: 'base' });
                    if (type !== 0) return type;
                    return a.connection.name.localeCompare(b.connection.name, 'pt', { sensitivity: 'base' });
                  })}
                onEdit={(provider, connection) => setup.edit(provider, connection)}
                onConfigure={(_provider, connection) => setEditingId(connection.id)}
                onChanged={() => {
                  connections.reload();
                  binding.reload();
                }}
                projectId={projectId}
              />
              {group.items.map((connection) => {
                const provider = providers.data?.find((item) => item.id === connection.provider);
                if (!provider || editingId !== connection.id) return null;
                const bound = binding.data?.find((item) => item.connectionId === connection.id) ?? null;
                return (
                  <ProjectSettingsDialog
                    key={connection.id}
                    connection={connection}
                    provider={provider}
                    projectId={projectId}
                    initial={bound}
                    columns={columns.data ?? []}
                    blocked={Boolean(binding.error)}
                    onClose={() => setEditingId(null)}
                    onSaved={() => {
                      connections.reload();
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

const SAVED_SECRET_MASK = '••••••••••••';

function configReady(provider: TaskProviderInfo, config: Record<string, string>): boolean {
  return !provider.configFields.some((field) => field.required && !config[field.key]?.trim());
}

async function persistProjectConfig(projectId: string, connection: IntegrationConnection, config: Record<string, string>): Promise<void> {
  if (JSON.stringify(config) === JSON.stringify(connection.config)) return;
  await call('integrations.save', {
    id: connection.id,
    provider: connection.provider,
    name: connection.name,
    config,
    projectId,
  });
}

function ProjectConfigFields({ provider, config, setConfig }: { provider: TaskProviderInfo; config: Record<string, string>; setConfig(value: Record<string, string>): void }) {
  if (provider.configFields.length === 0) return null;
  return (
    <>
      {provider.configFields.map((field) => (
        <Field key={field.key} label={field.label} required={field.required}>
          <input value={config[field.key] ?? ''} placeholder={field.placeholder} onChange={(event) => setConfig({ ...config, [field.key]: event.target.value })} />
        </Field>
      ))}
    </>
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
  if (blocked) {
    return (
      <Dialog title={connection.name} description={integrationKind(provider)} testId="project-integration-settings" onClose={onClose} actions={<Button onClick={onClose}>Cancelar</Button>}>
        <p className="muted small">Não foi possível carregar a configuração desta integração.</p>
      </Dialog>
    );
  }
  if (provider.id === 'linear') {
    return <LinearBindingForm title={connection.name} description={integrationKind(provider)} projectId={projectId} connection={connection} initial={initial} columns={columns} onClose={onClose} onSaved={onSaved} />;
  }
  if (provider.id !== 'azure_devops') {
    return (
      <ProjectNameForm title={connection.name} description={integrationKind(provider)} projectId={projectId} connection={connection} provider={provider} note="A configuração neste projeto está disponível para o Azure DevOps e a Linear." onClose={onClose} onSaved={onSaved} />
    );
  }
  return <ProjectBindingForm title={connection.name} description={integrationKind(provider)} projectId={projectId} connection={connection} initial={initial} columns={columns} onClose={onClose} onSaved={onSaved} />;
}

function ProjectNameForm({
  title,
  description,
  projectId,
  connection,
  provider,
  note,
  onClose,
  onSaved,
}: {
  title: string;
  description: string;
  projectId: string;
  connection: IntegrationConnection;
  provider: TaskProviderInfo;
  note?: string;
  onClose(): void;
  onSaved(): void;
}) {
  const action = useAction();
  const [config, setConfig] = useState<Record<string, string>>({ ...connection.config });
  const ready = configReady(provider, config);
  const save = () =>
    action.run(async () => {
      await persistProjectConfig(projectId, connection, config);
      onSaved();
    });
  return (
    <Dialog
      title={title}
      description={description}
      testId="project-integration-settings"
      onClose={onClose}
      actions={
        <>
          <Button onClick={onClose} disabled={action.busy}>
            Cancelar
          </Button>
          <Button variant="primary" type="submit" form="project-name-fields" disabled={action.busy || !ready}>
            Salvar
          </Button>
        </>
      }>
      <form
        id="project-name-fields"
        className="stack"
        onSubmit={(event) => {
          event.preventDefault();
          if (action.busy || !ready) return;
          void save();
        }}>
        <ProjectConfigFields provider={provider} config={config} setConfig={setConfig} />
        {note ? <p className="muted small">{note}</p> : null}
        <ErrorBanner message={action.error} onClose={action.clear} />
      </form>
    </Dialog>
  );
}

function LinearBindingForm({
  title,
  description,
  projectId,
  connection,
  initial,
  columns,
  onClose,
  onSaved,
}: {
  title: string;
  description: string;
  projectId: string;
  connection: IntegrationConnection;
  initial: ProjectIntegrationBinding | null;
  columns: BoardColumn[];
  onClose(): void;
  onSaved(): void;
}) {
  const connectionId = connection.id;
  const action = useAction();
  const [externalProjectId, setExternalProjectId] = useState(initial?.externalProjectId ?? '');
  const [projectName, setProjectName] = useState(initial?.externalProjectName ?? '');
  const [importColumnId, setImportColumnId] = useState(initial?.importColumnId ?? '');
  const [pushState, setPushState] = useState(initial?.pushState ?? false);
  const [columnStates, setColumnStates] = useState<Record<string, string>>(initial?.columnStates ?? {});
  const [draftColumnId, setDraftColumnId] = useState('');
  const [draftAction, setDraftAction] = useState('');
  const [projects, setProjects] = useState<{ externalId: string; name: string }[] | null>(null);
  const [projectsLoading, setProjectsLoading] = useState(Boolean(initial?.externalProjectId && !initial.externalProjectName));
  const [states, setStates] = useState<string[]>([]);
  const [statesProjectId, setStatesProjectId] = useState('');
  const [statesLoading, setStatesLoading] = useState(false);
  const projectsFor = useRef('');

  const loadProjects = () => {
    projectsFor.current = connectionId;
    setProjectsLoading(true);
    return action.run(async () => {
      try {
        const list = await call('integrations.projects', { id: connectionId });
        if (projectsFor.current !== connectionId) return;
        setProjects(list);
        setProjectName((current) => list.find((project) => project.externalId === externalProjectId)?.name ?? current);
      } catch (err) {
        if (projectsFor.current === connectionId) projectsFor.current = '';
        throw err;
      } finally {
        setProjectsLoading(false);
      }
    });
  };

  const ensureStates = () => {
    if (!externalProjectId || statesLoading || statesProjectId === externalProjectId) return;
    const project = externalProjectId;
    setStatesLoading(true);
    void loadStatesOnce(connectionId, project)
      .then(
        (nextStates) => {
          setStates(nextStates);
          setStatesProjectId(project);
        },
        () => undefined,
      )
      .finally(() => setStatesLoading(false));
  };

  useEffect(() => {
    if (externalProjectId && !projectName) void loadProjects();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const columnReady = columns.some((column) => column.id === importColumnId);
  const ready = Boolean(externalProjectId) && columnReady;
  const knownStates = statesProjectId === externalProjectId ? states : [];
  const mappings = [
    ...columns.filter((column) => (columnStates[column.id] ?? '').trim()).map((column) => ({ id: column.id, column: column.name, action: columnStates[column.id]!.trim() })),
    ...Object.entries(columnStates)
      .filter(([id, state]) => state.trim() && !columns.some((column) => column.id === id))
      .map(([id, state]) => ({ id, column: id, action: state.trim() })),
  ];
  const addMapping = () => {
    if (!draftColumnId || !draftAction.trim()) return;
    setColumnStates((current) => ({ ...current, [draftColumnId]: draftAction.trim() }));
    setDraftColumnId('');
    setDraftAction('');
  };
  const removeMapping = (id: string) => {
    setColumnStates((current) => {
      const next = { ...current };
      delete next[id];
      return next;
    });
  };
  const save = () =>
    action.run(async () => {
      const columnStatesToSave = Object.fromEntries(Object.entries(columnStates).filter(([, state]) => state.trim()));
      await call('integrations.bindingSave', {
        projectId,
        connectionId,
        externalProjectId: externalProjectId || null,
        externalProjectName: projectName || null,
        teamId: null,
        teamName: null,
        iterationId: null,
        columnStates: columnStatesToSave,
        importColumnId: importColumnId || null,
        pushState,
      });
      onSaved();
    });

  return (
    <Dialog
      title={title}
      description={description}
      testId="project-integration-settings"
      onClose={onClose}
      actions={
        <>
          <Button onClick={onClose} disabled={action.busy}>
            Cancelar
          </Button>
          <Button variant="primary" type="submit" form="linear-integration-fields" disabled={action.busy || !ready}>
            Salvar
          </Button>
        </>
      }>
      <form
        id="linear-integration-fields"
        className="stack"
        onSubmit={(event) => {
          event.preventDefault();
          if (action.busy || !ready) return;
          void save();
        }}>
        <Field label="Projeto" required>
          <MenuSelect
            searchable
            label="Projeto"
            value={externalProjectId}
            loading={projectsLoading}
            options={withSavedOption(
              (projects ?? []).map((project) => ({ id: project.externalId, label: project.name })),
              externalProjectId,
              projectName,
            )}
            onOpen={() => {
              if (!projects && projectsFor.current !== connectionId) void loadProjects();
            }}
            onChange={(next) => {
              const picked = projects?.find((project) => project.externalId === next);
              setExternalProjectId(next);
              setProjectName(picked?.name ?? '');
              setStates([]);
              setStatesProjectId('');
              setColumnStates({});
              setDraftColumnId('');
              setDraftAction('');
            }}
          />
        </Field>
        <Field label="Coluna inicial" required>
          <MenuSelect
            label="Coluna inicial"
            value={columnReady ? importColumnId : ''}
            options={columns.map((column) => ({ id: column.id, label: column.name }))}
            onChange={setImportColumnId}
          />
        </Field>
        <Field label="Atualizar o estado no Linear">
          <div className="theme-segment" role="radiogroup" aria-label="Atualizar o estado no Linear">
            <button type="button" role="radio" aria-checked={pushState} className={pushState ? 'on' : ''} onClick={() => setPushState(true)}>
              Sim
            </button>
            <button type="button" role="radio" aria-checked={!pushState} className={pushState ? '' : 'on'} onClick={() => setPushState(false)}>
              Não
            </button>
          </div>
        </Field>
        <div className="integration-map-add">
          <Field label="Coluna">
            <MenuSelect label="Coluna" value={draftColumnId} placeholder="" options={columns.map((column) => ({ id: column.id, label: column.name }))} onChange={setDraftColumnId} />
          </Field>
          <Field label="Ação">
            <MenuSelect
              searchable
              label="Ação"
              value={draftAction}
              placeholder=""
              disabled={!externalProjectId}
              loading={statesLoading}
              options={knownStates.map((state) => ({ id: state, label: state }))}
              onOpen={ensureStates}
              onChange={setDraftAction}
            />
          </Field>
          <Button type="button" disabled={!draftColumnId || !draftAction.trim()} onClick={addMapping}>
            Adicionar
          </Button>
        </div>
        <table className="table">
          <thead>
            <tr>
              <th>Coluna</th>
              <th>Ação</th>
              <th className="col-tools" />
            </tr>
          </thead>
          <tbody>
            {mappings.length === 0 ? (
              <tr>
                <td className="muted table-empty" colSpan={3}>
                  Nenhum relacionamento
                </td>
              </tr>
            ) : (
              mappings.map((mapping) => (
                <tr key={mapping.id}>
                  <td>{mapping.column}</td>
                  <td>{mapping.action}</td>
                  <td>
                    <button type="button" className="task-icon" aria-label={`Remover ${mapping.column}`} title="Remover" onClick={() => removeMapping(mapping.id)}>
                      <TrashIcon />
                    </button>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
        <ErrorBanner message={action.error} onClose={action.clear} />
      </form>
    </Dialog>
  );
}

function ProjectBindingForm({
  title,
  description,
  projectId,
  connection,
  initial,
  columns,
  onClose,
  onSaved,
}: {
  title: string;
  description: string;
  projectId: string;
  connection: IntegrationConnection;
  initial: ProjectIntegrationBinding | null;
  columns: BoardColumn[];
  onClose(): void;
  onSaved(): void;
}) {
  const connectionId = connection.id;
  const action = useAction();
  const [externalProjectId, setExternalProjectId] = useState(initial?.externalProjectId ?? '');
  const [projectName, setProjectName] = useState(initial?.externalProjectName ?? '');
  const [teamId, setTeamId] = useState(initial?.teamId ?? '');
  const [teamName, setTeamName] = useState(initial?.teamName ?? '');
  const [pushState, setPushState] = useState(initial?.pushState ?? false);
  const [importColumnId, setImportColumnId] = useState(initial?.importColumnId ?? '');
  const [columnStates, setColumnStates] = useState<Record<string, string>>(initial?.columnStates ?? {});
  const [draftColumnId, setDraftColumnId] = useState('');
  const [draftAction, setDraftAction] = useState('');
  const [azureProjects, setAzureProjects] = useState<{ externalId: string; name: string; key: string | null }[] | null>(null);
  const [projectsLoading, setProjectsLoading] = useState(Boolean(initial?.externalProjectId && !initial.externalProjectName));
  const [teams, setTeams] = useState<{ id: string; name: string }[]>([]);
  const [teamsProjectId, setTeamsProjectId] = useState('');
  const [teamsLoading, setTeamsLoading] = useState(Boolean(initial?.externalProjectId && initial.teamId && !initial.teamName));
  const [states, setStates] = useState<string[]>([]);
  const [statesProjectId, setStatesProjectId] = useState('');
  const [statesLoading, setStatesLoading] = useState(false);

  const projectsFor = useRef('');
  const teamsFor = useRef('');
  const loadProjects = (id: string) => {
    projectsFor.current = id;
    setProjectsLoading(true);
    return action.run(async () => {
      try {
        const list = await call('integrations.projects', { id });
        if (projectsFor.current !== id) return;
        setAzureProjects(list);
        setProjectName((current) => list.find((project) => project.externalId === externalProjectId)?.name ?? current);
      } catch (err) {
        if (projectsFor.current === id) projectsFor.current = '';
        throw err;
      } finally {
        setProjectsLoading(false);
      }
    });
  };

  const ensureProjects = () => {
    if (azureProjects || projectsFor.current === connectionId) return;
    void loadProjects(connectionId);
  };

  const ensureTeams = () => {
    if (!externalProjectId || teamsFor.current === externalProjectId) return;
    const project = externalProjectId;
    teamsFor.current = project;
    setTeamsLoading(true);
    void action.run(async () => {
      try {
        const nextTeams = await call('integrations.teams', { connectionId, externalProjectId: project });
        if (teamsFor.current !== project) return;
        setTeams(nextTeams);
        setTeamsProjectId(project);
        setTeamName((current) => nextTeams.find((team) => team.id === teamId)?.name ?? current);
      } catch (err) {
        if (teamsFor.current === project) teamsFor.current = '';
        throw err;
      } finally {
        setTeamsLoading(false);
      }
    });
  };

  const ensureStates = () => {
    if (!externalProjectId || statesLoading || statesProjectId === externalProjectId) return;
    const project = externalProjectId;
    setStatesLoading(true);
    void loadStatesOnce(connectionId, project)
      .then(
        (nextStates) => {
          setStates(nextStates);
          setStatesProjectId(project);
        },
        () => undefined,
      )
      .finally(() => setStatesLoading(false));
  };

  useEffect(() => {
    if (externalProjectId && !projectName) ensureProjects();
    if (externalProjectId && teamId && !teamName) ensureTeams();
    // O nome antigo não foi gravado. Busca uma vez para não mostrar o identificador.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const save = () =>
    action.run(async () => {
      const columnStatesToSave = Object.fromEntries(Object.entries(columnStates).filter(([, state]) => state.trim()));
      await call('integrations.bindingSave', {
        projectId,
        connectionId,
        externalProjectId: externalProjectId || null,
        externalProjectName: projectName || null,
        teamId: teamId || null,
        teamName: teamName || null,
        iterationId: null,
        columnStates: columnStatesToSave,
        importColumnId: importColumnId || null,
        pushState,
      });
      onSaved();
    });

  const canSave = Boolean(externalProjectId && teamId && columns.some((column) => column.id === importColumnId));
  const knownStates = statesProjectId === externalProjectId ? states : [];
  const mappings = [
    ...columns.filter((column) => (columnStates[column.id] ?? '').trim()).map((column) => ({ id: column.id, column: column.name, action: columnStates[column.id]!.trim() })),
    ...Object.entries(columnStates)
      .filter(([id, state]) => state.trim() && !columns.some((column) => column.id === id))
      .map(([id, state]) => ({ id, column: id, action: state.trim() })),
  ];
  const addMapping = () => {
    if (!draftColumnId || !draftAction.trim()) return;
    setColumnStates((current) => ({ ...current, [draftColumnId]: draftAction.trim() }));
    setDraftColumnId('');
    setDraftAction('');
  };
  const removeMapping = (id: string) => {
    setColumnStates((current) => {
      const next = { ...current };
      delete next[id];
      return next;
    });
  };
  return (
    <Dialog
      title={title}
      description={description}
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
      }>
      <form
        id="project-integration-fields"
        className="stack"
        onSubmit={(event) => {
          event.preventDefault();
          if (action.busy || !canSave) return;
          void save();
        }}>
        <Field label="Projeto" required>
          <MenuSelect
            searchable
            label="Projeto"
            value={externalProjectId}
            loading={projectsLoading}
            options={withSavedOption(
              (azureProjects ?? []).map((project) => ({ id: project.externalId, label: project.name })),
              externalProjectId,
              projectName,
            )}
            onOpen={ensureProjects}
            onChange={(next) => {
              const picked = azureProjects?.find((project) => project.externalId === next);
              setExternalProjectId(next);
              setProjectName(picked?.name ?? '');
              setTeamId('');
              setTeamName('');
              setTeams([]);
              setTeamsProjectId('');
              teamsFor.current = '';
              setStates([]);
              setStatesProjectId('');
              setPushState(false);
              setColumnStates({});
              setDraftColumnId('');
              setDraftAction('');
            }}
          />
        </Field>
        <Field label="Time" required>
          <MenuSelect
            searchable
            label="Time"
            value={teamId}
            disabled={!externalProjectId}
            loading={teamsLoading}
            options={withSavedOption(
              teams.map((team) => ({ id: team.id, label: team.name })),
              teamId,
              teamName,
            )}
            onOpen={ensureTeams}
            onChange={(next) => {
              setTeamId(next);
              setTeamName(teams.find((team) => team.id === next)?.name ?? '');
            }}
          />
        </Field>
        <Field label="Coluna inicial" required>
          <MenuSelect
            label="Coluna inicial"
            value={columns.some((column) => column.id === importColumnId) ? importColumnId : ''}
            options={columns.map((column) => ({ id: column.id, label: column.name }))}
            onChange={setImportColumnId}
          />
        </Field>
        <Field label="Atualizar o estado no Azure DevOps">
          <div className="theme-segment" role="radiogroup" aria-label="Atualizar o estado no Azure DevOps">
            <button type="button" role="radio" aria-checked={pushState} className={pushState ? 'on' : ''} onClick={() => setPushState(true)}>
              Sim
            </button>
            <button type="button" role="radio" aria-checked={!pushState} className={pushState ? '' : 'on'} onClick={() => setPushState(false)}>
              Não
            </button>
          </div>
        </Field>
        <div className="integration-map-add">
          <Field label="Coluna">
            <MenuSelect
              label="Coluna"
              value={draftColumnId}
              placeholder=""
              options={columns.map((column) => ({ id: column.id, label: column.name }))}
              onChange={setDraftColumnId}
            />
          </Field>
          <Field label="Ação">
            <MenuSelect
              searchable
              label="Ação"
              value={draftAction}
              placeholder=""
              disabled={!externalProjectId}
              loading={statesLoading}
              options={knownStates.map((state) => ({ id: state, label: state }))}
              onOpen={ensureStates}
              onChange={setDraftAction}
            />
          </Field>
          <Button type="button" disabled={!draftColumnId || !draftAction.trim()} onClick={addMapping}>
            Adicionar
          </Button>
        </div>
        <table className="table">
          <thead>
            <tr>
              <th>Coluna</th>
              <th>Ação</th>
              <th className="col-tools" />
            </tr>
          </thead>
          <tbody>
            {mappings.length === 0 ? (
              <tr>
                <td className="muted table-empty" colSpan={3}>
                  Nenhum relacionamento
                </td>
              </tr>
            ) : (
              mappings.map((mapping) => (
                <tr key={mapping.id}>
                  <td>{mapping.column}</td>
                  <td>{mapping.action}</td>
                  <td>
                    <button type="button" className="task-icon" aria-label={`Remover ${mapping.column}`} title="Remover" onClick={() => removeMapping(mapping.id)}>
                      <TrashIcon />
                    </button>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
        <ErrorBanner message={action.error} onClose={action.clear} />
      </form>
    </Dialog>
  );
}

function IntegrationDialogs({ providers, providersLoading, setup, projectId }: { providers: TaskProviderInfo[] | undefined; providersLoading: boolean; setup: ReturnType<typeof useIntegrationSetup>; projectId?: string }) {
  const [categoryId, setCategoryId] = useState('');
  const [providerId, setProviderId] = useState('');
  useEffect(() => {
    if (setup.step !== 'pick') return;
    setCategoryId('');
    setProviderId('');
  }, [setup.step]);
  const choices = choicesFor(categoryId || null, providers ?? []);
  const chosen = choices.find((provider) => provider.id === providerId);
  const continuePick = () => {
    if (chosen) setup.selectProvider(chosen);
  };
  return (
    <>
      {setup.step === 'pick' ? (
        <Dialog
          title="Adicionar integração"
          testId="integration-picker"
          onClose={setup.close}
          actions={
            <>
              <Button onClick={setup.close}>Cancelar</Button>
              <Button variant="primary" disabled={!chosen} onClick={continuePick}>
                Continuar
              </Button>
            </>
          }>
          <Field label="Tipo">
            <MenuSelect
              label="Tipo"
              value={categoryId}
              placeholder=""
              options={INTEGRATION_CATEGORIES.map((category) => ({ id: category.id, label: category.label }))}
              onChange={(id) => {
                setCategoryId(id);
                setProviderId('');
              }}
            />
          </Field>
          <Field label="Integração">
            <MenuSelect
              label="Integração"
              value={providerId}
              placeholder=""
              disabled={!categoryId || providersLoading}
              options={choices.map((provider) => ({ id: provider.id, label: provider.displayName }))}
              onChange={setProviderId}
            />
          </Field>
          {providersLoading ? <Loading /> : null}
        </Dialog>
      ) : null}
      {setup.draft ? <ConnectionForm key={setup.draft.connection?.id ?? setup.draft.provider.id} provider={setup.draft.provider} connection={setup.draft.connection} projectId={projectId} onDone={setup.saved} /> : null}
    </>
  );
}

function ConnectionForm({ provider, connection, projectId, onDone }: { provider: TaskProviderInfo; connection: IntegrationConnection | null; projectId?: string; onDone(created?: IntegrationConnection): void }) {
  const [name, setName] = useState(connection?.name ?? '');
  const [config, setConfig] = useState<Record<string, string>>(connection?.config ?? {});
  const [secret, setSecret] = useState(connection?.hasSecret ? SAVED_SECRET_MASK : '');
  const action = useAction();
  const missing = provider.configFields.filter((field) => field.required && !config[field.key]?.trim());
  const keptSecret = connection?.hasSecret === true && (secret === SAVED_SECRET_MASK || secret === '');
  const needsSecret = !connection?.hasSecret && !secret;

  const save = () =>
    action.run(async () => {
      const saved = await call('integrations.save', {
        id: connection?.id,
        provider: provider.id,
        name,
        config,
        secret: keptSecret ? undefined : secret || undefined,
        projectId,
      });
      setSecret('');
      onDone(saved);
    });

  return (
    <Dialog
      title={provider.displayName}
      testId="integration-form"
      onClose={() => onDone()}
      actions={
        <>
          <Button onClick={() => onDone()} disabled={action.busy}>
            Cancelar
          </Button>
          <Button variant="primary" type="submit" form="integration-form-fields" disabled={action.busy || !name.trim() || missing.length > 0 || needsSecret}>
            Salvar
          </Button>
        </>
      }>
      <form
        id="integration-form-fields"
        className="stack"
        onSubmit={(event) => {
          event.preventDefault();
          if (action.busy || !name.trim() || missing.length > 0 || needsSecret) return;
          void save();
        }}>
        <Field label="Nome da conexão" required>
          <input value={name} onChange={(event) => setName(event.target.value)} maxLength={120} />
        </Field>
        {provider.configFields.map((field) => (
          <Field key={field.key} label={field.label} required={field.required}>
            <input value={config[field.key] ?? ''} placeholder={field.placeholder} onChange={(event) => setConfig({ ...config, [field.key]: event.target.value })} />
          </Field>
        ))}
        <Field
          label={provider.secretLabel}
          required={!connection?.hasSecret}
          hint={connection?.hasSecret ? 'Já existe uma credencial salva. Preencha apenas para substituí-la' : 'Será cifrada pelo sistema operacional'}>
          <PasswordInput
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

function Dialog({ title, description, testId, onClose, actions, children }: { title: string; description?: string; testId: string; onClose(): void; actions?: ReactNode; children: ReactNode }) {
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
          <div className="form-dialog-title">
            <h2 id={testId}>{title}</h2>
            {description ? <p>{description}</p> : null}
          </div>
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
  onConfigure,
  onChanged,
  projectId,
}: {
  label: string;
  rows: { connection: IntegrationConnection; provider: TaskProviderInfo; configured?: boolean }[];
  onEdit(provider: TaskProviderInfo, connection: IntegrationConnection): void;
  onConfigure?(provider: TaskProviderInfo, connection: IntegrationConnection): void;
  onChanged(): void;
  projectId?: string;
}) {
  if (rows.length === 0) return null;
  return (
    <section className="integration-group" aria-label={label}>
      <h3 className="integration-category">
        {label}
        <Badge>{rows.length}</Badge>
      </h3>
      <div className={`task-table integration-table${projectId ? ' is-project' : ''}`}>
        <div className="task-table-head">
          <span>Tipo</span>
          <span>Nome</span>
          {projectId ? null : <span>Última validação</span>}
          <span />
        </div>
        {rows.map((row) => (
          <IntegrationRow
            key={row.connection.id}
            {...row}
            onEdit={() => onEdit(row.provider, row.connection)}
            onConfigure={onConfigure ? () => onConfigure(row.provider, row.connection) : undefined}
            configured={row.configured}
            onChanged={onChanged}
            projectId={projectId}
          />
        ))}
      </div>
    </section>
  );
}

function IntegrationRow({
  connection,
  provider,
  onEdit,
  onConfigure,
  configured,
  onChanged,
  projectId,
}: {
  connection: IntegrationConnection;
  provider: TaskProviderInfo;
  onEdit(): void;
  onConfigure?(): void;
  configured?: boolean;
  onChanged(): void;
  projectId?: string;
}) {
  const { projects } = useApp();
  const removeAction = useAction();
  const [testing, setTesting] = useState(true);
  const [testError, setTestError] = useState<string | null>(null);
  const attempt = useRef(0);
  const failed = !testing && connection.status === 'error';
  const ok = !testing && connection.status === 'connected';
  const failureTip = connection.lastTestMessage?.trim() || 'Não foi possível validar a conexão';
  const tokenRef = useRef<string | null>(null);
  const test = () => {
    const token = crypto.randomUUID();
    const current = ++attempt.current;
    tokenRef.current = token;
    setTesting(true);
    setTestError(null);
    void call('integrations.test', { id: connection.id, token })
      .then((result) => {
        if (attempt.current !== current || result.details.cancelled === true) return;
        onChanged();
      })
      .catch((err: unknown) => {
        if (attempt.current !== current) return;
        setTestError(errorMessage(err));
      })
      .finally(() => {
        if (attempt.current === current) setTesting(false);
      });
  };
  useEffect(() => {
    test();
    return () => {
      const token = tokenRef.current;
      if (token) void call('integrations.testCancel', { id: connection.id, token });
    };
    // A verificação começa com a linha e para quando a tela sai. Não recomeça a cada render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connection.id]);
  const remove = () => {
    void (async () => {
      let used: string[] = [];
      if (!projectId) {
        try {
          const names = await Promise.all(
            projects.map(async (project) => {
              const rows = await call('integrations.projectList', { projectId: project.id });
              return rows.some((row) => row.id === connection.id) ? project.name : null;
            }),
          );
          used = projectNames(names.filter((name): name is string => name !== null));
        } catch {
          used = [];
        }
      }
      const ok = await confirmAction(
        projectId
          ? `A conexão “${connection.name}” será removida deste projeto.`
          : used.length > 0
            ? `A conexão “${connection.name}” será excluída das configurações do aplicativo e também dos projetos onde ela é utilizada:`
            : `A conexão “${connection.name}” será removida das configurações do aplicativo. A credencial cifrada também será apagada. Tarefas já importadas permanecem.`,
        { title: 'Excluir conexão', items: used },
      );
      if (!ok) return;
      await removeAction.run(async () => {
        if (projectId) await call('integrations.unlink', { projectId, connectionId: connection.id });
        else await call('integrations.delete', { id: connection.id });
        onChanged();
      });
    })();
  };
  return (
    <>
      <div className="task-row">
        <span className="ellipsis">{provider.displayName}</span>
        <span className="ellipsis">{connection.name}</span>
        {projectId ? null : <span className="ellipsis">{formatDate(connection.lastTestedAt)}</span>}
        <div className="task-actions">
          <button
            type="button"
            className={`task-icon${testing ? ' is-testing' : ''}${ok ? ' is-ok' : ''}${failed ? ' is-error' : ''}`}
            title={testing ? 'Testando conexão' : failed ? failureTip : 'Testar conexão'}
            aria-label={testing ? `Testando conexão ${connection.name}` : failed ? failureTip : `Testar conexão ${connection.name}`}
            disabled={testing}
            onClick={() => void test()}
          >
            {testing ? <TestSpinner /> : <TestIcon />}
          </button>
          {onConfigure ? (
            <button
              type="button"
              className={`task-icon${configured ? ' is-ok' : ' is-error'}`}
              title={configured ? 'Configurada' : 'Não configurada'}
              aria-label={configured ? `Configurações de ${connection.name}, configurada` : `Configurações de ${connection.name}, não configurada`}
              onClick={onConfigure}
            >
              <ConfigureIcon />
            </button>
          ) : null}
          <button type="button" className="task-icon" title="Editar" aria-label={`Editar ${connection.name}`} onClick={onEdit}>
            <PencilIcon />
          </button>
          <button type="button" className="task-icon danger" title="Excluir" aria-label={`Excluir ${connection.name}`} disabled={removeAction.busy} onClick={remove}>
            <TrashIcon />
          </button>
        </div>
      </div>
      {testError || removeAction.error ? (
        <div className="integration-row-error">
          <ErrorBanner message={testError ?? removeAction.error} onClose={testError ? () => setTestError(null) : removeAction.clear} />
        </div>
      ) : null}
    </>
  );
}

function TestSpinner() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="8" cy="8" r="5.5" fill="none" stroke="currentColor" strokeWidth="1.7" opacity="0.28" />
      <path d="M8 2.5a5.5 5.5 0 0 1 5.5 5.5" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
    </svg>
  );
}

function ConfigureIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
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

function TestIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path d="M6.1 2.2v2.7M9.9 2.2v2.7" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
      <path d="M3.8 5.1h8.4v2.2a4.2 4.2 0 0 1-8.4 0Z" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
      <path d="M8 11.5v2.3" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
    </svg>
  );
}

