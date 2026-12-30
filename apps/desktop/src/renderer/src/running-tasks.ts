import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { TERMINAL_RUN_STATUSES, type RunStatus, type Task } from '@bonsai-agent-studio/contracts';
import { call, subscribe } from './api';
import { useAsync } from './hooks';

let statusResets = new Map<string, string>();
const resetListeners = new Set<() => void>();

function publishResets(): void {
  for (const listener of resetListeners) listener();
}

/** Some o indicador na hora em que a tarefa muda de coluna, antes da resposta do salvamento. */
export function noteStatusReset(taskId: string, at: string): void {
  statusResets = new Map(statusResets).set(taskId, at);
  publishResets();
}

export function clearStatusReset(taskId: string): void {
  if (!statusResets.has(taskId)) return;
  statusResets = new Map(statusResets);
  statusResets.delete(taskId);
  publishResets();
}

function subscribeResets(listener: () => void): () => void {
  resetListeners.add(listener);
  return () => resetListeners.delete(listener);
}

let columnMoves = new Map<string, string>();
const moveListeners = new Set<() => void>();

function noteColumnMove(taskId: string, columnId: string): void {
  if (columnMoves.get(taskId) === columnId) return;
  columnMoves = new Map(columnMoves).set(taskId, columnId);
  for (const listener of moveListeners) listener();
}

/** O arraste manual prevalece. Sem isso o cartão volta para a coluna da automação. */
export function clearColumnMove(taskId: string): void {
  if (!columnMoves.has(taskId)) return;
  columnMoves = new Map(columnMoves);
  columnMoves.delete(taskId);
  for (const listener of moveListeners) listener();
}

/** A lista já confirma a coluna da automação, então o lembrete deixa de forçar o cartão. */
export function releaseConfirmedColumnMoves(tasks: readonly { id: string; columnId: string | null }[] | undefined): void {
  if (!tasks) return;
  let next: Map<string, string> | null = null;
  for (const task of tasks) {
    if (!task.columnId || columnMoves.get(task.id) !== task.columnId) continue;
    next ??= new Map(columnMoves);
    next.delete(task.id);
  }
  if (!next) return;
  columnMoves = next;
  for (const listener of moveListeners) listener();
}

function subscribeMoves(listener: () => void): () => void {
  moveListeners.add(listener);
  return () => moveListeners.delete(listener);
}

/** Coluna gravada pela automação, antes da lista de tarefas terminar de recarregar. */
export function useColumnMoves(): ReadonlyMap<string, string> {
  return useSyncExternalStore(subscribeMoves, () => columnMoves, () => columnMoves);
}

export function applyColumnMoves(tasks: readonly Task[] | undefined, moves: ReadonlyMap<string, string>): Task[] {
  if (!tasks) return [];
  return tasks.map((task) => {
    const columnId = moves.get(task.id);
    return columnId && columnId !== task.columnId ? { ...task, columnId } : task;
  });
}

function laterReset(saved: string | null | undefined, hinted: string | undefined): string | null {
  if (saved && hinted) return saved > hinted ? saved : hinted;
  return saved ?? hinted ?? null;
}

/** O que o cartão e a árvore mostram sobre a última execução da tarefa. */
export type TaskActivity = 'running' | 'approval' | 'error' | 'success';

const ACTIVITY_RANK: Record<TaskActivity, number> = { error: 4, approval: 3, running: 2, success: 1 };

export function taskActivity(status: RunStatus): TaskActivity | null {
  if (status === 'WAITING_APPROVAL') return 'approval';
  if (status === 'FAILED' || status === 'TIMED_OUT') return 'error';
  if (status === 'SUCCEEDED') return 'success';
  if (!TERMINAL_RUN_STATUSES.includes(status)) return 'running';
  return null;
}

/** A atividade mais urgente entre várias tarefas do mesmo projeto. */
export function dominantActivity(activities: Iterable<TaskActivity>): TaskActivity | null {
  let best: TaskActivity | null = null;
  for (const activity of activities) {
    if (!best || ACTIVITY_RANK[activity] > ACTIVITY_RANK[best]) best = activity;
  }
  return best;
}

const TREE_ACTIVITY_ORDER: readonly TaskActivity[] = ['error', 'approval', 'running'];

/** Indicadores da árvore: um de cada status em execução, sem o check de concluído. */
export function distinctActivities(activities: Iterable<TaskActivity>): TaskActivity[] {
  const present = new Set(activities);
  return TREE_ACTIVITY_ORDER.filter((activity) => present.has(activity));
}

/**
 * Some o resultado de execuções anteriores à mudança de coluna.
 * Uma execução ainda ativa continua visível: é a que a coluna de destino acabou de iniciar.
 * O instante do reset é gravado antes dessa execução, então empate de milissegundo também conta.
 */
export function activityAfterReset(status: RunStatus, runCreatedAt: string, resetAt: string | null): TaskActivity | null {
  const activity = taskActivity(status);
  if (!activity) return null;
  if (!TERMINAL_RUN_STATUSES.includes(status)) return activity;
  if (resetAt && runCreatedAt < resetAt) return null;
  return activity;
}

/** Última execução de cada tarefa e o indicador correspondente no projeto. */
export function useTaskActivity(): {
  tasks: ReadonlyMap<string, TaskActivity>;
  projects: ReadonlyMap<string, readonly TaskActivity[]>;
} {
  const resets = useSyncExternalStore(subscribeResets, () => statusResets, () => statusResets);
  const runs = useAsync(() => call('runs.list', { limit: 200 }), []);
  const taskList = useAsync(() => call('tasks.list', {}), []);
  useEffect(
    () =>
      subscribe('run.updated', (event) => {
        if (event.taskId && event.columnId) noteColumnMove(event.taskId, event.columnId);
        runs.reload();
        taskList.reload();
      }),
    [runs.reload, taskList.reload],
  );
  return useMemo(() => {
    const tasks = new Map<string, TaskActivity>();
    const byProject = new Map<string, TaskActivity[]>();
    const resetAt = new Map<string, string | null>();
    for (const task of taskList.data ?? []) resetAt.set(task.id, laterReset(task.statusResetAt, resets.get(task.id)));
    for (const [taskId, at] of resets) if (!resetAt.has(taskId)) resetAt.set(taskId, at);
    const seen = new Set<string>();
    for (const run of runs.data ?? []) {
      if (!run.taskId || seen.has(run.taskId)) continue;
      seen.add(run.taskId);
      const activity = activityAfterReset(run.displayStatus ?? run.status, run.createdAt, resetAt.get(run.taskId) ?? null);
      if (!activity) continue;
      tasks.set(run.taskId, activity);
      const list = byProject.get(run.projectId) ?? [];
      list.push(activity);
      byProject.set(run.projectId, list);
    }
    const projects = new Map<string, TaskActivity[]>();
    for (const [projectId, activities] of byProject) {
      const distinct = distinctActivities(activities);
      if (distinct.length > 0) projects.set(projectId, distinct);
    }
    return { tasks, projects };
  }, [runs.data, taskList.data, resets]);
}
