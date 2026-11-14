import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { createPortal } from 'react-dom';
import type { BoardColumn, Task, TaskSource } from '@agent-studio/contracts';
import { call, subscribe } from '../api';
import { ColumnManager } from '../components/ColumnManager';
import { ColumnGlyph, GripIcon } from '../components/ColumnIcons';
import { layoutCenter, rememberEdges, shiftColumn, slide } from '../column-order';
import { useApp, type BoardView } from '../app-context';
import { openChatForTask } from '../chat-store';
import { useAction, useAsync } from '../hooks';
import { applyColumnMoves, clearColumnMove, clearStatusReset, noteStatusReset, releaseConfirmedColumnMoves, useColumnMoves, useTaskActivity, type TaskActivity } from '../running-tasks';
import { LinearIcon } from '../icons';
import { AzureDevOpsIcon, CloseIcon, Empty, ErrorBanner, HouseIcon, PageHeader, PencilIcon, TaskActivityMark, TrashIcon, confirmAction } from '../ui';
import { TaskSession } from '../components/TaskSession';
import { AddTaskMenu, TaskEditor, TaskToolbar, TasksPage } from './TasksPage';

type TaskDrag = { taskId: string; columnId: string; index: number };
type CardArm = {
  taskId: string;
  columnId: string;
  index: number;
  x: number;
  y: number;
  origin: { left: number; top: number; offsetX: number; offsetY: number; width: number };
};
type CardSlot = { task: Task; role: 'card' | 'clone' | 'source' };

function byBoardPosition(a: Task, b: Task): number {
  return a.boardPosition - b.boardPosition || b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id);
}

/** A origem fica montada para o ponteiro não se perder. A cópia ocupa o lugar de destino. */
function columnSlots(tasks: readonly Task[], columnId: string, drag: TaskDrag | null): CardSlot[] {
  const columnTasks = tasks.filter((task) => task.columnId === columnId).sort(byBoardPosition);
  const slots: CardSlot[] = columnTasks.filter((task) => task.id !== drag?.taskId).map((task) => ({ task, role: 'card' }));
  if (drag?.columnId === columnId) {
    const moving = tasks.find((task) => task.id === drag.taskId);
    if (moving) slots.splice(Math.max(0, Math.min(drag.index, slots.length)), 0, { task: moving, role: 'clone' });
  }
  const source = columnTasks.find((task) => task.id === drag?.taskId);
  if (source) slots.push({ task: source, role: 'source' });
  return slots;
}

function applyBoardMove(tasks: readonly Task[], taskId: string, columnId: string, index: number): Task[] {
  const moving = tasks.find((task) => task.id === taskId);
  if (!moving) return [...tasks];
  const others = tasks.filter((task) => task.id !== taskId);
  const column = others.filter((task) => task.columnId === columnId).sort(byBoardPosition);
  const rest = others.filter((task) => task.columnId !== columnId);
  column.splice(Math.max(0, Math.min(index, column.length)), 0, { ...moving, columnId });
  return [...rest, ...column.map((task, position) => ({ ...task, boardPosition: position }))];
}

const SOURCE_LABEL: Record<Exclude<TaskSource, 'local'>, string> = {
  azure_devops: 'Azure DevOps',
  linear: 'Linear',
  jira: 'Jira',
};

