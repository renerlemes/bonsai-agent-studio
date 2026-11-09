import { useEffect, useState, type ReactNode } from 'react';
import type { AgentDefinition, BoardColumn, SaveTaskInput, Task, TaskExecutionKind, TaskSource, WorkflowDefinition } from '@agent-studio/contracts';
import { call, subscribe } from '../api';
import { useApp } from '../app-context';
import { useAction, useAsync } from '../hooks';
import { applyColumnMoves, clearColumnMove, clearStatusReset, noteStatusReset, releaseConfirmedColumnMoves, useColumnMoves, useTaskActivity } from '../running-tasks';
import { Badge, Button, Empty, EmptySelectOption, ErrorBanner, Field, InfoBanner, Loading, PageHeader, TaskActivityMark, confirmAction } from '../ui';

const SOURCES: { id: TaskSource; label: string }[] = [
  { id: 'local', label: 'Local' },
  { id: 'azure_devops', label: 'Azure DevOps' },
  { id: 'linear', label: 'Linear' },
  { id: 'jira', label: 'Jira' },
];
const sourceLabel = (s: TaskSource) => SOURCES.find((x) => x.id === s)?.label ?? s;

/** O botão volta quando a importação for exibida de novo. */
const SHOW_IMPORT_TASKS = false;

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

export function TasksPage({ embedded = false, leadingActions = null }: { embedded?: boolean; leadingActions?: ReactNode } = {}) {
  const { currentProject } = useApp();
  const action = useAction();
  const [columnId, setColumnId] = useState('');
  const [search, setSearch] = useState('');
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
        <PageHeader title="Tarefas" subtitle="Selecione um projeto na árvore à esquerda." />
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

  const addTask = (
    <Button
      variant="primary"
      onClick={() => {
        setCreating(true);
        setEditing(null);
      }}
    >
      <PlusIcon />
      Adicionar Tarefa
    </Button>
  );
  const importTask = SHOW_IMPORT_TASKS ? (
    <Button onClick={() => setImportOpen(true)}>
      <DownloadIcon />
      Importar Tarefas
    </Button>
  ) : null;
  const body = (
    <>
      <PageHeader title="Tarefas" actions={leadingActions ?? <>{addTask}{importTask}</>} />
      <div className={embedded ? 'board-list task-list' : 'task-list'}>
      <div className="toolbar task-toolbar">
        <input placeholder="Buscar por título, descrição ou chave…" value={search} onChange={(e) => setSearch(e.target.value)} />
        <select value={columnId} onChange={(e) => setColumnId(e.target.value)} aria-label="Coluna">
          <EmptySelectOption empty={(boardColumns.data ?? []).length === 0} />
          {(boardColumns.data ?? []).length > 0 ? <option value="">Todas as colunas</option> : null}
          {(boardColumns.data ?? []).map((column) => (
            <option key={column.id} value={column.id}>
              {column.name}
            </option>
          ))}
        </select>
        {leadingActions ? (
          <div className="task-toolbar-actions">
            {addTask}
            {importTask}
          </div>
        ) : null}
      </div>
      <ErrorBanner message={action.error ?? tasks.error} onClose={action.clear} />
      {SHOW_IMPORT_TASKS && importOpen ? <ImportTasksDialog onClose={() => setImportOpen(false)} /> : null}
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
          {task && task.source !== 'local' ? <InfoBanner>Tarefa importada de {sourceLabel(task.source)}. O título na origem não é alterado.</InfoBanner> : null}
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

const IMPORT_SOURCES = [
  { id: 'azure_devops', label: 'Azure DevOps', enabled: false },
  { id: 'github', label: 'GitHub', enabled: true },
  { id: 'jira', label: 'Jira', enabled: false },
  { id: 'linear', label: 'Linear', enabled: false },
] as const;

type ImportSourceId = (typeof IMPORT_SOURCES)[number]['id'];

function ImportTasksDialog({ onClose }: { onClose(): void }) {
  const [selected, setSelected] = useState<ImportSourceId | null>(null);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="confirm-backdrop" onMouseDown={onClose}>
      <div
        className="form-dialog import-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="import-tasks-title"
        data-testid="import-tasks-dialog"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="form-dialog-head">
          <h2 id="import-tasks-title">Importar tarefas</h2>
          <button type="button" className="confirm-close" aria-label="Fechar" onClick={onClose}>
            <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
              <path d="M4.5 4.5 11.5 11.5M11.5 4.5 4.5 11.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
            </svg>
          </button>
        </div>
        <div className="form-dialog-body">
          <div className="import-source-grid" role="group" aria-label="Origem">
            {IMPORT_SOURCES.map((source) => (
              <button
                key={source.id}
                type="button"
                className={`import-source${selected === source.id ? ' selected' : ''}`}
                disabled={!source.enabled}
                title={source.enabled ? source.label : `${source.label} indisponível`}
                aria-pressed={source.enabled ? selected === source.id : undefined}
                autoFocus={source.id === 'github'}
                onClick={() => setSelected(source.id)}
              >
                <ImportSourceIcon id={source.id} />
                <span>{source.label}</span>
              </button>
            ))}
          </div>
        </div>
        <div className="form-dialog-actions">
          <Button onClick={onClose}>Cancelar</Button>
        </div>
      </div>
    </div>
  );
}

function ImportSourceIcon({ id }: { id: ImportSourceId }) {
  if (id === 'linear') return <LinearIcon />;
  if (id === 'azure_devops') return <AzureIcon />;
  if (id === 'github') return <GitHubIcon />;
  return <JiraIcon />;
}

function LinearIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path fill="currentColor" d="M8 1.3a6.7 6.7 0 1 0 5.8 10.1l-1.4-.8A5.2 5.2 0 1 1 8 2.8V1.3z" />
      <path fill="currentColor" d="M8.7 1.4 14.2 4.4 12.5 7 8.7 4.9V1.4z" />
    </svg>
  );
}

function AzureIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path fill="currentColor" d="M6.6 1.3 8.7 5.7 6 6.9 8.2 14.7 3.2 10.3 1 11.1 5.5 4 6.6 1.3z" />
      <path fill="currentColor" d="M8.9 5.8 11.1 1.5 15 3.2 13.5 9.8 8.9 13.4V5.8z" opacity="0.72" />
    </svg>
  );
}

function GitHubIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path
        fill="currentColor"
        d="M8 1.2a6.8 6.8 0 0 0-2.15 13.25c.34.06.46-.15.46-.33v-1.16c-1.88.41-2.28-.9-2.28-.9-.3-.78-.75-1-.75-1-.62-.42.05-.41.05-.41.68.05 1.04.7 1.04.7.6 1.04 1.58.74 1.97.56.06-.44.24-.74.43-.91-1.5-.17-3.08-.75-3.08-3.34 0-.74.26-1.34.7-1.81-.07-.17-.3-.87.06-1.81 0 0 .57-.18 1.86.69a6.4 6.4 0 0 1 3.38 0c1.29-.87 1.86-.69 1.86-.69.36.94.13 1.64.07 1.81.43.47.69 1.07.69 1.81 0 2.6-1.58 3.17-3.09 3.34.24.21.46.62.46 1.25v1.85c0 .18.12.4.47.33A6.8 6.8 0 0 0 8 1.2z"
      />
    </svg>
  );
}

function JiraIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path fill="currentColor" d="M8 1.2 14.7 8 8 10.3 1.3 8 8 1.2zm0 3.1L4.6 8 8 8.9 11.4 8 8 4.3z" />
    </svg>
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

