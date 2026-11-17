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
import { columnForStatus, ensureBoardColumns, statusForColumn } from './columns';
import type { SQLInputValue } from 'node:sqlite';

export type TaskColumnChange = {
  task: Task;
  fromColumnId: string | null;
  toColumnId: string | null;
};

function toTask(r: Row): Task {
  return {
    id: String(r.id),
    source: r.source as Task['source'],
    localNumber: r.local_number == null ? null : Number(r.local_number),
    externalTaskId: strOrNull(r.external_task_id),
    externalKey: strOrNull(r.external_key),
    title: String(r.title),
    description: String(r.description ?? ''),
    status: r.status as TaskStatus,
    columnId: strOrNull(r.column_id),
    externalState: strOrNull(r.external_state),
    assignee: strOrNull(r.assignee),
    labels: json<string[]>(r.labels_json, []),
    acceptanceCriteria: String(r.acceptance_criteria ?? ''),
    url: strOrNull(r.url),
    projectId: strOrNull(r.project_id),
    workflowId: strOrNull(r.workflow_id),
    executionKind: r.execution_kind === 'workflow' || r.execution_kind === 'agent' || r.execution_kind === 'chat' ? r.execution_kind : null,
    agentId: strOrNull(r.agent_id),
    adapterId: String(r.adapter_id ?? ''),
    model: String(r.model ?? ''),
    accountId: strOrNull(r.account_id),
    boardPosition: Number(r.board_position ?? 0),
    statusResetAt: strOrNull(r.status_reset_at),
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
  /** Aviso de entrada ou saída de coluna. Quem abre o banco mostra a notificação. */
  onColumnChange: ((change: TaskColumnChange) => void) | null = null;

  constructor(private readonly sql: Sql) {}

  private emitColumnChange(fromColumnId: string | null, saved: Task): void {
    if (fromColumnId === saved.columnId) return;
    this.onColumnChange?.({ task: saved, fromColumnId, toColumnId: saved.columnId });
  }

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
      ensureBoardColumns(this.sql, f.projectId);
      where.push('project_id = ?');
      params.push(f.projectId);
    }
    if (f.search) {
      const like = `%${f.search.replace(/[%_]/g, (m) => `\\${m}`)}%`;
      const idLike = `%${f.search.replace(/^#/, '').replace(/[%_]/g, (m) => `\\${m}`)}%`;
      where.push("(title LIKE ? ESCAPE '\\' OR description LIKE ? ESCAPE '\\' OR external_key LIKE ? ESCAPE '\\' OR CAST(local_number AS TEXT) LIKE ? ESCAPE '\\')");
      params.push(like, like, idLike, idLike);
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

  /**
   * Coluna explícita (diferente da atual) manda no estado das colunas padrão.
   * Mudança só de estado, como a feita pelo orquestrador, leva a tarefa à coluna padrão daquele estado.
   */
  private place(current: Task | null, status: TaskStatus, projectId: string | null, requestedColumnId: string | null | undefined): { status: TaskStatus; columnId: string | null } {
    if (!projectId) return { status, columnId: null };
    const columns = ensureBoardColumns(this.sql, projectId);
    const currentColumnId = current?.columnId ?? null;
    const columnChanged = requestedColumnId !== undefined && requestedColumnId !== currentColumnId;
    if (columnChanged) {
      if (!requestedColumnId) return { status, columnId: null };
      const column = columns.find((item) => item.id === requestedColumnId);
      if (!column) throw new NotFoundError('Coluna', requestedColumnId);
      return { status: statusForColumn(column) ?? status, columnId: column.id };
    }
    const statusChanged = !current || status !== current.status;
    if (statusChanged || !currentColumnId) {
      const match = columnForStatus(columns, status);
      if (match) return { status, columnId: match.id };
    }
    if (currentColumnId && columns.some((column) => column.id === currentColumnId)) return { status, columnId: currentColumnId };
    return { status, columnId: columns[0]?.id ?? null };
  }

  /** A coluna de destino pede para esconder o indicador da execução anterior. */
  private clearStatusOnEntry(projectId: string | null, columnId: string | null, taskId: string, changed: boolean): void {
    if (!changed || !projectId || !columnId) return;
    const row = this.sql.get<{ clear_status: number | null }>('SELECT clear_status FROM board_columns WHERE id = ? AND project_id = ?', columnId, projectId);
    if (Number(row?.clear_status) !== 1) return;
    this.resetStatusIcon(taskId, nowIso());
  }

  /** Esconde o indicador das execuções já existentes. Uma execução nova continua aparecendo. */
  resetStatusIcon(id: string, at: string): void {
    const changed = this.sql.run('UPDATE tasks SET status_reset_at = ? WHERE id = ?', at, id);
    if (changed.changes === 0) throw new NotFoundError('Tarefa', id);
  }

  /** Coloca a tarefa no índice pedido, ou no fim quando a coluna muda sem índice. */
  private settle(taskId: string, columnId: string | null, index: number | undefined, columnChanged: boolean): void {
    if (!columnId) return;
    if (index === undefined && !columnChanged) return;
    const siblings = this.sql
      .all<{ id: string }>('SELECT id FROM tasks WHERE column_id = ? AND id <> ? ORDER BY board_position ASC, updated_at DESC, id ASC', columnId, taskId)
      .map((row) => String(row.id));
    const at = index === undefined ? siblings.length : Math.max(0, Math.min(index, siblings.length));
    siblings.splice(at, 0, taskId);
    siblings.forEach((id, position) => {
      this.sql.run('UPDATE tasks SET board_position = ? WHERE id = ?', position, id);
    });
  }

  /** Grava a cópia local. A origem externa (provedor, chave e URL) permanece. */
  save(input: SaveTaskInput): Task {
    const data = SaveTaskInputSchema.parse(input);
    const now = nowIso();
    const current = data.id ? this.find(data.id) : null;
    const projectId = data.projectId === undefined ? (current?.projectId ?? null) : data.projectId;
    // O schema preenche status com "todo" quando o campo falta. Numa atualização, isso não é uma mudança de estado.
    const status = current && input.status === undefined ? current.status : data.status;
    const placement = this.place(current, status, projectId, data.columnId);
    const columnChanged = !current || placement.columnId !== current.columnId;
    const workflowId = input.workflowId === undefined && current ? current.workflowId : data.workflowId;
    const executionKind = input.executionKind === undefined && current ? current.executionKind : data.executionKind;
    const agentId = input.agentId === undefined && current ? current.agentId : data.agentId;
    const adapterId = input.adapterId === undefined && current ? current.adapterId : (data.adapterId ?? '');
    const model = input.model === undefined && current ? current.model : (data.model ?? '');
    const accountId = input.accountId === undefined && current ? current.accountId : (data.accountId ?? null);
    if (current) {
      this.sql.run(
        `UPDATE tasks SET title = ?, description = ?, status = ?, column_id = ?, labels_json = ?, acceptance_criteria = ?, project_id = ?, workflow_id = ?, execution_kind = ?, agent_id = ?, adapter_id = ?, model = ?, account_id = ?, updated_at = ? WHERE id = ?`,
        data.title,
        data.description,
        placement.status,
        placement.columnId,
        JSON.stringify(data.labels),
        data.acceptanceCriteria,
        projectId,
        workflowId,
        executionKind,
        agentId,
        adapterId,
        model,
        accountId,
        now,
        current.id,
      );
      this.settle(current.id, placement.columnId, data.boardIndex, columnChanged);
      this.clearStatusOnEntry(projectId, placement.columnId, current.id, columnChanged);
      const saved = this.get(current.id);
      this.emitColumnChange(current.columnId, saved);
      return saved;
    }
    const id = data.id ?? randomUUID();
    const created = this.sql.tx(() => {
      const row = this.sql.get<{ n: number }>('SELECT COALESCE(MAX(local_number), 0) + 1 AS n FROM tasks');
      const localNumber = Number(row?.n ?? 1);
      this.sql.run(
        `INSERT INTO tasks (id, source, local_number, title, description, status, column_id, labels_json, acceptance_criteria, project_id, workflow_id, execution_kind, agent_id, adapter_id, model, account_id, created_at, updated_at)
         VALUES (?, 'local', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id,
        localNumber,
        data.title,
        data.description,
        placement.status,
        placement.columnId,
        JSON.stringify(data.labels),
        data.acceptanceCriteria,
        projectId,
        workflowId,
        executionKind,
        agentId,
        adapterId,
        model,
        accountId,
        now,
        now,
      );
      this.settle(id, placement.columnId, data.boardIndex, true);
      return this.get(id);
    });
    this.emitColumnChange(null, created);
    return created;
  }

  /** Grava o assistente, o modelo e, quando informada, a conta escolhidos no chat. */
  setChatModel(id: string, adapterId: string, model: string, accountId?: string | null): Task {
    const current = this.get(id);
    if (current.executionKind === 'workflow' || current.executionKind === 'agent') {
      throw new Error('Só uma tarefa de chat guarda o modelo.');
    }
    if (accountId === undefined) {
      this.sql.run('UPDATE tasks SET adapter_id = ?, model = ?, updated_at = ? WHERE id = ?', adapterId, model, nowIso(), id);
    } else {
      this.sql.run('UPDATE tasks SET adapter_id = ?, model = ?, account_id = ?, updated_at = ? WHERE id = ?', adapterId, model, accountId, nowIso(), id);
    }
    return this.get(id);
  }

  /** Grava a conta isolada do chat, sem mexer no restante da tarefa. */
  setAccount(id: string, accountId: string | null): Task {
    const current = this.get(id);
    if (current.executionKind === 'workflow' || current.executionKind === 'agent') {
      throw new Error('Só uma tarefa de chat guarda a conta.');
    }
    this.sql.run('UPDATE tasks SET account_id = ?, updated_at = ? WHERE id = ?', accountId, nowIso(), id);
    return this.get(id);
  }

  link(id: string, projectId: string | null, workflowId: string | null): Task {
    const current = this.get(id);
    const placement = this.place(current, current.status, projectId, undefined);
    const r = this.sql.run('UPDATE tasks SET project_id = ?, workflow_id = ?, column_id = ?, updated_at = ? WHERE id = ?', projectId, workflowId, placement.columnId, nowIso(), id);
    if (r.changes === 0) throw new NotFoundError('Tarefa', id);
    const saved = this.get(id);
    this.emitColumnChange(current.columnId, saved);
    return saved;
  }

  delete(id: string): boolean {
    const current = this.find(id);
    const deleted = this.sql.run('DELETE FROM tasks WHERE id = ?', id).changes > 0;
    if (deleted && current?.columnId) this.onColumnChange?.({ task: current, fromColumnId: current.columnId, toColumnId: null });
    return deleted;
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
          `UPDATE tasks SET external_key = ?, title = ?, description = ?, external_state = ?, status = ?, assignee = ?, labels_json = ?, acceptance_criteria = ?, url = ?, updated_at = ? WHERE id = ?`,
          t.key,
          t.title,
          t.description,
          t.state,
          status,
          t.assignee,
          JSON.stringify(t.labels),
          t.acceptanceCriteria,
          t.url,
          now,
          task.id,
        );
      } else {
        this.sql.run(
          `INSERT INTO tasks (id, source, external_task_id, external_key, title, description, status, external_state, assignee, labels_json, acceptance_criteria, url, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          randomUUID(),
          provider,
          extId,
          t.key,
          t.title,
          t.description,
          status,
          t.state,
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

  findImported(connectionId: string, externalId: string): Task | null {
    const row = this.sql.get<{ id: string }>(
      `SELECT tasks.id FROM tasks JOIN external_tasks ON external_tasks.id = tasks.external_task_id WHERE external_tasks.connection_id = ? AND external_tasks.external_id = ?`,
      connectionId,
      externalId,
    );
    return row ? this.find(String(row.id)) : null;
  }

  /** Id do work item na plataforma, a partir da linha local de external_tasks. */
  externalWorkItemId(externalTaskRowId: string): string | null {
    return strOrNull(this.sql.get('SELECT external_id FROM external_tasks WHERE id = ?', externalTaskRowId)?.external_id);
  }

  externalConnectionId(externalTaskRowId: string): string | null {
    return strOrNull(this.sql.get('SELECT connection_id FROM external_tasks WHERE id = ?', externalTaskRowId)?.connection_id);
  }

  setExternalState(id: string, state: string): void {
    const changed = this.sql.run('UPDATE tasks SET external_state = ?, updated_at = ? WHERE id = ?', state, nowIso(), id);
    if (changed.changes === 0) throw new NotFoundError('Tarefa', id);
  }

  /** Primeira entrada no projeto. Não avisa a troca de coluna, para não devolver o estado ao Azure. */
  placeImported(taskId: string, projectId: string, columnId: string): void {
    const current = this.get(taskId);
    if (current.projectId === projectId && current.columnId) return;
    const base = current.projectId === projectId ? current : { ...current, columnId: null };
    const placement = this.place(base, current.status, projectId, columnId);
    this.sql.run(
      'UPDATE tasks SET project_id = ?, column_id = ?, status = ?, updated_at = ? WHERE id = ?',
      projectId,
      placement.columnId,
      placement.status,
      nowIso(),
      taskId,
    );
    this.settle(taskId, placement.columnId, undefined, true);
  }
}