/** Quadro das tarefas do projeto selecionado na árvore. */
export function BoardPage() {
  const { currentProject, boardView, setBoardView, navigate } = useApp();
  const action = useAction();
  const activity = useTaskActivity();
  const [creatingTask, setCreatingTask] = useState(false);
  const [editingTask, setEditingTask] = useState<Task | null>(null);
  const [taskSearch, setTaskSearch] = useState('');
  const [taskColumnId, setTaskColumnId] = useState('');
  const [managingId, setManagingId] = useState<string | null>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dragOrder, setDragOrder] = useState<string[] | null>(null);
  const [taskDrag, setTaskDrag] = useState<TaskDrag | null>(null);
  const [sessionTaskId, setSessionTaskId] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const boardRef = useRef<HTMLDivElement>(null);
  const draggingRef = useRef<string | null>(null);
  const orderRef = useRef<string[]>([]);
  const taskDragRef = useRef<TaskDrag | null>(null);
  const armRef = useRef<CardArm | null>(null);
  const columnShift = useRef(new Map<string, number>());
  const cardShift = useRef(new Map<string, number>());
  const tasksRef = useRef<Task[] | undefined>(undefined);
  const overRef = useRef<string | null>(null);
  const taskListeners = useRef(false);
  const ghostRef = useRef<HTMLDivElement>(null);
  const ghostBox = useRef<{ x: number; y: number; offsetX: number; offsetY: number; width: number } | null>(null);
  const columns = useAsync(
    () => (currentProject ? call('columns.list', { projectId: currentProject.id }) : Promise.resolve([] as BoardColumn[])),
    [currentProject?.id],
  );
  const tasks = useAsync(
    () => (currentProject ? call('tasks.list', { projectId: currentProject.id, search: taskSearch.trim() || undefined }) : Promise.resolve([] as Task[])),
    [currentProject?.id, taskSearch],
  );
  const columnMoves = useColumnMoves();
  const boardTasks = applyColumnMoves(tasks.data, columnMoves);
  tasksRef.current = boardTasks;
  overRef.current = over;
  useEffect(() => subscribe('run.updated', () => tasks.reload()), [tasks.reload]);
  useEffect(() => releaseConfirmedColumnMoves(tasks.data), [tasks.data]);
  const backlogId = columns.data?.find((column) => column.backlog)?.id;
  const archivedId = columns.data?.find((column) => column.archived)?.id;

  useLayoutEffect(() => {
    slide(boardRef.current?.querySelectorAll<HTMLElement>('[data-column-id]'), columnShift.current, 'x', 'data-column-id');
  }, [dragOrder]);

  useLayoutEffect(() => {
    slide(boardRef.current?.querySelectorAll<HTMLElement>('[data-task-id]'), cardShift.current, 'y', 'data-task-id');
    const box = ghostBox.current;
    const ghost = ghostRef.current;
    if (!taskDrag || !box || !ghost) return;
    ghost.style.width = `${box.width}px`;
    ghost.style.transform = `translate3d(${box.x}px, ${box.y}px, 0)`;
  }, [taskDrag]);

  const taskHandlers = useRef({
    move(_event: PointerEvent) {},
    up() {},
    cancel() {},
  });
  const taskListen = useRef({ add() {}, remove() {} });
  const armHandlers = useRef({
    move(_event: PointerEvent) {},
    up() {},
    cancel() {},
  });
  const armListen = useRef({ add() {}, remove() {} });

  useEffect(() => {
    const move = (event: PointerEvent) => taskHandlers.current.move(event);
    const up = () => taskHandlers.current.up();
    const cancel = () => taskHandlers.current.cancel();
    const api = {
      add() {
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', up);
        window.addEventListener('pointercancel', cancel);
      },
      remove() {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        window.removeEventListener('pointercancel', cancel);
      },
    };
    taskListen.current = api;
    return () => api.remove();
  }, []);

  useEffect(() => {
    const move = (event: PointerEvent) => armHandlers.current.move(event);
    const up = () => armHandlers.current.up();
    const cancel = () => armHandlers.current.cancel();
    const api = {
      add() {
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', up);
        window.addEventListener('pointercancel', cancel);
      },
      remove() {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        window.removeEventListener('pointercancel', cancel);
      },
    };
    armListen.current = api;
    return () => api.remove();
  }, []);

  if (!currentProject) {
    return (
      <div className="page">
        <PageHeader title="Tarefas" subtitle="Selecione um projeto na árvore à esquerda" />
        <Empty title="Nenhum projeto selecionado">Clique em um projeto na árvore para abrir o board dele.</Empty>
      </div>
    );
  }

  const project = currentProject;
  const viewSwitch = <BoardViewSwitch view={boardView} onChange={setBoardView} />;
  if (boardView === 'list') {
    return (
      <div className="page board-page">
        <TasksPage
          embedded
          leadingActions={viewSwitch}
          search={taskSearch}
          columnId={taskColumnId}
          onSearchChange={setTaskSearch}
          onColumnChange={setTaskColumnId}
        />
      </div>
    );
  }
  const boardHeader = <PageHeader title="Tarefas" />;
  const placeTask = (next: TaskDrag | null) => {
    rememberEdges(boardRef.current, '[data-task-id]', 'data-task-id', 'y', cardShift.current);
    taskDragRef.current = next;
    setTaskDrag(next);
  };

  const move = (task: Task, columnId: string, index: number) => {
    const current = boardTasks.filter((item) => item.columnId === task.columnId).sort(byBoardPosition);
    const at = Math.max(0, Math.min(index, boardTasks.filter((item) => item.columnId === columnId && item.id !== task.id).length));
    if (task.columnId === columnId && current.findIndex((item) => item.id === task.id) === at) {
      placeTask(null);
      setOver(null);
      return;
    }
    const columnChanged = task.columnId !== columnId;
    if (columnChanged) {
      clearColumnMove(task.id);
      noteStatusReset(task.id, new Date().toISOString());
    }
    if (boardTasks.length > 0) tasks.setData(applyBoardMove(boardTasks, task.id, columnId, at));
    placeTask(null);
    setOver(null);
    void action.run(async () => {
      const saved = await call('tasks.save', {
        id: task.id,
        title: task.title,
        description: task.description,
        acceptanceCriteria: task.acceptanceCriteria,
        status: task.status,
        columnId,
        boardIndex: at,
        labels: task.labels,
        projectId: task.projectId,
        workflowId: task.workflowId,
        executionKind: task.executionKind,
        agentId: task.agentId,
      });
      if (columnChanged) {
        if (saved.columnId !== task.columnId && saved.statusResetAt) noteStatusReset(task.id, saved.statusResetAt);
        else clearStatusReset(task.id);
      }
      tasks.reload();
      return true;
    }).then((saved) => {
      if (!saved && columnChanged) clearStatusReset(task.id);
    });
  };

  const stopTaskDrag = () => {
    if (!taskListeners.current) return;
    taskListeners.current = false;
    taskListen.current.remove();
  };

  const placeGhost = (clientX: number, clientY: number) => {
    const box = ghostBox.current;
    const ghost = ghostRef.current;
    if (!box || !ghost) return;
    box.x = clientX - box.offsetX;
    box.y = clientY - box.offsetY;
    ghost.style.transform = `translate3d(${box.x}px, ${box.y}px, 0)`;
  };

  const trackTaskDrag = (event: PointerEvent) => {
    const current = taskDragRef.current;
    if (!current) return;
    placeGhost(event.clientX, event.clientY);
    const hit = document.elementFromPoint(event.clientX, event.clientY);
    const columnEl = hit?.closest<HTMLElement>('[data-column-id]');
    const columnId = columnEl?.dataset.columnId;
    if (!columnEl || !columnId) return;
    const cardEl = hit?.closest<HTMLElement>('[data-task-id]');
    if (cardEl?.dataset.taskId === current.taskId) {
      if (overRef.current !== columnId) {
        overRef.current = columnId;
        setOver(columnId);
      }
      return;
    }
    const without = (tasksRef.current ?? []).filter((item) => item.columnId === columnId && item.id !== current.taskId).sort(byBoardPosition);
    let index = without.length;
    const hitId = cardEl?.dataset.taskId;
    if (cardEl && hitId) {
      const found = without.findIndex((item) => item.id === hitId);
      const body = cardEl.parentElement;
      const after =
        body instanceof HTMLElement &&
        event.clientY > body.getBoundingClientRect().top - body.scrollTop + cardEl.offsetTop + cardEl.offsetHeight / 2;
      index = (found < 0 ? without.length : found) + (after ? 1 : 0);
    } else {
      const first = columnEl.querySelector<HTMLElement>('[data-task-id]');
      if (first && event.clientY < first.getBoundingClientRect().top) index = 0;
    }
    if (overRef.current !== columnId) {
      overRef.current = columnId;
      setOver(columnId);
    }
    if (current.columnId === columnId && current.index === index) return;
    placeTask({ taskId: current.taskId, columnId, index });
  };

  const finishTaskDrag = () => {
    if (!taskListeners.current) return;
    const current = taskDragRef.current;
    stopTaskDrag();
    const task = current ? (tasksRef.current ?? []).find((item) => item.id === current.taskId) : undefined;
    if (!current || !task) {
      placeTask(null);
      setOver(null);
      return;
    }
    move(task, current.columnId, current.index);
  };

  const cancelTaskDrag = () => {
    if (!taskListeners.current) return;
    stopTaskDrag();
    cardShift.current.clear();
    placeTask(null);
    setOver(null);
  };

  taskHandlers.current.move = trackTaskDrag;
  taskHandlers.current.up = finishTaskDrag;
  taskHandlers.current.cancel = cancelTaskDrag;

  const beginTaskDrag = (
    task: Task,
    columnId: string,
    index: number,
    origin: { left: number; top: number; offsetX: number; offsetY: number; width: number },
  ) => {
    stopTaskDrag();
    ghostBox.current = { x: origin.left, y: origin.top, offsetX: origin.offsetX, offsetY: origin.offsetY, width: origin.width };
    taskListeners.current = true;
    taskListen.current.add();
    overRef.current = columnId;
    setOver(columnId);
    placeTask({ taskId: task.id, columnId, index });
  };

  const releaseArm = () => {
    armRef.current = null;
    armListen.current.remove();
  };
  const openTask = (taskId: string) => {
    const task = (tasksRef.current ?? []).find((item) => item.id === taskId);
    const kind = task?.executionKind ?? (task?.workflowId ? 'workflow' : task?.agentId ? 'agent' : null);
    if (task && kind === 'chat' && task.projectId) {
      openChatForTask(task.projectId, task.id, task.title);
      navigate({ page: 'chat' });
      return;
    }
    if (task && kind === 'workflow' && task.workflowId) {
      navigate({ page: 'workflows', id: task.workflowId });
      return;
    }
    setSessionTaskId(taskId);
  };
  armHandlers.current.move = (event) => {
    const arm = armRef.current;
    if (!arm) return;
    if ((event.buttons & 1) === 0) {
      releaseArm();
      return;
    }
    if (Math.hypot(event.clientX - arm.x, event.clientY - arm.y) < 5) return;
    const task = (tasksRef.current ?? []).find((item) => item.id === arm.taskId);
    const next = { columnId: arm.columnId, index: arm.index, origin: arm.origin };
    releaseArm();
    if (!task) return;
    beginTaskDrag(task, next.columnId, next.index, next.origin);
    trackTaskDrag(event);
  };
  armHandlers.current.up = () => {
    if (!armRef.current) return;
    releaseArm();
  };
  armHandlers.current.cancel = () => {
    if (!armRef.current) return;
    releaseArm();
  };

  const finishColumnDrag = () => {
    draggingRef.current = null;
    setDraggingId(null);
  };

  const commitColumnOrder = (ids: readonly string[]) => {
    const full = archivedId && !ids.includes(archivedId) ? [...ids, archivedId] : [...ids];
    const current = (columns.data ?? []).map((column) => column.id);
    columnShift.current.clear();
    finishColumnDrag();
    if (full.length === 0 || full.join() === current.join()) {
      setDragOrder(null);
      return;
    }
    void (async () => {
      const saved = await action.run(() => call('columns.reorder', { projectId: project.id, ids: full }));
      if (saved) columns.setData(saved);
      setDragOrder(null);
    })();
  };

  const moveColumnWithPointer = (clientX: number) => {
    const draggedId = draggingRef.current;
    const root = boardRef.current;
    if (!draggedId || !root) return;
    const ids = orderRef.current;
    const from = ids.indexOf(draggedId);
    if (from < 1) return;
    const nodes = new Map<string, HTMLElement>();
    root.querySelectorAll<HTMLElement>('[data-column-id]').forEach((element) => {
      const id = element.dataset.columnId;
      if (id) nodes.set(id, element);
    });
    const leftId = ids[from - 1];
    const rightId = ids[from + 1];
    const right = rightId ? nodes.get(rightId) : undefined;
    const left = leftId && leftId !== backlogId ? nodes.get(leftId) : undefined;
    let direction: -1 | 1 | null = null;
    if (right && clientX > layoutCenter(right, root, 'x')) direction = 1;
    if (direction === null && left && clientX < layoutCenter(left, root, 'x')) direction = -1;
    if (direction === null) return;
    const next = shiftColumn(ids, draggedId, direction, backlogId);
    if (!next) return;
    rememberEdges(root, '[data-column-id]', 'data-column-id', 'x', columnShift.current);
    orderRef.current = next;
    setDragOrder([...next]);
  };

  const startColumnDrag = (event: ReactPointerEvent<HTMLButtonElement>, columnId: string) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const ids = (columns.data ?? []).filter((item) => !item.archived).map((item) => item.id);
    draggingRef.current = columnId;
    orderRef.current = ids;
    columnShift.current.clear();
    boardRef.current?.querySelectorAll<HTMLElement>('[data-column-id]').forEach((element) => {
      element.getAnimations().forEach((animation) => animation.cancel());
    });
    setDraggingId(columnId);
    setDragOrder(ids);
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const removeTask = (task: Task) => {
    void (async () => {
      const ok = await confirmAction(`A tarefa “${task.title}” será excluída.`, { title: 'Excluir tarefa' });
      if (!ok) return;
      await action.run(async () => {
        const result = await call('tasks.delete', { id: task.id });
        if (!result.deleted) throw new Error('Não foi possível excluir a tarefa.');
        setSessionTaskId((current) => (current === task.id ? null : current));
        tasks.reload();
      });
    })();
  };

  const sessionTask = sessionTaskId ? (boardTasks.find((task) => task.id === sessionTaskId) ?? null) : null;
  const allColumns = columns.data ?? [];
  const savedColumns = allColumns.filter((column) => !column.archived);
  const visualIds = dragOrder ?? savedColumns.map((column) => column.id);

  return (
    <div className="page board-page">
      {boardHeader}
      <TaskToolbar
        search={taskSearch}
        columnId={taskColumnId}
        columns={savedColumns}
        onSearch={setTaskSearch}
        onColumnId={setTaskColumnId}
        leading={
          <>
            <BoardSearch value={taskSearch} onChange={setTaskSearch} />
            {viewSwitch}
          </>
        }
        showSearch={false}
        add={
          <AddTaskMenu
            projectId={project.id}
            onAdd={() => {
              setEditingTask(null);
              setCreatingTask(true);
            }}
            onImported={() => tasks.reload()}
          />
        }
        showColumnFilter={false}
      />
      <ErrorBanner message={action.error ?? columns.error ?? tasks.error} onClose={action.clear} />
      <div className="board" ref={boardRef}>
        {savedColumns.map((column) => {
          const cards = columnSlots(boardTasks, column.id, taskDrag);
          const backlog = column.backlog;
          return (
            <section
              key={column.id}
              data-column-id={column.id}
              className={`board-col ${over === column.id && !draggingId ? 'drop-target' : ''} ${draggingId === column.id ? 'is-dragging' : ''}`}
              style={{ borderTopColor: column.color, ['--col-tint' as string]: column.color, order: visualIds.indexOf(column.id) }}
            >
              <header
                className="board-col-head"
                onDoubleClick={(event) => {
                  if (event.target instanceof Element && event.target.closest('button')) return;
                  setManagingId(column.id);
                }}
              >
                {backlog ? null : (
                  <button
                    type="button"
                    className="board-col-grip"
                    aria-label={`Reordenar ${column.name}`}
                    title="Arrastar para reordenar"
                    onPointerDown={(event) => startColumnDrag(event, column.id)}
                    onPointerMove={(event) => {
                      if (draggingRef.current === column.id) moveColumnWithPointer(event.clientX);
                    }}
                    onPointerUp={(event) => {
                      if (draggingRef.current !== column.id) return;
                      if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
                      commitColumnOrder(orderRef.current);
                    }}
                    onPointerCancel={() => {
                      if (draggingRef.current !== column.id) return;
                      columnShift.current.clear();
                      setDragOrder(null);
                      finishColumnDrag();
                    }}
                  >
                    <GripIcon />
                  </button>
                )}
                <span className="board-col-mark" style={{ color: column.color }} title={column.description || undefined}>
                  <ColumnGlyph name={column.icon} />
                </span>
                <span className="board-col-title ellipsis" title={column.description || undefined}>
                  {column.name}
                </span>
                <span className="tree-count">{cards.filter((slot) => slot.role !== 'source').length}</span>
              </header>
              <div className="board-col-body">
                {cards.map(({ task, role }) => (
                  <article
                    key={role === 'clone' ? `${task.id}-clone` : task.id}
                    data-task-id={role === 'source' ? undefined : task.id}
                    className={`board-card ${role === 'clone' ? 'is-clone' : ''} ${role === 'source' ? 'is-source' : ''}`}
                    onPointerDown={(event) => {
                      if (role !== 'card' || event.button !== 0) return;
                      if (event.target instanceof Element && event.target.closest('a, button')) return;
                      event.preventDefault();
                      releaseArm();
                      const index = boardTasks.filter((item) => item.columnId === column.id).sort(byBoardPosition).findIndex((item) => item.id === task.id);
                      const rect = event.currentTarget.getBoundingClientRect();
                      armRef.current = {
                        taskId: task.id,
                        columnId: column.id,
                        index: Math.max(0, index),
                        x: event.clientX,
                        y: event.clientY,
                        origin: {
                          left: rect.left,
                          top: rect.top,
                          offsetX: event.clientX - rect.left,
                          offsetY: event.clientY - rect.top,
                          width: rect.width,
                        },
                      };
                      armListen.current.add();
                    }}
                  >
                    <CardFace
                      task={task}
                      activity={activity.tasks.get(task.id) ?? null}
                      onDetails={role === 'card' ? () => openTask(task.id) : undefined}
                      onEdit={role === 'card' ? () => { setCreatingTask(false); setEditingTask(task); } : undefined}
                      onDelete={role === 'card' ? () => removeTask(task) : undefined}
                    />
                  </article>
                ))}
              </div>
            </section>
          );
        })}
      </div>
      {taskDrag ? (
        <div ref={ghostRef} className="board-card board-card-ghost" aria-hidden>
          <CardFace task={boardTasks.find((item) => item.id === taskDrag.taskId) ?? null} activity={activity.tasks.get(taskDrag.taskId) ?? null} />
        </div>
      ) : null}
      {creatingTask ? (
        <TaskEditor
          task={null}
          initialColumnId={(columns.data ?? []).find((column) => column.backlog)?.id ?? null}
          onCancel={() => setCreatingTask(false)}
          onSaved={() => {
            setCreatingTask(false);
            tasks.reload();
          }}
        />
      ) : null}
      {editingTask ? (
        <TaskEditor
          task={editingTask}
          onCancel={() => setEditingTask(null)}
          onSaved={() => {
            setEditingTask(null);
            tasks.reload();
          }}
        />
      ) : null}
      {sessionTask ? (
        <TaskSession
          task={sessionTask}
          columnName={allColumns.find((column) => column.id === sessionTask.columnId)?.name ?? null}
          onClose={() => setSessionTaskId(null)}
          onDelete={() => removeTask(sessionTask)}
        />
      ) : null}
      {managingId ? (
        <ColumnManager
          projectId={project.id}
          columns={allColumns}
          tasks={boardTasks}
          initialId={managingId}
          onClose={() => setManagingId(null)}
          onChanged={() => {
            columns.reload();
            tasks.reload();
          }}
        />
      ) : null}
    </div>
  );
}

