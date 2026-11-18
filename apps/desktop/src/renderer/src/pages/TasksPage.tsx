import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import type { AgentDefinition, BoardColumn, IntegrationConnection, NormalizedExternalTask, ProjectIntegrationBinding, SaveTaskInput, Task, TaskExecutionKind, TaskProviderInfo, TaskSource, WorkflowDefinition } from '@agent-studio/contracts';
import { call, errorMessage, subscribe } from '../api';
import { JiraIcon, LinearIcon } from '../icons';
import { useApp } from '../app-context';
import { accountChoices, adapterModelChoices, AUTO_MODEL_ID } from '../model-options';
import { useAction, useAsync } from '../hooks';
import { TaskSession } from '../components/TaskSession';
import { closeChatsForTask } from '../chat-store';
import { ChatPane } from './ChatPage';
import { applyColumnMoves, clearColumnMove, clearStatusReset, noteStatusReset, releaseConfirmedColumnMoves, useColumnMoves, useTaskActivity } from '../running-tasks';
import {
  Badge,
  Button,
  CapsuleButton,
  SplitCapsule,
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
  MenuOptionList,
  PageHeader,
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

function TaskId({ task, onEdit }: { task: Task; onEdit(): void }) {
  const number = taskDisplayId(task);
  const label = sourceLabel(task.source);
  const href = number && task.source !== 'local' && task.url?.startsWith('https://') ? task.url : null;
  const id = !number ? (
    <span className="task-id">—</span>
  ) : href ? (
    <a className="task-id" href={href} target="_blank" rel="noreferrer" title={`Abrir no ${label}`} aria-label={`Abrir ${number} no ${label}`} onClick={(event) => event.stopPropagation()}>
      {number}
    </a>
  ) : task.source === 'local' ? (
    <button type="button" className="task-id" title="Editar" aria-label={`Editar ${number}`} onClick={onEdit}>
      {number}
    </button>
  ) : (
    <span className="task-id">{number}</span>
  );
  return (
    <span className="task-origin" title={label}>
      <SourceIcon source={task.source} />
      {id}
    </span>
  );
}

function SourceIcon({ source }: { source: TaskSource }) {
  if (source === 'local') return <HouseIcon />;
  if (source === 'azure_devops') return <AzureDevOpsIcon className="source-azure" />;
  if (source === 'linear') return <LinearIcon />;
  return <JiraIcon />;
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
  const { currentProject } = useApp();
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
  const [creating, setCreating] = useState(false);
  const [opened, setOpened] = useState<Task | null>(null);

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
        closeChatsForTask(task.id);
        setOpened((current) => (current?.id === task.id ? null : current));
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
  const openTask = (task: Task) => {
    setCreating(false);
    setOpened(task);
  };
  const openedTask = opened ? (tasks.data?.find((task) => task.id === opened.id) ?? opened) : null;
  const workflowsById = new Map((workflows.data ?? []).filter((workflow) => workflow.projectId === currentProject.id).map((workflow) => [workflow.id, workflow]));
  const agentsById = new Map((agents.data ?? []).map((agent) => [agent.id, agent]));

  const openCreate = () => {
    setCreating(true);
    setOpened(null);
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
        {creating ? (
          <TaskEditor
            key="new"
            task={null}
            onCancel={() => setCreating(false)}
            onSaved={() => {
              setCreating(false);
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
              <span>Título</span>
              <span>Tipo de execução</span>
              <span>Status</span>
              <span>Labels</span>
              <span>Execução</span>
              <span />
            </div>
            {visibleTasks.map((task) => {
              const mark = activity.tasks.get(task.id) ?? null;
              return (
                <div key={task.id} className="task-row is-clickable" onClick={() => openTask(task)}>
                  <TaskId task={task} onEdit={() => openTask(task)} />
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
                  <div className="task-actions" onClick={(event) => event.stopPropagation()}>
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
      {openedTask ? (
        <TaskDialog
          task={openedTask}
          columnName={openedTask.columnId ? (columnsById.get(openedTask.columnId)?.name ?? null) : null}
          onClose={() => setOpened(null)}
          onSaved={() => {
            setOpened(null);
            tasks.reload();
          }}
        />
      ) : null}
    </>
  );
  return embedded ? body : <div className="page">{body}</div>;
}

export function TaskDialog({
  task,
  columnName,
  onClose,
  onSaved,
}: {
  task: Task;
  columnName: string | null;
  onClose(): void;
  onSaved(task: Task): void;
}) {
  const chat = executionKindOf(task) === 'chat';
  const [tab, setTab] = useState<'details' | 'run' | 'chat'>('details');
  const number = taskDisplayId(task);
  useEffect(() => {
    if (chat && tab === 'run') setTab('details');
  }, [chat, tab]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || document.querySelector('[data-testid="confirm-dialog"]') || document.querySelector('.menu-select-menu')) return;
      onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="confirm-backdrop task-session-backdrop" onMouseDown={onClose}>
      <div className="form-dialog task-dialog" role="dialog" aria-modal="true" aria-labelledby="task-dialog-title" onMouseDown={(event) => event.stopPropagation()}>
        <div className="form-dialog-head">
          <h2 id="task-dialog-title">
            {number ? <span className="task-session-id">{number}</span> : null}
            <span className="task-session-name">{task.title}</span>
          </h2>
          <button type="button" className="confirm-close" aria-label="Fechar" onClick={onClose}>
            <CloseIcon />
          </button>
        </div>
        <div className="task-dialog-switch">
          <div className="theme-segment" role="radiogroup" aria-label="Seção da tarefa">
            <button type="button" role="radio" aria-checked={tab === 'details'} className={tab === 'details' ? 'on' : ''} onClick={() => setTab('details')}>
              Detalhes
            </button>
            <button type="button" role="radio" aria-checked={tab === 'chat'} className={tab === 'chat' ? 'on' : ''} onClick={() => setTab('chat')}>
              Chat
            </button>
            <button type="button" role="radio" aria-checked={tab === 'run'} className={tab === 'run' ? 'on' : ''} disabled={chat} onClick={() => setTab('run')}>
              Execução
            </button>
          </div>
        </div>
        <div className="task-dialog-pane" hidden={tab !== 'details'}>
          <TaskEditor embedded task={task} onCancel={onClose} onSaved={onSaved} />
        </div>
        <div className="task-dialog-pane" hidden={tab !== 'run'}>
          <TaskSession embedded task={task} columnName={columnName} onClose={onClose} />
        </div>
        <div className="task-dialog-pane" hidden={tab !== 'chat'}>
          {task.projectId ? <ChatPane usage="task" projectId={task.projectId} paneId={task.projectId} taskId={task.id} taskTitle={task.title} /> : null}
        </div>
      </div>
    </div>
  );
}

export function TaskEditor({ task, initialColumnId, embedded = false, onSaved, onCancel }: { task: Task | null; initialColumnId?: string | null; embedded?: boolean; onSaved(t: Task): void; onCancel(): void }) {
  const { currentProject } = useApp();
  const action = useAction();
  const projectId = task?.projectId ?? currentProject?.id ?? null;
  const boardColumns = useAsync(() => (projectId ? call('columns.list', { projectId }) : Promise.resolve([] as BoardColumn[])), [projectId]);
  const workflows = useAsync(() => call('workflows.list', {}), []);
  const agents = useAsync(() => (projectId ? call('agents.list', { projectId }) : Promise.resolve([] as AgentDefinition[])), [projectId]);
  const assistants = useAsync(() => call('adapters.status', {}), []);
  const accounts = useAsync(() => call('accounts.list', {}), []);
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
    accountId: task?.accountId ?? null,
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
          accountId: kind === 'chat' ? (form.accountId ?? null) : undefined,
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
    if (embedded) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  });
  const accountOptions = useMemo(() => accountChoices(assistants.data, accounts.data), [accounts.data, assistants.data]);
  const selectedAccount = accounts.data?.find((item) => item.id === form.accountId);
  const modelOptions = useMemo(() => {
    const options = adapterModelChoices(assistants.data, selectedAccount?.adapterId);
    if (!form.model || !selectedAccount || options.some((option) => option.id === form.model)) return options;
    return [...options, { id: form.model, label: form.model }];
  }, [assistants.data, form.model, selectedAccount]);
  const listsReady = Boolean(assistants.data && accounts.data);
  const chatReady = accountOptions.some((option) => option.id === form.accountId && !option.disabled) && modelOptions.some((option) => option.id === form.model && !option.disabled);
  const executionReady = kind === 'workflow' ? Boolean(form.workflowId) : kind === 'agent' ? Boolean(form.agentId) : kind === 'chat' && chatReady;

  useEffect(() => {
    if (!accounts.data || !assistants.data || !form.accountId) return;
    if (accountOptions.some((option) => option.id === form.accountId)) return;
    setForm((current) => (current.accountId === form.accountId ? { ...current, accountId: null } : current));
  }, [accountOptions, accounts.data, assistants.data, form.accountId]);

  useEffect(() => {
    if (!accounts.data || !assistants.data || form.accountId || !form.adapterId) return;
    const match = accountOptions.find((option) => !option.disabled && accounts.data?.some((account) => account.id === option.id && account.adapterId === form.adapterId));
    if (!match) return;
    setForm((current) => (current.accountId || current.adapterId !== form.adapterId ? current : { ...current, accountId: match.id }));
  }, [accountOptions, accounts.data, assistants.data, form.accountId, form.adapterId]);

  const rememberChat = (adapterId: string, model: string, accountId: string) => {
    if (!task?.id || task.executionKind !== 'chat' || !adapterId || !model) return;
    void call('tasks.setChatModel', { id: task.id, adapterId, model, accountId });
  };
  const chooseKind = (next: TaskExecutionKind | '') => {
    setKind(next);
    setForm({ ...form, executionKind: next || null, workflowId: next === 'workflow' ? form.workflowId : null, agentId: next === 'agent' ? (form.agentId ?? null) : null });
  };
  const formBody = (
    <>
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
          </div>
          {kind === 'chat' ? (
            <div className="grid cols-2">
              <Field label="Conta" required>
                <MenuSelect
                  clearable={false}
                  label="Conta"
                  placeholder="Conta"
                  loading={!listsReady && (assistants.loading || accounts.loading)}
                  value={form.accountId ?? ''}
                  options={accountOptions}
                  onChange={(next) => {
                    const previous = accounts.data?.find((item) => item.id === form.accountId);
                    const account = accounts.data?.find((item) => item.id === next);
                    if (!account) return;
                    const adapterId = previous?.adapterId || form.adapterId || '';
                    const sameAssistant = Boolean(adapterId && account.adapterId === adapterId);
                    const model = sameAssistant && form.model ? form.model : AUTO_MODEL_ID;
                    setForm({ ...form, accountId: account.id, adapterId: account.adapterId, model });
                    rememberChat(account.adapterId, model, account.id);
                  }}
                />
              </Field>
              <Field label="Modelo" required>
                <MenuSelect
                  clearable={false}
                  label="Modelo"
                  placeholder="Modelo"
                  disabled={!selectedAccount}
                  loading={!listsReady && (assistants.loading || accounts.loading)}
                  value={form.model ?? ''}
                  options={modelOptions}
                  onChange={(model) => {
                    setForm({ ...form, model });
                    if (selectedAccount) rememberChat(selectedAccount.adapterId, model, selectedAccount.id);
                  }}
                />
              </Field>
            </div>
          ) : null}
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
            <Button variant="primary" type="submit" disabled={action.busy || !form.title.trim() || !executionReady}>
              Salvar
            </Button>
          </span>
        </div>
    </>
  );
  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (action.busy || !form.title.trim() || !executionReady) return;
    void save();
  };
  if (embedded) {
    return (
      <form className="task-dialog-form" data-testid="task-form" onSubmit={onSubmit}>
        {formBody}
      </form>
    );
  }
  return (
    <div className="confirm-backdrop" onMouseDown={close}>
      <form className="form-dialog" role="dialog" aria-modal="true" aria-labelledby="task-form-title" data-testid="task-form" onMouseDown={(event) => event.stopPropagation()} onSubmit={onSubmit}>
        <div className="form-dialog-head">
          <h2 id="task-form-title">{task ? 'Editar tarefa' : 'Nova tarefa'}</h2>
          <button type="button" className="confirm-close" aria-label="Fechar" onClick={close}>
            <CloseIcon />
          </button>
        </div>
        {formBody}
      </form>
    </div>
  );
}

function integrationConfigured(
  connection: IntegrationConnection,
  binding: ProjectIntegrationBinding | null,
  provider: TaskProviderInfo | undefined,
  columns: readonly { id: string }[],
): binding is ProjectIntegrationBinding & { externalProjectId: string } {
  if (!provider || !connection.hasSecret) return false;
  if (provider.configFields.some((field) => field.required && !connection.config[field.key]?.trim())) return false;
  if (!binding?.externalProjectId || !binding.importColumnId || !columns.some((column) => column.id === binding.importColumnId)) return false;
  if (connection.provider === 'azure_devops') return Boolean(binding.teamId);
  return connection.provider === 'linear';
}

export function AddTaskMenu({ projectId, onAdd, onImported }: { projectId: string; onAdd(): void; onImported(): void }) {
  const connections = useAsync(() => call('integrations.projectList', { projectId }), [projectId]);
  const bindings = useAsync(() => call('integrations.binding', { projectId }), [projectId]);
  const providers = useAsync(() => call('integrations.providers', {}), []);
  const columns = useAsync(() => call('columns.list', { projectId }), [projectId]);
  const [open, setOpen] = useState(false);
  const [importing, setImporting] = useState<IntegrationConnection | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const items = (connections.data ?? [])
    .filter((connection) => connection.provider === 'azure_devops' || connection.provider === 'linear')
    .sort((a, b) => sourceLabel(a.provider).localeCompare(sourceLabel(b.provider), 'pt') || a.name.localeCompare(b.name, 'pt'));
  const bindingOf = (id: string) => bindings.data?.find((item) => item.connectionId === id) ?? null;
  const providerOf = (id: IntegrationConnection['provider']) => providers.data?.find((item) => item.id === id);
  const configured = (connection: IntegrationConnection) => integrationConfigured(connection, bindingOf(connection.id), providerOf(connection.provider), columns.data ?? []);
  const integrationsReady = !connections.loading && !bindings.loading && !providers.loading && !columns.loading;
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
      <SplitCapsule
        label="Adicionar"
        menuLabel="Mais opções"
        menuOpen={open}
        onClick={() => {
          setOpen(false);
          onAdd();
        }}
        onMenu={() => setOpen((current) => !current)}
      >
        <PlusIcon />
        Adicionar
      </SplitCapsule>
      {open ? (
        <ul className="workspace-corner-menu menu-select-menu" role="menu" aria-label="Adicionar">
          <MenuOptionList
            optionRole="menuitem"
            options={items.map((connection) => {
              const ready = configured(connection);
              return {
                id: connection.id,
                label: sourceLabel(connection.provider),
                description: connection.name,
                group: 'Integrações',
                icon: connection.provider === 'azure_devops' ? <AzureDevOpsIcon /> : <LinearIcon />,
                disabled: !ready,
                title: ready ? undefined : 'Configure esta integração no projeto',
              };
            })}
            onPick={(id) => {
              setOpen(false);
              const connection = items.find((item) => item.id === id);
              if (connection && configured(connection)) setImporting(connection);
            }}
          />
          {items.length === 0 && integrationsReady ? (
            <>
              <li className="workspace-corner-label" role="presentation">
                Integrações
              </li>
              <li className="task-add-desc task-add-empty" role="presentation">
                Nenhuma integração nesse projeto
              </li>
            </>
          ) : null}
        </ul>
      ) : null}
      {importing && configured(importing) && importing.provider === 'azure_devops' && bindingOf(importing.id)?.teamId ? (
        <AzureImportDialog
          projectId={projectId}
          connectionId={importing.id}
          connectionName={importing.name}
          externalProjectId={bindingOf(importing.id)!.externalProjectId!}
          teamId={bindingOf(importing.id)!.teamId!}
          onClose={() => setImporting(null)}
          onImported={onImported}
        />
      ) : null}
      {importing && configured(importing) && importing.provider === 'linear' ? (
        <LinearImportDialog
          projectId={projectId}
          connectionId={importing.id}
          connectionName={importing.name}
          externalProjectId={bindingOf(importing.id)!.externalProjectId!}
          onClose={() => setImporting(null)}
          onImported={onImported}
        />
      ) : null}
    </div>
  );
}

function LinearImportDialog({
  projectId,
  connectionId,
  connectionName,
  externalProjectId,
  onClose,
  onImported,
}: {
  projectId: string;
  connectionId: string;
  connectionName: string;
  externalProjectId: string;
  onClose(): void;
  onImported(): void;
}) {
  const action = useAction();
  const [views, setViews] = useState<{ id: string; name: string }[]>([]);
  const [viewsLoading, setViewsLoading] = useState(false);
  const [viewId, setViewId] = useState('');
  const [items, setItems] = useState<NormalizedExternalTask[]>([]);
  const [itemsLoading, setItemsLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [assignee, setAssignee] = useState('');
  const [status, setStatus] = useState<string[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [detail, setDetail] = useState<NormalizedExternalTask | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const itemsFor = useRef('');
  const viewsLoaded = useRef(false);
  const loadViews = () => {
    if (viewsLoaded.current || viewsLoading) return;
    viewsLoaded.current = true;
    setViewsLoading(true);
    void call('integrations.views', { connectionId, externalProjectId })
      .then((next) => setViews(next))
      .catch((err: unknown) => {
        viewsLoaded.current = false;
        setLoadError(errorMessage(err));
      })
      .finally(() => setViewsLoading(false));
  };
  const loadItems = (nextViewId: string) => {
    itemsFor.current = nextViewId;
    setViewId(nextViewId);
    setSelected([]);
    setAssignee('');
    setStatus([]);
    setDetail(null);
    setItemsLoading(true);
    setLoadError(null);
    void call('integrations.workItems', { connectionId, externalProjectId, viewId: nextViewId || undefined, limit: 100 })
      .then((next) => {
        if (itemsFor.current !== nextViewId) return;
        setItems(next);
      })
      .catch((err: unknown) => {
        if (itemsFor.current !== nextViewId) return;
        setItems([]);
        setLoadError(errorMessage(err));
      })
      .finally(() => {
        if (itemsFor.current === nextViewId) setItemsLoading(false);
      });
  };
  useEffect(() => {
    loadItems('');
  }, [connectionId, externalProjectId]);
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
  const people = [...new Set(items.map((item) => item.assignee?.trim()).filter((name): name is string => Boolean(name)))].sort((a, b) => a.localeCompare(b, 'pt-BR'));
  const statuses = [...new Set(items.map((item) => item.state?.trim()).filter((state): state is string => Boolean(state)))].sort((a, b) => a.localeCompare(b, 'pt-BR'));
  const visible = items.filter((item) => matchesStatus(item, status) && matchesAssignee(item, assignee) && matchesTitle(item, query));
  const toggle = (id: string) => setSelected((current) => (current.includes(id) ? current.filter((item) => item !== id) : [...current, id]));
  const importSelected = () =>
    action.run(async () => {
      const result = await call('integrations.importSelected', { projectId, connectionId, externalIds: selected });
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
      <div className="form-dialog import-dialog azure-import" role="dialog" aria-modal="true" aria-labelledby="linear-import-title" aria-busy={viewsLoading || itemsLoading} onMouseDown={(event) => event.stopPropagation()}>
        <div className="form-dialog-head">
          <div className="form-dialog-title">
            <h2 id="linear-import-title">{sourceLabel('linear')}</h2>
            <p>{connectionName}</p>
          </div>
          <button type="button" className="confirm-close" aria-label="Fechar" onClick={onClose}>
            <CloseIcon />
          </button>
        </div>
        <div className="form-dialog-body stack">
          <div className="import-filters">
            <Field label="View">
              <MenuSelect
                searchable
                label="View"
                value={viewId}
                loading={viewsLoading}
                options={views.map((view) => ({ id: view.id, label: view.name }))}
                onOpen={loadViews}
                onChange={(next) => loadItems(next)}
              />
            </Field>
            <Field label="Título">
              <input value={query} aria-label="Título" onChange={(event) => setQuery(event.target.value)} />
            </Field>
            <Field label="Usuário">
              <MenuSelect
                searchable
                label="Usuário"
                value={assignee}
                disabled={itemsLoading}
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
                disabled={itemsLoading}
                options={statuses.map((state) => ({ id: state, label: state }))}
                onChange={setStatus}
              />
            </Field>
          </div>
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
                    <td className="muted import-loading" colSpan={5}>
                      Carregando tarefas…
                    </td>
                  </tr>
                ) : visible.length === 0 ? (
                  <tr>
                    <td className="muted table-empty" colSpan={5}>
                      Nenhuma tarefa encontrada
                    </td>
                  </tr>
                ) : (
                  visible.map((item) => (
                    <tr key={item.externalId}>
                      <td className="col-tools">
                        <input type="checkbox" aria-label={`Selecionar ${item.title}`} checked={selected.includes(item.externalId)} onChange={() => toggle(item.externalId)} />
                      </td>
                      <td className="col-id">
                        <ImportWorkItemId item={item} label={item.key ?? item.externalId} place="Linear" />
                      </td>
                      <td>
                        <button type="button" className="import-title" onClick={() => setDetail(item)}>
                          {item.title}
                        </button>
                      </td>
                      <td className="col-user">{item.assignee ?? ''}</td>
                      <td>{item.state}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
          {notice ? <InfoBanner>{notice}</InfoBanner> : null}
          <ErrorBanner message={loadError ?? action.error} onClose={action.clear} />
        </div>
        <div className="form-dialog-actions">
          {!itemsLoading ? (
            <Button variant="primary" disabled={action.busy || selected.length === 0} onClick={() => void importSelected()}>
              Importar
            </Button>
          ) : null}
        </div>
      </div>
    </div>
    {detail ? <ImportDetailDialog item={detail} place="Linear" idLabel={detail.key ?? detail.externalId} onClose={() => setDetail(null)} /> : null}
    </>
  );
}

function AzureImportDialog({
  projectId,
  connectionId,
  connectionName,
  externalProjectId,
  teamId,
  onClose,
  onImported,
}: {
  projectId: string;
  connectionId: string;
  connectionName: string;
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
  const sprintsLoaded = useRef(false);
  const loadSprints = () => {
    if (sprintsLoaded.current) return;
    sprintsLoaded.current = true;
    setSprintsLoading(true);
    void call('integrations.sprints', { connectionId, externalProjectId, teamId })
      .then((next) => setSprints(next))
      .catch((err: unknown) => {
        sprintsLoaded.current = false;
        setLoadError(errorMessage(err));
      })
      .finally(() => setSprintsLoading(false));
  };
  useEffect(() => {
    loadSprints();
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
      const result = await call('integrations.importSelected', { projectId, connectionId, externalIds: selected });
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
            <div className="form-dialog-title">
              <h2 id="azure-import-title">{sourceLabel('azure_devops')}</h2>
              <p>{connectionName}</p>
            </div>
            <button type="button" className="confirm-close" aria-label="Fechar" onClick={onClose}>
              <CloseIcon />
            </button>
          </div>
          <div className="form-dialog-body stack">
            <div className="azure-import-fields">
              <div className="import-sprint">
                <Field label="Sprint">
                  <MenuSelect
                    searchable
                    label="Sprint"
                    value={iterationId}
                    loading={sprintsLoading}
                    options={sprints.map((sprint) => ({ id: sprint.id, label: sprint.name }))}
                    onOpen={loadSprints}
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
              </div>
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
            {iterationId && !itemsLoading ? (
              <Button variant="primary" disabled={action.busy || selected.length === 0} onClick={() => void importSelected()}>
                Importar
              </Button>
            ) : null}
          </div>
        </div>
      </div>
      {detail ? <ImportDetailDialog item={detail} place="Azure DevOps" idLabel={`#${detail.externalId}`} onClose={() => setDetail(null)} /> : null}
    </>
  );
}

function ImportDetailDialog({ item, place, idLabel, onClose }: { item: NormalizedExternalTask; place: string; idLabel: string; onClose(): void }) {
  const href = item.url?.startsWith('https://') ? item.url : null;
  return (
    <div className="confirm-backdrop" onMouseDown={onClose}>
      <div className="form-dialog import-detail" role="dialog" aria-modal="true" aria-labelledby="import-detail-title" onMouseDown={(event) => event.stopPropagation()}>
        <div className="form-dialog-head">
          <div className="import-detail-title">
            <div className="import-detail-heading">
              <h2 id="import-detail-title">{item.title}</h2>
              {href ? (
                <a className="import-detail-link" href={href} target="_blank" rel="noreferrer" title={`Abrir no ${place}`} aria-label={`Abrir no ${place}`}>
                  <ExternalLinkIcon />
                </a>
              ) : null}
            </div>
            <p>{idLabel}</p>
          </div>
          <button type="button" className="confirm-close" aria-label="Fechar" onClick={onClose}>
            <CloseIcon />
          </button>
        </div>
        <div className="form-dialog-body">
          <p className="import-detail-text">{item.description.trim()}</p>
        </div>
        <div className="form-dialog-actions">
          <Button onClick={onClose}>Fechar</Button>
        </div>
      </div>
    </div>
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

function ImportWorkItemId({ item, label = item.externalId, place = 'Azure DevOps' }: { item: NormalizedExternalTask; label?: string; place?: string }) {
  const href = item.url?.startsWith('https://') ? item.url : null;
  if (!href) return label;
  return (
    <a className="import-id" href={href} target="_blank" rel="noreferrer" title={`Abrir no ${place}`} aria-label={`Abrir ${label} no ${place}`}>
      {label}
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
