import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { AgentDefinition, BoardColumn, NormalizedExternalTask, SaveTaskInput, Task, TaskExecutionKind, TaskSource, WorkflowDefinition } from '@agent-studio/contracts';
import { call, errorMessage, subscribe } from '../api';
import { useApp } from '../app-context';
import { chatModelValue, modelChoices, splitChatModel } from '../model-options';
import { useAction, useAsync } from '../hooks';
import { openChatForTask } from '../chat-store';
import { TaskSession } from '../components/TaskSession';
import { applyColumnMoves, clearColumnMove, clearStatusReset, noteStatusReset, releaseConfirmedColumnMoves, useColumnMoves, useTaskActivity } from '../running-tasks';
import {
  Badge,
  Button,
  CapsuleButton,
  ChevronIcon,
  CloseIcon,
  AzureDevOpsIcon,
  Empty,
  ErrorBanner,
  Field,
  HouseIcon,
  InfoBanner,
  Loading,
  MenuSelect,
  PageHeader,
  PencilIcon,
  PlusIcon,
  TaskActivityMark,
  TrashIcon,
  confirmAction,
} from '../ui';

const SOURCES: { id: TaskSource; label: string }[] = [
  { id: 'local', label: 'Local' },
  { id: 'azure_devops', label: 'Azure DevOps' },
  { id: 'linear', label: 'Linear' },
  { id: 'jira', label: 'Jira' },
];
const sourceLabel = (s: TaskSource) => SOURCES.find((x) => x.id === s)?.label ?? s;

function LabelInput({ value, onChange }: { value: readonly string[]; onChange(labels: string[]): void }) {
  const [draft, setDraft] = useState('');
  const add = () => {
    const next = draft.trim();
    setDraft('');
    if (!next || value.some((item) => item.toLocaleLowerCase('pt-BR') === next.toLocaleLowerCase('pt-BR'))) return;
    onChange([...value, next]);
  };
  return (
    <div className="label-input">
      {value.map((label) => (
        <span key={label} className="status-badge">
          <span>{label}</span>
          <button type="button" aria-label={`Remover ${label}`} onMouseDown={(event) => event.preventDefault()} onClick={() => onChange(value.filter((item) => item !== label))}>
            <CloseIcon />
          </button>
        </span>
      ))}
      <input
        value={draft}
        aria-label="Labels"
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            add();
            return;
          }
          if (event.key === 'Escape' && draft) {
            event.stopPropagation();
            event.preventDefault();
            setDraft('');
          }
        }}
        onBlur={() => setDraft('')}
      />
    </div>
  );
}

function taskDisplayId(task: Task): string | null {
  const raw = task.source === 'local' ? (task.localNumber == null ? null : String(task.localNumber)) : task.externalKey;
  if (!raw) return null;
  return raw.startsWith('#') ? raw : `#${raw}`;
}

function SourceIcon({ source }: { source: TaskSource }) {
  if (source === 'local') return <HouseIcon />;
  if (source === 'azure_devops') return <AzureDevOpsIcon className="source-azure" />;
  if (source === 'linear') return <LinearIcon />;
  return <JiraIcon />;
}

function LinearIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="8" cy="8" r="5.2" fill="none" stroke="currentColor" strokeWidth="1.4" />
      <path d="M4.3 11.1 11.1 4.3" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  );
}

function JiraIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path d="M8 2.1 13.4 8 8 13.9 2.6 8 8 2.1z" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
    </svg>
  );
}

function DetailsIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path d="M3.5 4.2h9M3.5 8h9M3.5 11.8h5.5" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
    </svg>
  );
}

function executionKindOf(task: Task): TaskExecutionKind | null {
  if (task.executionKind) return task.executionKind;
  if (task.workflowId) return 'workflow';
  if (task.agentId) return 'agent';
  return null;
}

