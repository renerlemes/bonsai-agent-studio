import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { AgentDefinition, BoardColumn, NormalizedExternalTask, SaveTaskInput, Task, TaskExecutionKind, TaskSource, WorkflowDefinition } from '@agent-studio/contracts';
import { call, errorMessage, subscribe } from '../api';
import { useApp } from '../app-context';
import { useAction, useAsync } from '../hooks';
import { applyColumnMoves, clearColumnMove, clearStatusReset, noteStatusReset, releaseConfirmedColumnMoves, useColumnMoves, useTaskActivity } from '../running-tasks';
import { SearchSelect } from './IntegrationsPage';
import { Badge, Button, Empty, EmptySelectOption, ErrorBanner, Field, InfoBanner, Loading, PageHeader, TaskActivityMark, confirmAction } from '../ui';

const SOURCES: { id: TaskSource; label: string }[] = [
  { id: 'local', label: 'Local' },
  { id: 'azure_devops', label: 'Azure DevOps' },
  { id: 'linear', label: 'Linear' },
  { id: 'jira', label: 'Jira' },
];
const sourceLabel = (s: TaskSource) => SOURCES.find((x) => x.id === s)?.label ?? s;

function taskDisplayId(task: Task): string | null {
  const raw = task.source === 'local' ? (task.localNumber == null ? null : String(task.localNumber)) : task.externalKey;
  if (!raw) return null;
  return raw.startsWith('#') ? raw : `#${raw}`;
}