function CardFace({
  task,
  activity = null,
  onDetails,
  onEdit,
  onDelete,
}: {
  task: Task | null;
  activity?: TaskActivity | null;
  onDetails?: () => void;
  onEdit?: () => void;
  onDelete?: () => void;
}) {
  if (!task) return null;
  return (
    <>
      <div className="board-card-top">
        <TaskIdentity task={task} onEdit={task.source === 'local' ? onEdit : undefined} />
        {onDetails && onEdit && onDelete ? <CardMenu title={task.title} onDetails={onDetails} onEdit={onEdit} onDelete={onDelete} /> : null}
      </div>
      <strong className="board-card-title">{task.title}</strong>
      {task.labels.length > 0 ? <div className="muted small">{task.labels.join(' · ')}</div> : null}
      {activity === 'approval' ? (
        <span className="board-card-status">
          <TaskActivityMark activity="approval" />
          <span>Aguardando aprovação</span>
        </span>
      ) : activity ? (
        <TaskActivityMark activity={activity} className="board-card-running" />
      ) : null}
    </>
  );
}

function CardMenu({ title, onDetails, onEdit, onDelete }: { title: string; onDetails(): void; onEdit(): void; onDelete(): void }) {
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLUListElement>(null);
  const [open, setOpen] = useState(false);
  const [box, setBox] = useState<{ top: number; left: number } | null>(null);

  useLayoutEffect(() => {
    if (!open) {
      setBox(null);
      return;
    }
    const button = buttonRef.current;
    const panel = panelRef.current;
    if (!button || !panel) return;
    const anchor = button.getBoundingClientRect();
    const width = panel.offsetWidth;
    const height = panel.offsetHeight;
    const margin = 8;
    let top = anchor.bottom + 4;
    if (top + height > window.innerHeight - margin) top = Math.max(margin, anchor.top - height - 4);
    let left = anchor.right - width;
    left = Math.max(margin, Math.min(left, window.innerWidth - width - margin));
    setBox((current) => (current?.top === top && current.left === left ? current : { top, left }));
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent) => {
      const target = event.target as Node;
      if (buttonRef.current?.contains(target) || panelRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    const dismiss = () => setOpen(false);
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', onKey);
    window.addEventListener('scroll', dismiss, true);
    window.addEventListener('resize', dismiss);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('scroll', dismiss, true);
      window.removeEventListener('resize', dismiss);
    };
  }, [open]);

  const choose = (action: () => void) => {
    setOpen(false);
    action();
  };

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className="tree-action board-card-menu"
        aria-label={`Opções de ${title}`}
        aria-haspopup="menu"
        aria-expanded={open}
        onPointerDown={(event) => event.stopPropagation()}
        onClick={(event) => {
          event.stopPropagation();
          setOpen((current) => !current);
        }}
      >
        <span className="tree-action-icon">
          <DotsIcon />
        </span>
      </button>
      {open
        ? createPortal(
            <ul ref={panelRef} className="workspace-corner-menu tree-dropdown" role="menu" style={{ top: box?.top ?? 0, left: box?.left ?? 0, visibility: box ? 'visible' : 'hidden' }}>
              <li role="none">
                <button type="button" role="menuitem" onClick={() => choose(onDetails)}>
                  <DetailsIcon />
                  <span>Detalhes</span>
                </button>
              </li>
              <li role="none">
                <button type="button" role="menuitem" onClick={() => choose(onEdit)}>
                  <PencilIcon />
                  <span>Editar</span>
                </button>
              </li>
              <li className="tree-dropdown-sep" role="separator" />
              <li role="none">
                <button type="button" role="menuitem" className="danger" onClick={() => choose(onDelete)}>
                  <TrashIcon />
                  <span>Excluir</span>
                </button>
              </li>
            </ul>,
            document.body,
          )
        : null}
    </>
  );
}

function DetailsIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path d="M3.5 4.2h9M3.5 8h9M3.5 11.8h5.5" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
    </svg>
  );
}

function DotsIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="8" cy="3.5" r="1.15" fill="currentColor" />
      <circle cx="8" cy="8" r="1.15" fill="currentColor" />
      <circle cx="8" cy="12.5" r="1.15" fill="currentColor" />
    </svg>
  );
}

function TaskIdentity({ task, onEdit }: { task: Task; onEdit?: () => void }) {
  const raw = task.source === 'local' ? (task.localNumber == null ? null : String(task.localNumber)) : task.externalKey;
  if (!raw) return null;
  const number = raw.startsWith('#') ? raw : `#${raw}`;
  const label = task.source === 'local' ? 'Local' : SOURCE_LABEL[task.source];
  const href = task.source !== 'local' && task.url?.startsWith('https://') ? task.url : null;
  const icon = task.source === 'local' ? <HouseIcon /> : task.source === 'azure_devops' ? <AzureDevOpsIcon className="source-azure" /> : task.source === 'linear' ? <LinearIcon /> : null;
  const key = href ? (
    <a
      className="board-card-key mono"
      href={href}
      target="_blank"
      rel="noreferrer"
      draggable={false}
      title={`Abrir no ${label}`}
      aria-label={`Abrir ${number} no ${label}`}
      onDragStart={(event) => event.preventDefault()}
      onMouseDown={(event) => event.stopPropagation()}
    >
      {number}
    </a>
  ) : onEdit ? (
    <button
      type="button"
      className="board-card-key mono"
      title="Editar"
      aria-label={`Editar ${number}`}
      onMouseDown={(event) => event.stopPropagation()}
      onClick={onEdit}
    >
      {number}
    </button>
  ) : (
    <span className="board-card-key mono">{number}</span>
  );
  return (
    <span className="board-card-origin" title={label}>
      {icon}
      {key}
    </span>
  );
}