function ExecutionKindCell({ task, workflowsById, agentsById }: { task: Task; workflowsById: ReadonlyMap<string, WorkflowDefinition>; agentsById: ReadonlyMap<string, AgentDefinition> }) {
  const kind = executionKindOf(task);
  if (!kind) return <span className="muted">—</span>;
  if (kind === 'chat') return <span className="ellipsis">Chat</span>;
  const name =
    kind === 'workflow' ? (task.workflowId ? (workflowsById.get(task.workflowId)?.name ?? 'Indisponível') : '—') : task.agentId ? (agentsById.get(task.agentId)?.name ?? 'Indisponível') : '—';
  return (
    <>
      <span className="ellipsis">{kind === 'workflow' ? 'Workflow' : 'Agente'}</span>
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
  add = null,
  leading = null,
  showColumnFilter = true,
  showSearch = true,
}: {
  search: string;
  columnId: string;
  columns: BoardColumn[];
  onSearch(value: string): void;
  onColumnId(value: string): void;
  add?: ReactNode;
  leading?: ReactNode;
  showColumnFilter?: boolean;
  showSearch?: boolean;
}) {
  return (
    <div className="toolbar task-toolbar">
      {showSearch ? <input placeholder="Buscar por título, descrição ou id" value={search} onChange={(event) => onSearch(event.target.value)} /> : null}
      {showColumnFilter ? (
        <MenuSelect
          label="Coluna"
          value={columnId}
          placeholder="Todas as colunas"
          options={columns.length === 0 ? [] : [{ id: '', label: 'Todas as colunas' }, ...columns.map((column) => ({ id: column.id, label: column.name }))]}
          onChange={onColumnId}
        />
      ) : null}
      {leading || add ? (
        <div className="task-toolbar-actions">
          {leading}
          {add}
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
  const { currentProject, navigate } = useApp();
  const action = useAction();
  const [searchState, setSearchState] = useState('');
  const [columnState, setColumnState] = useState('');
  const search = searchProp ?? searchState;
  const columnId = columnIdProp ?? columnState;
  const setSearch = onSearchChange ?? setSearchState;
  const setColumnId = onColumnChange ?? setColumnState;
  const boardColumns = useAsync(() => (currentProject ? call('columns.list', { projectId: currentProject.id }) : Promise.resolve([] as BoardColumn[])), [currentProject?.id]);
  const workflows = useAsync(() => call('workflows.list', {}), []);
  const agents = useAsync(() => (currentProject ? call('agents.list', { projectId: currentProject.id }) : Promise.resolve([] as AgentDefinition[])), [currentProject?.id]);
  const activity = useTaskActivity();
  const columnMoves = useColumnMoves();
  const [editing, setEditing] = useState<Task | null>(null);
  const [creating, setCreating] = useState(false);
  const [sessionTaskId, setSessionTaskId] = useState<string | null>(null);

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
        setSessionTaskId((current) => (current === task.id ? null : current));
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

  const archivedColumnId = (boardColumns.data ?? []).find((column) => column.archived)?.id;
  const visibleTasks = applyColumnMoves(tasks.data, columnMoves)
    .filter((task) => (columnId ? task.columnId === columnId : !archivedColumnId || task.columnId !== archivedColumnId))
    .sort((a, b) => compareTasksOnBoard(boardColumns.data ?? [], a, b));
  const columnsById = new Map((boardColumns.data ?? []).map((column) => [column.id, column]));
  const openDetails = (task: Task) => {
    const kind = executionKindOf(task);
    if (kind === 'chat' && task.projectId) {
      openChatForTask(task.projectId, task.id, task.title);
      navigate({ page: 'chat' });
      return;
    }
    if (kind === 'workflow' && task.workflowId) {
      navigate({ page: 'workflows', id: task.workflowId });
      return;
    }
    setSessionTaskId(task.id);
  };
  const sessionTask = sessionTaskId ? (tasks.data?.find((task) => task.id === sessionTaskId) ?? null) : null;
  const workflowsById = new Map((workflows.data ?? []).filter((workflow) => workflow.projectId === currentProject.id).map((workflow) => [workflow.id, workflow]));
  const agentsById = new Map((agents.data ?? []).map((agent) => [agent.id, agent]));

  const openCreate = () => {
    setCreating(true);
    setEditing(null);
  };
  const addMenu = (
    <AddTaskMenu projectId={currentProject.id} onAdd={openCreate} onImported={() => tasks.reload()} />
  );
  const toolbar = (
    <TaskToolbar
      search={search}
      columnId={columnId}
      columns={boardColumns.data ?? []}
      onSearch={setSearch}
      onColumnId={setColumnId}
      leading={leadingActions}
      add={leadingActions ? addMenu : null}
    />
  );
  const body = (
    <>
      <PageHeader
        title="Tarefas"
        actions={
          leadingActions ? undefined : addMenu
        }
      />
      {embedded ? toolbar : null}
      <div className={embedded ? 'board-list task-list' : 'task-list'}>
        {embedded ? null : toolbar}
        <ErrorBanner message={action.error ?? tasks.error} onClose={action.clear} />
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
        {tasks.data && visibleTasks.length === 0 ? <Empty title="Nenhuma tarefa encontrada">Crie ou importe uma tarefa</Empty> : null}
        {visibleTasks.length > 0 ? (
          <div className="task-table">
            <div className="task-table-head">
              <span>Id</span>
              <span className="task-origin">Origem</span>
              <span>Título</span>
              <span>Tipo de execução</span>
              <span>Status</span>
              <span>Labels</span>
              <span>Execução</span>
              <span />
            </div>
            {visibleTasks.map((task) => {
              const mark = activity.tasks.get(task.id) ?? null;
              const origin = sourceLabel(task.source);
              return (
                <div key={task.id} className="task-row">
                  <span className="task-id mono">{taskDisplayId(task) ?? '—'}</span>
                  <span className="task-origin" title={origin} aria-label={origin}>
                    <SourceIcon source={task.source} />
                  </span>
                  <div className="task-main">
                    <span className="task-title ellipsis">{task.title}</span>
                    {task.description ? <div className="task-desc">{task.description}</div> : null}
                  </div>
                  <div className="task-main">
                    <ExecutionKindCell task={task} workflowsById={workflowsById} agentsById={agentsById} />
                  </div>
                  <div className="task-column">
                    {mark === 'approval' ? <span className="column-badge is-approval">Aguardando aprovação</span> : <ColumnBadge column={task.columnId ? columnsById.get(task.columnId) : undefined} />}
                  </div>
                  <div className="task-labels">{task.labels.length > 0 ? task.labels.map((label) => <Badge key={label}>{label}</Badge>) : <span className="muted">—</span>}</div>
                  <div className="task-activity">{mark ? <TaskActivityMark activity={mark} /> : <span className="muted">—</span>}</div>
                  <div className="task-actions">
                    <button type="button" className="task-icon" aria-label={`Detalhes de ${task.title}`} title="Detalhes" onClick={() => openDetails(task)}>
                      <DetailsIcon />
                    </button>
                    <button
                      type="button"
                      className="task-icon"
                      aria-label={`Editar ${task.title}`}
                      title="Editar"
                      disabled={task.source !== 'local'}
                      onClick={() => {
                        setEditing(task);
                        setCreating(false);
                      }}>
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
      {sessionTask ? (
        <TaskSession
          task={sessionTask}
          columnName={sessionTask.columnId ? (columnsById.get(sessionTask.columnId)?.name ?? null) : null}
          onClose={() => setSessionTaskId(null)}
          onDelete={() => remove(sessionTask)}
        />
      ) : null}
    </>
  );
  return embedded ? body : <div className="page">{body}</div>;
}

export function TaskEditor({ task, initialColumnId, onSaved, onCancel }: { task: Task | null; initialColumnId?: string | null; onSaved(t: Task): void; onCancel(): void }) {
  const { currentProject } = useApp();
  const action = useAction();
  const projectId = task?.projectId ?? currentProject?.id ?? null;
  const boardColumns = useAsync(() => (projectId ? call('columns.list', { projectId }) : Promise.resolve([] as BoardColumn[])), [projectId]);
  const workflows = useAsync(() => call('workflows.list', {}), []);
  const agents = useAsync(() => (projectId ? call('agents.list', { projectId }) : Promise.resolve([] as AgentDefinition[])), [projectId]);
  const assistants = useAsync(() => call('adapters.status', {}), []);
  const modelOptions = useMemo(() => modelChoices(assistants.data), [assistants.data]);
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
    adapterId: task?.adapterId ?? '',
    model: task?.model ?? '',
  });
  const save = () => {
    const previousColumnId = task?.columnId ?? null;
    const nextColumnId = form.columnId ?? null;
    const columnChanged = task != null && previousColumnId !== nextColumnId;
    if (columnChanged) {
      clearColumnMove(task.id);
      noteStatusReset(task.id, new Date().toISOString());
    }
    return action
      .run(async () => {
        const saved = await call('tasks.save', {
          ...form,
          executionKind: kind || null,
          workflowId: kind === 'workflow' ? form.workflowId : null,
          agentId: kind === 'agent' ? (form.agentId ?? null) : null,
          labels: form.labels ?? [],
        });
        if (columnChanged && task) {
          if (saved.columnId !== previousColumnId && saved.statusResetAt) noteStatusReset(task.id, saved.statusResetAt);
          else clearStatusReset(task.id);
        }
        onSaved(saved);
        return true;
      })
      .then((saved) => {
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
  const modelValue = chatModelValue(form.adapterId ?? '', form.model ?? '');
  const modelReady = modelOptions.some((option) => option.id === modelValue && !option.disabled);
  const executionReady = kind === 'workflow' ? Boolean(form.workflowId) : kind === 'agent' ? Boolean(form.agentId) : kind === 'chat' && modelReady;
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
        }}>
        <div className="form-dialog-head">
          <h2 id="task-form-title">{task ? 'Editar tarefa' : 'Nova tarefa'}</h2>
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
              <MenuSelect
                label="Tipo de execução"
                value={kind}
                options={[
                  { id: 'agent', label: 'Agente' },
                  { id: 'chat', label: 'Chat' },
                  { id: 'workflow', label: 'Workflow' },
                ]}
                onChange={(next) => chooseKind(next as TaskExecutionKind | '')}
              />
            </Field>
            {kind === 'workflow' ? (
              <Field label="Workflow" required>
                <MenuSelect
                  label="Workflow"
                  value={form.workflowId ?? ''}
                  options={[
                    ...projectWorkflows.map((workflow) => ({ id: workflow.id, label: workflow.name })),
                    ...(form.workflowId && !projectWorkflows.some((workflow) => workflow.id === form.workflowId) ? [{ id: form.workflowId, label: 'Workflow indisponível' }] : []),
                  ]}
                  onChange={(workflowId) => setForm({ ...form, workflowId: workflowId || null })}
                />
              </Field>
            ) : null}
            {kind === 'agent' ? (
              <Field label="Agente" required>
                <MenuSelect
                  label="Agente"
                  value={form.agentId ?? ''}
                  options={[
                    ...projectAgents.map((agent) => ({ id: agent.id, label: agent.name })),
                    ...(form.agentId && !projectAgents.some((agent) => agent.id === form.agentId) ? [{ id: form.agentId, label: 'Agente indisponível' }] : []),
                  ]}
                  onChange={(agentId) => setForm({ ...form, agentId: agentId || null })}
                />
              </Field>
            ) : null}
            {kind === 'chat' ? (
              <Field label="Modelo" required>
                <MenuSelect
                  clearable={false}
                  label="Modelo"
                  placeholder="Modelo"
                  loading={assistants.loading && !assistants.data}
                  value={modelValue}
                  options={modelOptions}
                  onChange={(next) => {
                    const parts = splitChatModel(next);
                    setForm({ ...form, adapterId: parts?.adapterId ?? '', model: parts?.model ?? '' });
                    if (task?.id && task.executionKind === 'chat' && parts) {
                      void call('tasks.setChatModel', { id: task.id, adapterId: parts.adapterId, model: parts.model });
                    }
                  }}
                />
              </Field>
            ) : null}
          </div>
          <div className="grid cols-2">
            <Field label="Coluna">
              <MenuSelect
                label="Coluna"
                value={form.columnId ?? boardColumns.data?.[0]?.id ?? ''}
                options={(boardColumns.data ?? []).map((column) => ({ id: column.id, label: column.name }))}
                onChange={(columnId) => setForm({ ...form, columnId: columnId || null })}
              />
            </Field>
            <Field label="Labels">
              <LabelInput value={form.labels ?? []} onChange={(labels) => setForm({ ...form, labels })} />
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

export function AddTaskMenu({ projectId, onAdd, onImported }: { projectId: string; onAdd(): void; onImported(): void }) {
  const connections = useAsync(() => call('integrations.list', {}), []);
  const binding = useAsync(() => call('integrations.binding', { projectId }), [projectId]);
  const [open, setOpen] = useState(false);
  const [azureId, setAzureId] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const azure = (connections.data ?? []).filter((connection) => connection.provider === 'azure_devops');
  const bound = binding.data && azure.some((connection) => connection.id === binding.data?.connectionId) ? binding.data : null;
  const connection = bound?.externalProjectId && bound.teamId ? azure.find((item) => item.id === bound.connectionId) : undefined;
  const integrationsReady = !connections.loading && !binding.loading;
  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent) => {
      if (rootRef.current?.contains(event.target as Node)) return;
      setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);
  return (
    <div className="task-add-menu" ref={rootRef}>
      <CapsuleButton className="theme-segment-label" label="Adicionar" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((current) => !current)}>
        <PlusIcon />
        Adicionar
      </CapsuleButton>
      {open ? (
        <ul className="workspace-corner-menu" role="menu" aria-label="Adicionar">
          <li className="workspace-corner-label" role="presentation">
            Local
          </li>
          <li>
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setOpen(false);
                onAdd();
              }}
            >
              <HouseIcon />
              <span>Adicionar</span>
            </button>
          </li>
          <li className="workspace-corner-label" role="presentation">
            Integrações
          </li>
          {connection && bound?.externalProjectId && bound.teamId ? (
            <li>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setOpen(false);
                  setAzureId(connection.id);
                }}
              >
                <AzureDevOpsIcon />
                <span className="task-add-copy">
                  <span>Azure DevOps</span>
                  <span className="task-add-desc">{connection.name}</span>
                </span>
              </button>
            </li>
          ) : integrationsReady ? (
            <li className="task-add-desc task-add-empty" role="presentation">
              Nenhuma integração nesse projeto
            </li>
          ) : null}
        </ul>
      ) : null}
      {azureId && connection && bound?.externalProjectId && bound.teamId ? (
        <AzureImportDialog
          projectId={projectId}
          connectionId={connection.id}
          externalProjectId={bound.externalProjectId}
          teamId={bound.teamId}
          onClose={() => setAzureId(null)}
          onImported={onImported}
        />
      ) : null}
    </div>
  );
}

function AzureImportDialog({
  projectId,
  connectionId,
  externalProjectId,
  teamId,
  onClose,
  onImported,
}: {
  projectId: string;
  connectionId: string;
  externalProjectId: string;
  teamId: string;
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
      onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [detail, onClose]);
  const loadItems = (sprintId: string) => {
    itemsFor.current = sprintId;
    setIterationId(sprintId);
    setSelected([]);
    setExpanded([]);
    setAssignee('');
    setStatus([]);
    setDetail(null);
    setItemsLoading(true);
    setLoadError(null);
    void call('integrations.workItems', { connectionId, externalProjectId, teamId, iterationId: sprintId, limit: 100 })
      .then((next) => {
        if (itemsFor.current !== sprintId) return;
        setItems(next);
      })
      .catch((err: unknown) => {
        if (itemsFor.current !== sprintId) return;
        setItems([]);
        setLoadError(errorMessage(err));
      })
      .finally(() => {
        if (itemsFor.current === sprintId) setItemsLoading(false);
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
      ((matchesTitle(story, query) && matchesAssignee(story, assignee)) || tasksOf(story.externalId).some((task) => matchesTitle(task, query) && matchesAssignee(task, assignee))),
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
      <div className="confirm-backdrop" onMouseDown={onClose}>
        <div
          className="form-dialog import-dialog azure-import"
          role="dialog"
          aria-modal="true"
          aria-labelledby="azure-import-title"
          aria-busy={sprintsLoading || itemsLoading}
          data-testid="azure-import-dialog"
          onMouseDown={(event) => event.stopPropagation()}>
          <div className="form-dialog-head">
            <h2 id="azure-import-title">Azure DevOps</h2>
            <button type="button" className="confirm-close" aria-label="Fechar" onClick={onClose}>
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
                <MenuSelect
                  searchable
                  label="Sprint"
                  value={iterationId}
                  options={sprints.map((sprint) => ({ id: sprint.id, label: sprint.name }))}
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
              <fieldset className="group-panel">
                <legend>Filtros</legend>
                <div className="import-filters">
                  <Field label="Título">
                    <input value={query} aria-label="Título" onChange={(event) => setQuery(event.target.value)} />
                  </Field>
                  <Field label="Usuário">
                    <MenuSelect
                      searchable
                      label="Usuário"
                      value={assignee}
                      disabled={!iterationId || itemsLoading}
                      loading={itemsLoading}
                      options={people.map((name) => ({ id: name, label: name }))}
                      onChange={setAssignee}
                    />
                  </Field>
                  <Field label="Status">
                    <MenuSelect
                      multiple
                      label="Status"
                      placeholder="Todos"
                      value={status}
                      disabled={!iterationId || itemsLoading}
                      options={statuses.map((state) => ({ id: state, label: state }))}
                      onChange={setStatus}
                    />
                  </Field>
                </div>
              </fieldset>
            ) : null}
            {iterationId ? (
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
                    {itemsLoading ? (
                      <tr>
                        <td className="muted import-loading" colSpan={5} role="status">
                          Carregando tarefas…
                        </td>
                      </tr>
                    ) : null}
                    {!itemsLoading && visibleStories.length === 0 && !action.error ? (
                      <tr>
                        <td className="muted" colSpan={5}>
                          Nenhuma user story encontrada
                        </td>
                      </tr>
                    ) : null}
                    {!itemsLoading
                      ? visibleStories.map((story) => {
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
                        })
                      : null}
                  </tbody>
                </table>
              </div>
            ) : null}
            {notice ? <InfoBanner>{notice}</InfoBanner> : null}
            <ErrorBanner
              message={loadError ?? action.error}
              onClose={() => {
                setLoadError(null);
                action.clear();
              }}
            />
          </div>
          <div className="form-dialog-actions">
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
              <div className="import-detail-title">
                <div className="import-detail-heading">
                  <h2 id="import-detail-title">{detail.title}</h2>
                  {detail.url?.startsWith('https://') ? (
                    <a className="import-detail-link" href={detail.url} target="_blank" rel="noreferrer" title="Abrir no Azure DevOps" aria-label="Abrir no Azure DevOps">
                      <ExternalLinkIcon />
                    </a>
                  ) : null}
                </div>
                <p>#{detail.externalId}</p>
              </div>
              <button type="button" className="confirm-close" aria-label="Fechar" onClick={() => setDetail(null)}>
                <CloseIcon />
              </button>
            </div>
            <div className="form-dialog-body">
              <p className="import-detail-text">{detail.description.trim()}</p>
            </div>
            <div className="form-dialog-actions">
              <Button onClick={() => setDetail(null)}>Fechar</Button>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}

function ExternalLinkIcon() {
  return (
    <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
      <path d="M6.2 3.5H3.8A1.3 1.3 0 0 0 2.5 4.8v7.4a1.3 1.3 0 0 0 1.3 1.3h7.4a1.3 1.3 0 0 0 1.3-1.3V9.8" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M9 3.5h3.5V7M12.5 3.5 7.2 8.8" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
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