/** `27/10/2026 13:15h`. */
function formatCreatedAt(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${pad(date.getDate())}/${pad(date.getMonth() + 1)}/${date.getFullYear()} ${pad(date.getHours())}:${pad(date.getMinutes())}h`;
}

/** Dias de calendário entre a data e hoje. */
function calendarDaysSince(iso: string): number | null {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  const start = (value: Date) => Date.UTC(value.getFullYear(), value.getMonth(), value.getDate());
  return Math.round((start(new Date()) - start(date)) / 86_400_000);
}

/** `hoje`, `ontem` ou `há 2 dias`. */
function formatCreatedAge(iso: string): string | null {
  const days = calendarDaysSince(iso);
  if (days == null) return null;
  if (days <= 0) return 'hoje';
  if (days === 1) return 'ontem';
  return `há ${days} dias`;
}

function executionKindOf(task: Task): TaskExecutionKind | null {
  if (task.executionKind) return task.executionKind;
  if (task.workflowId) return 'workflow';
  if (task.agentId) return 'agent';
  return null;
}

function ExecutionKindCell({
  task,
  workflowsById,
  agentsById,
}: {
  task: Task;
  workflowsById: ReadonlyMap<string, WorkflowDefinition>;
  agentsById: ReadonlyMap<string, AgentDefinition>;
}) {
  const kind = executionKindOf(task);
  if (!kind) return <span className="muted">—</span>;
  const name =
    kind === 'workflow'
      ? task.workflowId
        ? (workflowsById.get(task.workflowId)?.name ?? 'Indisponível')
        : '—'
      : task.agentId
        ? (agentsById.get(task.agentId)?.name ?? 'Indisponível')
        : '—';
  return (
    <>
      <strong className="task-title ellipsis">{kind === 'workflow' ? 'Workflow' : 'Agente'}</strong>
      <div className="task-desc" title={name}>
        {name}
      </div>
    </>
  );
}

function ColumnBadge({ column }: { column: BoardColumn | undefined }) {
  if (!column) return <span className="muted">—</span>;
  return (
    <span className="column-badge" style={{ color: column.color }} title={column.name}>
      {column.name}
    </span>
  );
}

/** Mesma ordem do quadro: colunas pela posição, e dentro de cada coluna pela posição da tarefa. */
function compareTasksOnBoard(columns: readonly BoardColumn[], a: Task, b: Task): number {
  const position = new Map(columns.map((column) => [column.id, column.position]));
  const rank = (task: Task): number => {
    if (!task.columnId) return Number.MAX_SAFE_INTEGER;
    return position.get(task.columnId) ?? Number.MAX_SAFE_INTEGER - 1;
  };
  const columnDelta = rank(a) - rank(b);
  if (columnDelta !== 0) return columnDelta;
  const unknownA = a.columnId && !position.has(a.columnId) ? a.columnId : '';
  const unknownB = b.columnId && !position.has(b.columnId) ? b.columnId : '';
  if (unknownA !== unknownB) return unknownA.localeCompare(unknownB);
  return a.boardPosition - b.boardPosition || b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id);
}

export function TaskToolbar({
  search,
  columnId,
  columns,
  onSearch,
  onColumnId,
  onAdd,
  onImport,
  showColumnFilter = true,
}: {
  search: string;
  columnId: string;
  columns: BoardColumn[];
  onSearch(value: string): void;
  onColumnId(value: string): void;
  onAdd?(): void;
  onImport?(): void;
  showColumnFilter?: boolean;
}) {
  return (
    <div className="toolbar task-toolbar">
      <input placeholder="Buscar por título, descrição ou chave…" value={search} onChange={(event) => onSearch(event.target.value)} />
      {showColumnFilter ? (
        <select value={columnId} onChange={(event) => onColumnId(event.target.value)} aria-label="Coluna">
          <EmptySelectOption empty={columns.length === 0} />
          {columns.length > 0 ? <option value="">Todas as colunas</option> : null}
          {columns.map((column) => (
            <option key={column.id} value={column.id}>
              {column.name}
            </option>
          ))}
        </select>
      ) : null}
      {onAdd || onImport ? (
        <div className="task-toolbar-actions">
          {onAdd ? <TaskCapsule label="Adicionar" onClick={onAdd} icon={<PlusIcon />} /> : null}
          {onImport ? <TaskCapsule label="Importar" onClick={onImport} icon={<DownloadIcon />} /> : null}
        </div>
      ) : null}
    </div>
  );
}

export function TasksPage({
  embedded = false,
  leadingActions = null,
  search: searchProp,
  columnId: columnIdProp,
  onSearchChange,
  onColumnChange,
}: {
  embedded?: boolean;
  leadingActions?: ReactNode;
  search?: string;
  columnId?: string;
  onSearchChange?(value: string): void;
  onColumnChange?(value: string): void;
} = {}) {
  const { currentProject } = useApp();
  const action = useAction();
  const [searchState, setSearchState] = useState('');
  const [columnState, setColumnState] = useState('');
  const search = searchProp ?? searchState;
  const columnId = columnIdProp ?? columnState;
  const setSearch = onSearchChange ?? setSearchState;
  const setColumnId = onColumnChange ?? setColumnState;
  const boardColumns = useAsync(
    () => (currentProject ? call('columns.list', { projectId: currentProject.id }) : Promise.resolve([] as BoardColumn[])),
    [currentProject?.id],
  );
  const workflows = useAsync(() => call('workflows.list', {}), []);
  const agents = useAsync(
    () => (currentProject ? call('agents.list', { projectId: currentProject.id }) : Promise.resolve([] as AgentDefinition[])),
    [currentProject?.id],
  );
  const activity = useTaskActivity();
  const columnMoves = useColumnMoves();
  const [editing, setEditing] = useState<Task | null>(null);
  const [creating, setCreating] = useState(false);
  const [importOpen, setImportOpen] = useState(false);

  const tasks = useAsync(
    () =>
      currentProject
        ? call('tasks.list', {
            search: search.trim() || undefined,
            projectId: currentProject.id,
          })
        : Promise.resolve([] as Task[]),
    [search, currentProject?.id],
  );
  useEffect(() => subscribe('run.updated', () => tasks.reload()), [tasks.reload]);
  useEffect(() => releaseConfirmedColumnMoves(tasks.data), [tasks.data]);

  const remove = (task: Task) => {
    void (async () => {
      const ok = await confirmAction(`A tarefa “${task.title}” será excluída.`, { title: 'Excluir tarefa' });
      if (!ok) return;
      await action.run(async () => {
        await call('tasks.delete', { id: task.id });
        if (editing?.id === task.id) setEditing(null);
        tasks.reload();
      });
    })();
  };

  if (!currentProject) {
    if (embedded) return null;
    return (
      <div className="page">
        <PageHeader title="Tarefas" subtitle="Selecione um projeto na árvore à esquerda" />
        <Empty title="Nenhum projeto selecionado">Clique em um projeto na árvore para ver as tarefas dele.</Empty>
      </div>
    );
  }

  const visibleTasks = applyColumnMoves(tasks.data, columnMoves)
    .filter((task) => !columnId || task.columnId === columnId)
    .sort((a, b) => compareTasksOnBoard(boardColumns.data ?? [], a, b));
  const columnsById = new Map((boardColumns.data ?? []).map((column) => [column.id, column]));
  const workflowsById = new Map(
    (workflows.data ?? []).filter((workflow) => workflow.projectId === currentProject.id).map((workflow) => [workflow.id, workflow]),
  );
  const agentsById = new Map((agents.data ?? []).map((agent) => [agent.id, agent]));

  const openCreate = () => {
    setCreating(true);
    setEditing(null);
  };
  const addTask = <TaskCapsule label="Adicionar" onClick={openCreate} icon={<PlusIcon />} />;
  const importTask = <TaskCapsule label="Importar" onClick={() => setImportOpen(true)} icon={<DownloadIcon />} />;
  const toolbar = (
    <TaskToolbar
      search={search}
      columnId={columnId}
      columns={boardColumns.data ?? []}
      onSearch={setSearch}
      onColumnId={setColumnId}
      onAdd={leadingActions ? openCreate : undefined}
      onImport={leadingActions ? () => setImportOpen(true) : undefined}
    />
  );
  const body = (
    <>
      <PageHeader title="Tarefas" actions={leadingActions ?? <>{addTask}{importTask}</>} />
      {embedded ? toolbar : null}
      <div className={embedded ? 'board-list task-list' : 'task-list'}>
      {embedded ? null : toolbar}
      <ErrorBanner message={action.error ?? tasks.error} onClose={action.clear} />
      {importOpen && currentProject ? (
        <ImportTasksDialog projectId={currentProject.id} onClose={() => setImportOpen(false)} onImported={() => tasks.reload()} />
      ) : null}
      {creating || editing ? (
        <TaskEditor
          key={editing?.id ?? 'new'}
          task={editing}
          onCancel={() => {
            setCreating(false);
            setEditing(null);
          }}
          onSaved={() => {
            setCreating(false);
            setEditing(null);
            tasks.reload();
          }}
        />
      ) : null}
      {tasks.loading && !tasks.data ? <Loading /> : null}
      {tasks.data && visibleTasks.length === 0 ? <Empty title="Nenhuma tarefa encontrada">Crie uma tarefa local ou importe tarefas em Integrações.</Empty> : null}
      {visibleTasks.length > 0 ? (
        <div className="task-table">
          <div className="task-table-head">
            <span>Id</span>
            <span>Origem</span>
            <span>Status</span>
            <span>Título</span>
            <span>Tipo de execução</span>
            <span>Execução</span>
            <span>Labels</span>
            <span>Criada</span>
            <span />
          </div>
          {visibleTasks.map((task) => {
            const mark = activity.tasks.get(task.id) ?? null;
            const createdAge = formatCreatedAge(task.createdAt);
            return (
              <div key={task.id} className="task-row">
                <span className="task-id mono">{taskDisplayId(task) ?? '—'}</span>
                <span className="task-origin">{sourceLabel(task.source)}</span>
                <div className="task-column">
                  {mark === 'approval' ? <span className="column-badge is-approval">Aguardando aprovação</span> : <ColumnBadge column={task.columnId ? columnsById.get(task.columnId) : undefined} />}
                </div>
                <div className="task-main">
                  <strong className="task-title ellipsis">{task.title}</strong>
                  {task.description ? <div className="task-desc">{task.description}</div> : null}
                </div>
                <div className="task-main">
                  <ExecutionKindCell task={task} workflowsById={workflowsById} agentsById={agentsById} />
                </div>
                <div className="task-activity">{mark ? <TaskActivityMark activity={mark} /> : <span className="muted">—</span>}</div>
                <div className="task-labels">
                  {task.labels.length > 0 ? task.labels.map((label) => <Badge key={label}>{label}</Badge>) : <span className="muted">—</span>}
                </div>
                <div className="task-created">
                  <span className="task-created-at">{formatCreatedAt(task.createdAt)}</span>
                  {createdAge ? <div className="task-desc">{createdAge}</div> : null}
                </div>
                <div className="task-actions">
                  <button type="button" className="task-icon" aria-label={`Editar ${task.title}`} title="Editar" disabled={task.source !== 'local'} onClick={() => { setEditing(task); setCreating(false); }}>
                    <PencilIcon />
                  </button>
                  <button type="button" className="task-icon danger" aria-label={`Excluir ${task.title}`} title="Excluir" onClick={() => remove(task)}>
                    <TrashIcon />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      ) : null}
      </div>
    </>
  );
  return embedded ? body : <div className="page">{body}</div>;
}

export function TaskEditor({
  task,
  initialColumnId,
  onSaved,
  onCancel,
}: {
  task: Task | null;
  initialColumnId?: string | null;
  onSaved(t: Task): void;
  onCancel(): void;
}) {
  const { currentProject } = useApp();
  const action = useAction();
  const projectId = task?.projectId ?? currentProject?.id ?? null;
  const boardColumns = useAsync(() => (projectId ? call('columns.list', { projectId }) : Promise.resolve([] as BoardColumn[])), [projectId]);
  const workflows = useAsync(() => call('workflows.list', {}), []);
  const agents = useAsync(() => (projectId ? call('agents.list', { projectId }) : Promise.resolve([] as AgentDefinition[])), [projectId]);
  const projectWorkflows = (workflows.data ?? []).filter((workflow) => workflow.projectId === projectId);
  const projectAgents = (agents.data ?? []).filter((agent) => agent.projectId === projectId);
  const initialKind: TaskExecutionKind | '' = task?.executionKind ?? (task?.workflowId ? 'workflow' : task?.agentId ? 'agent' : '');
  const [kind, setKind] = useState<TaskExecutionKind | ''>(initialKind);
  const [form, setForm] = useState<SaveTaskInput>({
    id: task?.id,
    title: task?.title ?? '',
    description: task?.description ?? '',
    acceptanceCriteria: task?.acceptanceCriteria ?? '',
    status: task?.status ?? 'todo',
    columnId: task?.columnId ?? initialColumnId ?? null,
    labels: task?.labels ?? [],
    projectId,
    workflowId: task?.workflowId ?? null,
    executionKind: task?.executionKind ?? null,
    agentId: task?.agentId ?? null,
  });
  const [labels, setLabels] = useState((task?.labels ?? []).join(', '));
  const save = () => {
    const previousColumnId = task?.columnId ?? null;
    const nextColumnId = form.columnId ?? null;
    const columnChanged = task != null && previousColumnId !== nextColumnId;
    if (columnChanged) {
      clearColumnMove(task.id);
      noteStatusReset(task.id, new Date().toISOString());
    }
    return action.run(async () => {
      const saved = await call('tasks.save', {
        ...form,
        executionKind: kind || null,
        workflowId: kind === 'workflow' ? form.workflowId : null,
        agentId: kind === 'agent' ? (form.agentId ?? null) : null,
        labels: labels
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
      });
      if (columnChanged && task) {
        if (saved.columnId !== previousColumnId && saved.statusResetAt) noteStatusReset(task.id, saved.statusResetAt);
        else clearStatusReset(task.id);
      }
      onSaved(saved);
      return true;
    }).then((saved) => {
      if (!saved && columnChanged && task) clearStatusReset(task.id);
    });
  };
  const close = () => {
    if (!action.busy) onCancel();
  };
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  });
  const executionReady = kind === 'workflow' ? Boolean(form.workflowId) : kind === 'agent' ? Boolean(form.agentId) : false;
  const chooseKind = (next: TaskExecutionKind | '') => {
    setKind(next);
    setForm({ ...form, executionKind: next || null, workflowId: next === 'workflow' ? form.workflowId : null, agentId: next === 'agent' ? (form.agentId ?? null) : null });
  };
  return (
    <div className="confirm-backdrop" onMouseDown={close}>
      <form
        className="form-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="task-form-title"
        data-testid="task-form"
        onMouseDown={(event) => event.stopPropagation()}
        onSubmit={(event) => {
          event.preventDefault();
          if (action.busy || !form.title.trim() || !executionReady) return;
          void save();
        }}
      >
        <div className="form-dialog-head">
          <h2 id="task-form-title">{task ? 'Editar tarefa' : 'Nova tarefa local'}</h2>
          <button type="button" className="confirm-close" aria-label="Fechar" onClick={close}>
            <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
              <path d="M4.5 4.5 11.5 11.5M11.5 4.5 4.5 11.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
            </svg>
          </button>
        </div>
        <div className="form-dialog-body stack">
          <Field label="Título" required>
            <input value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} maxLength={500} autoFocus />
          </Field>
          <Field label="Descrição">
            <textarea rows={6} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
          </Field>
          <Field label="Critérios de aceite">
            <textarea rows={4} value={form.acceptanceCriteria} onChange={(e) => setForm({ ...form, acceptanceCriteria: e.target.value })} />
          </Field>
          <div className="grid cols-2">
            <Field label="Tipo de execução" required>
              <select aria-label="Tipo de execução" value={kind} onChange={(event) => chooseKind(event.target.value as TaskExecutionKind | '')}>
                <option value="">Selecione</option>
                <option value="agent">Agente</option>
                <option value="workflow">Workflow</option>
              </select>
            </Field>
            {kind === 'workflow' ? (
              <Field label="Workflow" required>
                <select aria-label="Workflow" value={form.workflowId ?? ''} onChange={(event) => setForm({ ...form, workflowId: event.target.value || null })}>
                  <EmptySelectOption empty={projectWorkflows.length === 0} />
                  {projectWorkflows.length > 0 ? <option value="">Selecione um workflow</option> : null}
                  {projectWorkflows.map((workflow) => (
                    <option key={workflow.id} value={workflow.id}>
                      {workflow.name}
                    </option>
                  ))}
                  {form.workflowId && !projectWorkflows.some((workflow) => workflow.id === form.workflowId) ? <option value={form.workflowId}>Workflow indisponível</option> : null}
                </select>
              </Field>
            ) : null}
            {kind === 'agent' ? (
              <Field label="Agente" required>
                <select aria-label="Agente" value={form.agentId ?? ''} onChange={(event) => setForm({ ...form, agentId: event.target.value || null })}>
                  <EmptySelectOption empty={projectAgents.length === 0} />
                  {projectAgents.length > 0 ? <option value="">Selecione um agente</option> : null}
                  {projectAgents.map((agent) => (
                    <option key={agent.id} value={agent.id}>
                      {agent.name}
                    </option>
                  ))}
                  {form.agentId && !projectAgents.some((agent) => agent.id === form.agentId) ? <option value={form.agentId}>Agente indisponível</option> : null}
                </select>
              </Field>
            ) : null}
          </div>
          <div className="grid cols-2">
            <Field label="Coluna">
              <select
                value={form.columnId ?? boardColumns.data?.[0]?.id ?? ''}
                onChange={(e) => setForm({ ...form, columnId: e.target.value || null })}
                aria-label="Coluna"
              >
                <EmptySelectOption empty={(boardColumns.data ?? []).length === 0} />
                {(boardColumns.data ?? []).map((column) => (
                  <option key={column.id} value={column.id}>
                    {column.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Labels" hint="Separadas por vírgula">
              <input value={labels} onChange={(e) => setLabels(e.target.value)} />
            </Field>
          </div>
          <ErrorBanner message={action.error} onClose={action.clear} />
        </div>
        <div className="form-dialog-actions">
          <span className="form-dialog-actions-end">
            <Button onClick={close} disabled={action.busy}>
              Cancelar
            </Button>
            <Button variant="primary" type="submit" disabled={action.busy || !form.title.trim() || !executionReady}>
              Salvar
            </Button>
          </span>
        </div>
      </form>
    </div>
  );
}

export function ImportTasksDialog({ projectId, onClose, onImported }: { projectId: string; onClose(): void; onImported(): void }) {
  const { navigate } = useApp();
  const connections = useAsync(() => call('integrations.list', {}), []);
  const binding = useAsync(() => call('integrations.binding', { projectId }), [projectId]);
  const [azureOpen, setAzureOpen] = useState(false);
  const azure = (connections.data ?? []).filter((connection) => connection.provider === 'azure_devops');
  const bound = binding.data && azure.some((connection) => connection.id === binding.data?.connectionId) ? binding.data : null;
  const connection = bound ? azure.find((item) => item.id === bound.connectionId) : undefined;
  useEffect(() => {
    if (azureOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [azureOpen, onClose]);
  const goSettings = (page: 'settings' | 'integrations') => {
    onClose();
    navigate(page === 'settings' ? { page: 'settings', id: 'integrations' } : { page: 'integrations' });
  };
  const ready = !connections.loading && !binding.loading;
  return (
    <>
      <div className="confirm-backdrop" onMouseDown={onClose}>
        <div className="form-dialog import-dialog" role="dialog" aria-modal="true" aria-labelledby="import-tasks-title" data-testid="import-tasks-dialog" onMouseDown={(event) => event.stopPropagation()}>
          <div className="form-dialog-head">
            <h2 id="import-tasks-title">Importar tarefa</h2>
            <button type="button" className="confirm-close" aria-label="Fechar" onClick={onClose}>
              <CloseIcon />
            </button>
          </div>
          <div className="form-dialog-body stack">
            {connections.loading || binding.loading ? <Loading /> : null}
            {ready && azure.length === 0 ? <Empty title="Nenhuma integração configurada" /> : null}
            {ready && azure.length > 0 && !bound?.externalProjectId ? (
              <Empty title="Escolha o projeto do Azure">
                <Button onClick={() => goSettings('integrations')}>Abrir configurações do projeto</Button>
              </Empty>
            ) : null}
            {ready && bound?.externalProjectId && !bound.teamId ? (
              <Empty title="Escolha o time do Azure">
                <Button onClick={() => goSettings('integrations')}>Abrir configurações do projeto</Button>
              </Empty>
            ) : null}
            {ready && bound?.externalProjectId && bound.teamId ? (
              <button type="button" className="import-source" onClick={() => setAzureOpen(true)}>
                <span>{connection?.name ?? 'Azure DevOps'}</span>
                <span className="muted small">Azure DevOps</span>
              </button>
            ) : null}
          </div>
          <div className="form-dialog-actions">
            <Button onClick={onClose}>Cancelar</Button>
          </div>
        </div>
      </div>
      {azureOpen && bound?.externalProjectId && bound.teamId && connection ? (
        <AzureImportDialog
          projectId={projectId}
          connectionId={connection.id}
          externalProjectId={bound.externalProjectId}
          teamId={bound.teamId}
          onBack={() => setAzureOpen(false)}
          onClose={onClose}
          onImported={onImported}
        />
      ) : null}
    </>
  );
}

function AzureImportDialog({
  projectId,
  connectionId,
  externalProjectId,
  teamId,
  onBack,
  onClose,
  onImported,
}: {
  projectId: string;
  connectionId: string;
  externalProjectId: string;
  teamId: string;
  onBack(): void;
  onClose(): void;
  onImported(): void;
}) {
  const action = useAction();
  const [sprints, setSprints] = useState<{ id: string; name: string }[]>([]);
  const [sprintsLoading, setSprintsLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [iterationId, setIterationId] = useState('');
  const [items, setItems] = useState<NormalizedExternalTask[]>([]);
  const [itemsLoading, setItemsLoading] = useState(false);
  const [query, setQuery] = useState('');
  const [assignee, setAssignee] = useState('');
  const [status, setStatus] = useState<string[]>([]);
  const [expanded, setExpanded] = useState<string[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [detail, setDetail] = useState<NormalizedExternalTask | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const itemsFor = useRef('');
  useEffect(() => {
    let active = true;
    setSprintsLoading(true);
    setLoadError(null);
    void call('integrations.sprints', { connectionId, externalProjectId, teamId })
      .then((next) => {
        if (active) setSprints(next);
      })
      .catch((err: unknown) => {
        if (active) setLoadError(errorMessage(err));
      })
      .finally(() => {
        if (active) setSprintsLoading(false);
      });
    return () => {
      active = false;
    };
  }, [connectionId, externalProjectId, teamId]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (detail) {
        setDetail(null);
        return;
      }
      onBack();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [detail, onBack]);
  const loadItems = (sprintId: string) => {
    itemsFor.current = sprintId;
    setIterationId(sprintId);
    setItems([]);
    setSelected([]);
    setExpanded([]);
    setAssignee('');
    setStatus([]);
    setDetail(null);
    setItemsLoading(true);
    setLoadError(null);
    return action.run(async () => {
      try {
        const next = await call('integrations.workItems', { connectionId, externalProjectId, teamId, iterationId: sprintId, limit: 100 });
        if (itemsFor.current !== sprintId) return;
        setItems(next);
      } finally {
        if (itemsFor.current === sprintId) setItemsLoading(false);
      }
    });
  };
  const toggle = (id: string) => setSelected((current) => (current.includes(id) ? current.filter((item) => item !== id) : [...current, id]));
  const toggleExpanded = (id: string) => setExpanded((current) => (current.includes(id) ? current.filter((item) => item !== id) : [...current, id]));
  const people = [...new Set(items.map((item) => item.assignee?.trim()).filter((name): name is string => Boolean(name)))].sort((a, b) => a.localeCompare(b, 'pt-BR'));
  const stories = items.filter((item) => !item.parentExternalId).sort(compareBacklogOrder);
  const statuses = [...new Set(stories.map((story) => story.state?.trim()).filter((state): state is string => Boolean(state)))].sort((a, b) => a.localeCompare(b, 'pt-BR'));
  const tasksOf = (id: string) => items.filter((item) => item.parentExternalId === id);
  const visibleStories = stories.filter(
    (story) =>
      matchesStatus(story, status) &&
      ((matchesTitle(story, query) && matchesAssignee(story, assignee)) ||
        tasksOf(story.externalId).some((task) => matchesTitle(task, query) && matchesAssignee(task, assignee))),
  );
  const importSelected = () =>
    action.run(async () => {
      const result = await call('integrations.importSelected', { projectId, externalIds: selected });
      onImported();
      if (result.errors.length === 0) {
        onClose();
        return;
      }
      setNotice(`Importadas ${result.imported}, atualizadas ${result.updated}. ${result.errors.slice(0, 3).join(' ')}`);
    });
  return (
    <>
      <div className="confirm-backdrop" onMouseDown={onBack}>
        <div className="form-dialog import-dialog azure-import" role="dialog" aria-modal="true" aria-labelledby="azure-import-title" aria-busy={sprintsLoading || itemsLoading} data-testid="azure-import-dialog" onMouseDown={(event) => event.stopPropagation()}>
          <div className="form-dialog-head">
            <h2 id="azure-import-title">Azure DevOps</h2>
            <button type="button" className="confirm-close" aria-label="Fechar" onClick={onBack}>
              <CloseIcon />
            </button>
          </div>
          <div className="form-dialog-body stack">
            {sprintsLoading ? (
              <p className="muted" role="status">
                Carregando sprints…
              </p>
            ) : (
              <Field label="Sprint">
                <SearchSelect
                  label="Sprint"
                  value={iterationId}
                  disabled={itemsLoading}
                  options={sprints.map((sprint) => ({ value: sprint.id, label: sprint.name }))}
                  onChange={(next) => {
                    if (!next) {
                      itemsFor.current = '';
                      setIterationId('');
                      setItems([]);
                      setItemsLoading(false);
                      setExpanded([]);
                      setAssignee('');
                      setStatus([]);
                      return;
                    }
                    void loadItems(next);
                  }}
                />
              </Field>
            )}
            {!sprintsLoading ? (
              <div className="import-filters">
                <Field label="Título">
                  <input value={query} placeholder="Título" aria-label="Título" onChange={(event) => setQuery(event.target.value)} />
                </Field>
                <Field label="Usuário">
                  <SearchSelect
                    label="Usuário"
                    value={assignee}
                    disabled={!iterationId || itemsLoading}
                    loading={itemsLoading}
                    options={people.map((name) => ({ value: name, label: name }))}
                    onChange={setAssignee}
                  />
                </Field>
                <div className="field">
                  <span className="field-label">Status</span>
                  <StatusMultiSelect options={statuses} value={status} disabled={!iterationId || itemsLoading} onChange={setStatus} />
                </div>
              </div>
            ) : null}
            {itemsLoading ? (
              <p className="muted" role="status">
                Carregando tarefas…
              </p>
            ) : null}
            {iterationId && !itemsLoading ? (
              <div className="import-work-items">
                <table className="table import-table">
                  <thead>
                    <tr>
                      <th className="col-tools" />
                      <th className="col-id">ID</th>
                      <th>Título</th>
                      <th className="col-user">Usuário</th>
                      <th className="col-status">Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleStories.length === 0 && !action.error ? (
                      <tr>
                        <td className="muted" colSpan={5}>
                          Nenhuma user story encontrada.
                        </td>
                      </tr>
                    ) : null}
                    {visibleStories.map((story) => {
                      const tasks = tasksOf(story.externalId);
                      const shown = tasks.filter((task) => matchesAssignee(task, assignee) && (matchesTitle(task, query) || matchesTitle(story, query)));
                      const open = expanded.includes(story.externalId);
                      return (
                        <ImportStoryRows
                          key={story.externalId}
                          story={story}
                          tasks={shown}
                          expandable={tasks.length > 0}
                          open={open}
                          selected={selected}
                          onToggle={toggle}
                          onExpand={() => toggleExpanded(story.externalId)}
                          onOpen={setDetail}
                        />
                      );
                    })}
                  </tbody>
                </table>
              </div>
            ) : null}
            {notice ? <InfoBanner>{notice}</InfoBanner> : null}
            <ErrorBanner message={loadError ?? action.error} onClose={() => { setLoadError(null); action.clear(); }} />
          </div>
          <div className="form-dialog-actions">
            <Button onClick={onBack} disabled={action.busy}>
              Voltar
            </Button>
            <Button onClick={onClose} disabled={action.busy}>
              Cancelar
            </Button>
            {iterationId && !itemsLoading ? (
              <Button variant="primary" disabled={action.busy || selected.length === 0} onClick={() => void importSelected()}>
                Importar
              </Button>
            ) : null}
          </div>
        </div>
      </div>
      {detail ? (
        <div className="confirm-backdrop" onMouseDown={() => setDetail(null)}>
          <div className="form-dialog import-detail" role="dialog" aria-modal="true" aria-labelledby="import-detail-title" onMouseDown={(event) => event.stopPropagation()}>
            <div className="form-dialog-head">
              <h2 id="import-detail-title">
                {detail.key ? `${detail.key} ` : ''}
                {detail.title}
              </h2>
              <button type="button" className="confirm-close" aria-label="Fechar" onClick={() => setDetail(null)}>
                <CloseIcon />
              </button>
            </div>
            <div className="form-dialog-body">
              <p className="import-detail-text">{detail.description.trim() || 'Sem descrição.'}</p>
            </div>
            <div className="form-dialog-actions">
              {detail.url?.startsWith('https://') ? (
                <a className="btn btn-secondary" href={detail.url} target="_blank" rel="noreferrer">
                  Abrir no board
                </a>
              ) : null}
              <Button onClick={() => setDetail(null)}>Fechar</Button>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}

function ImportStoryRows({
  story,
  tasks,
  expandable,
  open,
  selected,
  onToggle,
  onExpand,
  onOpen,
}: {
  story: NormalizedExternalTask;
  tasks: NormalizedExternalTask[];
  expandable: boolean;
  open: boolean;
  selected: string[];
  onToggle(id: string): void;
  onExpand(): void;
  onOpen(item: NormalizedExternalTask): void;
}) {
  return (
    <>
      <tr>
        <td className="col-tools">
          <span className="import-tools">
            <input type="checkbox" aria-label={`Selecionar ${story.title}`} checked={selected.includes(story.externalId)} onChange={() => onToggle(story.externalId)} />
            {expandable ? (
              <button type="button" className="import-expand" aria-expanded={open} aria-label={open ? 'Ocultar tasks' : 'Mostrar tasks'} onClick={onExpand}>
                <ChevronIcon />
              </button>
            ) : null}
          </span>
        </td>
        <td className="col-id">
          <ImportWorkItemId item={story} />
        </td>
        <td>
          <button type="button" className="import-title" onClick={() => onOpen(story)}>
            {story.title}
          </button>
        </td>
        <td className="col-user">{story.assignee ?? ''}</td>
        <td className="col-status">{story.state ?? ''}</td>
      </tr>
      {expandable && open
        ? tasks.map((task) => (
            <tr key={task.externalId} className="child">
              <td className="col-tools">
                <span className="import-tools">
                  <input type="checkbox" aria-label={`Selecionar ${task.title}`} checked={selected.includes(task.externalId)} onChange={() => onToggle(task.externalId)} />
                </span>
              </td>
              <td className="col-id">
                <ImportWorkItemId item={task} />
              </td>
              <td>
                <button type="button" className="import-title" onClick={() => onOpen(task)}>
                  {task.title}
                </button>
              </td>
              <td className="col-user">{task.assignee ?? ''}</td>
              <td className="col-status">{task.state ?? ''}</td>
            </tr>
          ))
        : null}
    </>
  );
}

function ImportWorkItemId({ item }: { item: NormalizedExternalTask }) {
  const href = item.url?.startsWith('https://') ? item.url : null;
  if (!href) return item.externalId;
  return (
    <a className="import-id" href={href} target="_blank" rel="noreferrer" title="Abrir no Azure DevOps" aria-label={`Abrir ${item.externalId} no Azure DevOps`}>
      {item.externalId}
    </a>
  );
}

function compareBacklogOrder(left: NormalizedExternalTask, right: NormalizedExternalTask): number {
  const a = left.order ?? Number.POSITIVE_INFINITY;
  const b = right.order ?? Number.POSITIVE_INFINITY;
  if (a !== b) return a - b;
  return Number(left.externalId) - Number(right.externalId);
}

function matchesTitle(item: NormalizedExternalTask, query: string): boolean {
  const wanted = query.trim().toLocaleLowerCase('pt-BR');
  if (!wanted) return true;
  return `${item.key ?? ''} ${item.title}`.toLocaleLowerCase('pt-BR').includes(wanted);
}

function matchesAssignee(item: NormalizedExternalTask, assignee: string): boolean {
  const wanted = assignee.trim().toLocaleLowerCase('pt-BR');
  if (!wanted) return true;
  return (item.assignee ?? '').trim().toLocaleLowerCase('pt-BR') === wanted;
}

function matchesStatus(item: NormalizedExternalTask, status: readonly string[]): boolean {
  if (status.length === 0) return true;
  return status.includes((item.state ?? '').trim());
}

function StatusMultiSelect({ options, value, disabled, onChange }: { options: readonly string[]; value: readonly string[]; disabled: boolean; onChange(next: string[]): void }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onPointer = (event: MouseEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      setOpen(false);
    };
    document.addEventListener('mousedown', onPointer);
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('mousedown', onPointer);
      document.removeEventListener('keydown', onKey, true);
    };
  }, [open]);
  const toggle = (state: string) => onChange(value.includes(state) ? value.filter((item) => item !== state) : [...value, state]);
  return (
    <div className={`status-multi${disabled ? ' is-disabled' : ''}`} ref={root} onMouseDown={(event) => event.stopPropagation()} onClick={(event) => event.stopPropagation()}>
      <div
        className="status-multi-control"
        role="combobox"
        aria-label="Status"
        aria-expanded={open}
        aria-disabled={disabled}
        tabIndex={disabled ? -1 : 0}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => {
          if (!disabled) setOpen((current) => !current);
        }}
        onKeyDown={(event) => {
          if (disabled) return;
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            setOpen((current) => !current);
          }
        }}
      >
        {value.length === 0 ? <span className="muted">Todos</span> : null}
        {value.map((state) => (
          <span key={state} className="status-badge">
            <span>{state}</span>
            <button
              type="button"
              aria-label={`Remover ${state}`}
              disabled={disabled}
              onMouseDown={(event) => event.stopPropagation()}
              onClick={(event) => {
                event.stopPropagation();
                onChange(value.filter((item) => item !== state));
              }}
            >
              ×
            </button>
          </span>
        ))}
        <ChevronIcon />
      </div>
      {open && !disabled ? (
        <ul className="search-select-menu" role="listbox" aria-multiselectable="true">
          {options.length === 0 ? <li className="muted">Nenhum registro...</li> : null}
          {options.map((state) => (
            <li key={state}>
              <button type="button" role="option" aria-selected={value.includes(state)} className={value.includes(state) ? 'active' : undefined} onMouseDown={(event) => event.preventDefault()} onClick={(event) => { event.stopPropagation(); toggle(state); setOpen(false); }}>
                {state}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function CloseIcon() {
  return (
    <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
      <path d="M4.5 4.5 11.5 11.5M11.5 4.5 4.5 11.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}

function ChevronIcon() {
  return (
    <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
      <path d="M6 3.5 10.5 8 6 12.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function TaskCapsule({ label, onClick, icon }: { label: string; onClick(): void; icon: ReactNode }) {
  return (
    <div className="theme-segment theme-segment-icons theme-segment-label">
      <button type="button" onClick={onClick}>
        {icon}
        {label}
      </button>
    </div>
  );
}

function PlusIcon() {
  return (
    <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
      <path d="M8 3.2v9.6M3.2 8h9.6" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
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

