import { randomUUID } from 'node:crypto';
import {
  SaveTaskInputSchema,
  TaskFilterSchema,
  type NormalizedExternalTask,
  type SaveTaskInput,
  type Task,
  type TaskFilter,
  type TaskProviderId,
  type TaskStatus,
} from '@agent-studio/contracts';
import { NotFoundError, json, nowIso, strOrNull, type Row, type Sql } from '../sql';
import type { SQLInputValue } from 'node:sqlite';

function toTask(r: Row): Task {
  return {
    id: String(r.id),
    source: r.source as Task['source'],
    externalTaskId: strOrNull(r.external_task_id),
    externalKey: strOrNull(r.external_key),
    title: String(r.title),
    description: String(r.description ?? ''),
    status: r.status as TaskStatus,
    externalState: strOrNull(r.external_state),
    priority: strOrNull(r.priority),
    assignee: strOrNull(r.assignee),
    labels: json<string[]>(r.labels_json, []),
    acceptanceCriteria: String(r.acceptance_criteria ?? ''),
    url: strOrNull(r.url),
    projectId: strOrNull(r.project_id),
    workflowId: strOrNull(r.workflow_id),
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
  };
}

/** Mapeia estados externos livres para o estado interno normalizado. */
export function normalizeExternalState(state: string | null): TaskStatus {
  const s = (state ?? '').toLowerCase();
  if (/(done|closed|resolved|complete|concluí|feito|finalizado)/.test(s)) return 'done';
  if (/(cancel|removed|won't|wont|duplicate|descartad)/.test(s)) return 'cancelled';
  if (/(review|revisão|qa|test)/.test(s)) return 'in_review';
  if (/(progress|active|doing|started|andamento|ativo)/.test(s)) return 'in_progress';
  if (/(block|imped)/.test(s)) return 'blocked';
  return 'todo';
}

export class TasksRepository {
  constructor(private readonly sql: Sql) {}

  list(filter: TaskFilter = {}): Task[] {
    const f = TaskFilterSchema.parse(filter);
    const where: string[] = [];
    const params: SQLInputValue[] = [];
    if (f.source) {
      where.push('source = ?');
      params.push(f.source);
    }
    if (f.status) {
      where.push('status = ?');
      params.push(f.status);
    }
    if (f.projectId) {
      where.push('project_id = ?');
      params.push(f.projectId);
    }
    if (f.search) {
      where.push("(title LIKE ? ESCAPE '\\' OR description LIKE ? ESCAPE '\\' OR external_key LIKE ? ESCAPE '\\')");
      const like = `%${f.search.replace(/[%_]/g, (m) => `\\${m}`)}%`;
      params.push(like, like, like);
    }
    const sql = `SELECT * FROM tasks ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY updated_at DESC LIMIT 1000`;
    return this.sql.all(sql, ...params).map(toTask);
  }

  find(id: string): Task | null {
    const r = this.sql.get('SELECT * FROM tasks WHERE id = ?', id);
    return r ? toTask(r) : null;
  }

  get(id: string): Task {
    const t = this.find(id);
    if (!t) throw new NotFoundError('Tarefa', id);
    return t;
  }

  /** Salva tarefas locais. Tarefas importadas só podem ter projeto/workflow/estado local alterados. */
  save(input: SaveTaskInput): Task {
    const data = SaveTaskInputSchema.parse(input);
    const now = nowIso();
    const current = data.id ? this.find(data.id) : null;
    if (current && current.source !== 'local') {
      this.sql.run('UPDATE tasks SET status = ?, project_id = ?, workflow_id = ?, updated_at = ? WHERE id = ?', data.status, data.projectId, data.workflowId, now, current.id);
      return this.get(current.id);
    }
    if (current) {
      this.sql.run(
        `UPDATE tasks SET title = ?, description = ?, status = ?, priority = ?, labels_json = ?, acceptance_criteria = ?, project_id = ?, workflow_id = ?, updated_at = ? WHERE id = ?`,
        data.title,
        data.description,
        data.status,
        data.priority,
        JSON.stringify(data.labels),
        data.acceptanceCriteria,
        data.projectId,
        data.workflowId,
        now,
        current.id,
      );
      return this.get(current.id);
    }
    const id = data.id ?? randomUUID();
    this.sql.run(
      `INSERT INTO tasks (id, source, title, description, status, priority, labels_json, acceptance_criteria, project_id, workflow_id, created_at, updated_at)
       VALUES (?, 'local', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      data.title,
      data.description,
      data.status,
      data.priority,
      JSON.stringify(data.labels),
      data.acceptanceCriteria,
      data.projectId,
      data.workflowId,
      now,
      now,
    );
    return this.get(id);
  }

  link(id: string, projectId: string | null, workflowId: string | null): Task {
    const r = this.sql.run('UPDATE tasks SET project_id = ?, workflow_id = ?, updated_at = ? WHERE id = ?', projectId, workflowId, nowIso(), id);
    if (r.changes === 0) throw new NotFoundError('Tarefa', id);
    return this.get(id);
  }

  delete(id: string): boolean {
    return this.sql.run('DELETE FROM tasks WHERE id = ?', id).changes > 0;
  }

  /** Importa/atualiza uma tarefa externa normalizada. Preserva associações locais. */
  upsertExternal(connectionId: string, provider: TaskProviderId, t: NormalizedExternalTask, raw: unknown, externalProjectRowId: string | null): 'imported' | 'updated' {
    const now = nowIso();
    return this.sql.tx(() => {
      const existing = this.sql.get<{ id: string }>('SELECT id FROM external_tasks WHERE connection_id = ? AND external_id = ?', connectionId, t.externalId);
      const extId = existing?.id ?? randomUUID();
      if (existing) {
        this.sql.run('UPDATE external_tasks SET raw_json = ?, external_project_id = ?, external_updated_at = ?, synced_at = ? WHERE id = ?', JSON.stringify(raw ?? {}), externalProjectRowId, t.updatedAt, now, extId);
      } else {
        this.sql.run(
          'INSERT INTO external_tasks (id, connection_id, external_project_id, external_id, raw_json, external_updated_at, synced_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
          extId,
          connectionId,
          externalProjectRowId,
          t.externalId,
          JSON.stringify(raw ?? {}),
          t.updatedAt,
          now,
        );
      }
      const task = this.sql.get<{ id: string }>('SELECT id FROM tasks WHERE external_task_id = ?', extId);
      const status = normalizeExternalState(t.state);
      if (task) {
        this.sql.run(
          `UPDATE tasks SET external_key = ?, title = ?, description = ?, external_state = ?, status = ?, priority = ?, assignee = ?, labels_json = ?, acceptance_criteria = ?, url = ?, updated_at = ? WHERE id = ?`,
          t.key,
          t.title,
          t.description,
          t.state,
          status,
          t.priority,
          t.assignee,
          JSON.stringify(t.labels),
          t.acceptanceCriteria,
          t.url,
          now,
          task.id,
        );
      } else {
        this.sql.run(
          `INSERT INTO tasks (id, source, external_task_id, external_key, title, description, status, external_state, priority, assignee, labels_json, acceptance_criteria, url, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          randomUUID(),
          provider,
          extId,
          t.key,
          t.title,
          t.description,
          status,
          t.state,
          t.priority,
          t.assignee,
          JSON.stringify(t.labels),
          t.acceptanceCriteria,
          t.url,
          now,
          now,
        );
      }
      this.sql.run(
        `INSERT INTO task_sync_events (connection_id, external_task_id, direction, operation, status, detail_json, created_at) VALUES (?, ?, 'import', ?, 'ok', ?, ?)`,
        connectionId,
        extId,
        existing ? 'update' : 'create',
        JSON.stringify({ externalId: t.externalId, key: t.key }),
        now,
      );
      return existing ? 'updated' : 'imported';
    });
  }
}