function BoardSearch({ value, onChange }: { value: string; onChange(value: string): void }) {
  const [open, setOpen] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (open) inputRef.current?.focus();
  }, [open]);
  return (
    <div className={`theme-segment theme-segment-icons board-search${open ? ' is-open' : ''}${value ? ' has-text' : ''}`}>
      <button
        type="button"
        className={!open && value.trim() ? 'on' : ''}
        aria-label="Pesquisar"
        aria-expanded={open}
        title="Pesquisar"
        onClick={() => setOpen((current) => !current)}
      >
        <SearchIcon />
      </button>
      <div className="board-search-field">
        <input
          ref={inputRef}
          value={value}
          placeholder="Buscar por título, descrição ou id"
          aria-label="Pesquisar tarefas"
          tabIndex={open ? 0 : -1}
          onChange={(event) => onChange(event.target.value)}
          onBlur={(event) => {
            const next = event.relatedTarget;
            if (next instanceof Node && event.currentTarget.closest('.board-search')?.contains(next)) return;
            if (!value.trim()) setOpen(false);
          }}
          onKeyDown={(event) => {
            if (event.key === 'Escape') setOpen(false);
          }}
        />
        {value ? (
          <button
            type="button"
            className="board-search-clear"
            aria-label="Limpar"
            title="Limpar"
            tabIndex={open ? 0 : -1}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
              onChange('');
              inputRef.current?.focus();
            }}
          >
            <CloseIcon />
          </button>
        ) : null}
      </div>
    </div>
  );
}

function SearchIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="7" cy="7" r="4.25" fill="none" stroke="currentColor" strokeWidth="1.4" />
      <path d="M10.2 10.2 13.2 13.2" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  );
}

function BoardViewSwitch({ view, onChange }: { view: BoardView; onChange(view: BoardView): void }) {
  return (
    <div className="theme-segment theme-segment-icons" data-testid="board-view" data-mode={view} role="radiogroup" aria-label="Exibição">
      <button type="button" role="radio" aria-checked={view === 'board'} aria-label="Board" title="Board" className={view === 'board' ? 'on' : ''} onClick={() => onChange('board')}>
        <BoardIcon />
      </button>
      <button type="button" role="radio" aria-checked={view === 'list'} aria-label="Lista" title="Lista" className={view === 'list' ? 'on' : ''} onClick={() => onChange('list')}>
        <ListIcon />
      </button>
    </div>
  );
}

function BoardIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path d="M2.2 3h3.1v10H2.2zM6.45 3h3.1v6.4h-3.1zM10.7 3h3.1v8.2h-3.1z" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
    </svg>
  );
}

function ListIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path d="M3 4.25h10M3 8h10M3 11.75h10" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  );
}


