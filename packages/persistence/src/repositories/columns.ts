import { randomUUID } from 'node:crypto';
import {
  COLUMN_COLORS,
  ColumnAutomationSchema,
  ColumnIconSchema,
  NEXT_COLUMN_TARGET,
  DEFAULT_BOARD_COLUMNS,
  DEFAULT_COLUMN_APPEARANCE,
  HexColorSchema,
  isArchivedColumn,
  isBacklogColumn,
  type BoardColumn,
  type ColumnAutomation,
  type ColumnIcon,
  type TaskStatus,
  type UpdateBoardColumnInput,
} from '@bonsai-agent-studio/contracts';
import { z } from 'zod';
import { ConflictError, NotFoundError, nowIso, strOrNull, type Row, type Sql } from '../sql';

function parseColumnStates(value: unknown): Record<string, string> {
  if (typeof value !== 'string' || !value.trim()) return {};
  try {
    const parsed = JSON.parse(value) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const states: Record<string, string> = {};
    for (const [key, state] of Object.entries(parsed)) {
      if (typeof state === 'string' && state.trim()) states[key] = state;
    }
    return states;
  } catch {
    return {};
  }
}

const STATUS_COLUMN: Record<TaskStatus, (typeof DEFAULT_BOARD_COLUMNS)[number]> = {
  todo: 'Backlog',
  blocked: 'Backlog',
  in_progress: 'Executando',
  in_review: 'Testes',
  done: 'Concluída',
  cancelled: 'Concluída',
};

const COLUMN_STATUS: Record<string, TaskStatus> = {
  backlog: 'todo',
  planejamento: 'todo',
  executando: 'in_progress',
  testes: 'in_review',
  concluída: 'done',
  concluida: 'done',
};

const columnKey = (name: string): string => name.trim().toLocaleLowerCase('pt-BR');

/** Estado interno correspondente a uma coluna padrão. Colunas criadas pelo usuário não têm. */
export function statusForColumnName(name: string): TaskStatus | null {
  return COLUMN_STATUS[columnKey(name)] ?? null;
}

export function columnNameForStatus(status: TaskStatus): string {
  return STATUS_COLUMN[status];
}

function readIcon(value: unknown): ColumnIcon {
  const parsed = ColumnIconSchema.safeParse(value);
  return parsed.success ? parsed.data : 'circle';
}

function readColor(value: unknown): string {
  const color = String(value ?? '').toLowerCase();
  return HexColorSchema.safeParse(color).success ? color : '#8b98a8';
}

function readAutomations(value: unknown): ColumnAutomation[] {
  if (typeof value !== 'string' || !value.trim()) return [];
  try {
    const parsed = z.array(ColumnAutomationSchema).max(8).safeParse(JSON.parse(value));
    return parsed.success ? parsed.data : [];
  } catch {
    return [];
  }
}

function checkedAutomations(automations: readonly ColumnAutomation[], columnId: string, columns: readonly BoardColumn[]): ColumnAutomation[] {
  const parsed = z.array(ColumnAutomationSchema).max(8).safeParse(automations);
  if (!parsed.success) throw new ConflictError('Automação da coluna inválida.');
  const ids = new Set<string>();
  for (const automation of parsed.data) {
    if (ids.has(automation.id)) throw new ConflictError('Esta coluna já tem essa automação.');
    ids.add(automation.id);
    if (automation.action === 'send_agent_message' && !automation.message.trim()) throw new ConflictError('Escreva a mensagem para o agente.');
    if (automation.action === 'desktop_notification' && (!automation.title.trim() || !automation.body.trim())) {
      throw new ConflictError('A notificação precisa de título e conteúdo.');
    }
    if (automation.action !== 'move_to_column') continue;
    if (automation.targetColumnId === NEXT_COLUMN_TARGET) continue;
    if (automation.targetColumnId === columnId) throw new ConflictError('A automação não pode mover a tarefa para a mesma coluna.');
    if (!columns.some((column) => column.id === automation.targetColumnId)) throw new ConflictError('A coluna de destino não existe neste projeto.');
  }
  return parsed.data;
}

function toColumn(r: Row): BoardColumn {
  return {
    id: String(r.id),
    projectId: String(r.project_id),
    name: String(r.name),
    description: String(r.description ?? ''),
    icon: readIcon(r.icon),
    color: readColor(r.color),
    position: Number(r.position),
    backlog: Number(r.backlog) === 1,
    archived: Number(r.archived) === 1,
    statusKey: strOrNull(r.status_key),
    handoffContext: Number(r.handoff_context) === 1,
    clearStatus: Number(r.clear_status) === 1,
    automations: readAutomations(r.automations_json),
  };
}

/** Estado da tarefa ligado à coluna. O `statusKey` preserva o papel depois de um rename. */
export function statusForColumn(column: Pick<BoardColumn, 'name' | 'statusKey'>): TaskStatus | null {
  return statusForColumnName(column.statusKey ?? column.name);
}

export function columnForStatus(columns: readonly BoardColumn[], status: TaskStatus): BoardColumn | undefined {
  const name = columnNameForStatus(status);
  return columns.find((column) => (column.statusKey ?? column.name) === name);
}

function appearanceFor(name: string, position: number): { icon: ColumnIcon; color: string } {
  if (Object.prototype.hasOwnProperty.call(DEFAULT_COLUMN_APPEARANCE, name)) {
    return DEFAULT_COLUMN_APPEARANCE[name as keyof typeof DEFAULT_COLUMN_APPEARANCE];
  }
  return { icon: 'circle', color: COLUMN_COLORS[position % COLUMN_COLORS.length] ?? '#8b98a8' };
}

function readColumns(sql: Sql, projectId: string): BoardColumn[] {
  return sql.all('SELECT * FROM board_columns WHERE project_id = ? ORDER BY position, name COLLATE NOCASE', projectId).map(toColumn);
}

/** A coluna arquivada fica por último. As outras posições só mudam quando ela não está no fim. */
function placeArchivedLast(sql: Sql, projectId: string, columns: BoardColumn[]): BoardColumn[] {
  const ordered = [...columns].sort((a, b) => a.position - b.position || a.name.localeCompare(b.name, 'pt-BR'));
  const archivedIds = new Set(ordered.filter((column) => column.archived).map((column) => column.id));
  if (archivedIds.size === 0) return columns;
  const tail = ordered.slice(ordered.length - archivedIds.size);
  if (tail.every((column) => archivedIds.has(column.id))) return columns;
  const next = [...ordered.filter((column) => !archivedIds.has(column.id)), ...ordered.filter((column) => archivedIds.has(column.id))];
  next.forEach((column, position) => {
    sql.run('UPDATE board_columns SET position = ? WHERE id = ? AND project_id = ?', position, column.id, projectId);
  });
  return readColumns(sql, projectId);
}

function ensureArchivedColumn(sql: Sql, projectId: string, columns: BoardColumn[]): BoardColumn[] {
  if (columns.length === 0 || columns.some((column) => column.archived)) return placeArchivedLast(sql, projectId, columns);
  const named = columns.find((column) => !column.backlog && isArchivedColumn(column.name));
  if (named) {
    sql.run('UPDATE board_columns SET archived = 1 WHERE id = ?', named.id);
  } else {
    const position = columns.reduce((max, column) => Math.max(max, column.position), -1) + 1;
    const look = appearanceFor('Arquivadas', position);
    sql.run(
      `INSERT INTO board_columns (id, project_id, name, description, icon, color, position, backlog, archived, status_key, created_at)
       VALUES (?, ?, 'Arquivadas', '', ?, ?, ?, 0, 1, NULL, ?)`,
      randomUUID(),
      projectId,
      look.icon,
      look.color,
      position,
      nowIso(),
    );
  }
  return placeArchivedLast(sql, projectId, readColumns(sql, projectId));
}

/** Garante as colunas padrão do projeto e coloca nas colunas as tarefas que ainda não têm coluna. */
export function ensureBoardColumns(sql: Sql, projectId: string): BoardColumn[] {
  return sql.tx(() => {
    let columns = readColumns(sql, projectId);
    if (columns.length === 0) {
      if (!sql.get('SELECT id FROM projects WHERE id = ?', projectId)) throw new NotFoundError('Projeto', projectId);
      const now = nowIso();
      DEFAULT_BOARD_COLUMNS.forEach((name, position) => {
        const look = appearanceFor(name, position);
        const archived = isArchivedColumn(name);
        sql.run(
          `INSERT INTO board_columns (id, project_id, name, description, icon, color, position, backlog, archived, status_key, created_at)
           VALUES (?, ?, ?, '', ?, ?, ?, ?, ?, ?, ?)`,
          randomUUID(),
          projectId,
          name,
          look.icon,
          look.color,
          position,
          isBacklogColumn(name) ? 1 : 0,
          archived ? 1 : 0,
          archived ? null : name,
          now,
        );
      });
      columns = readColumns(sql, projectId);
    }
    columns = ensureArchivedColumn(sql, projectId, columns);
    for (const column of columns) {
      const status = statusForColumn(column);
      if (!status) continue;
      const role = column.statusKey ?? column.name;
      const statuses = (Object.keys(STATUS_COLUMN) as TaskStatus[]).filter((item) => STATUS_COLUMN[item] === role);
      if (statuses.length === 0) continue;
      const marks = statuses.map(() => '?').join(', ');
      sql.run(`UPDATE tasks SET column_id = ? WHERE project_id = ? AND column_id IS NULL AND status IN (${marks})`, column.id, projectId, ...statuses);
    }
    const first = columns[0];
    if (first) sql.run('UPDATE tasks SET column_id = ? WHERE project_id = ? AND column_id IS NULL', first.id, projectId);
    return columns;
  });
}

export class ColumnsRepository {
  constructor(private readonly sql: Sql) {}

  list(projectId: string): BoardColumn[] {
    return ensureBoardColumns(this.sql, projectId);
  }

  create(projectId: string, name: string): BoardColumn {
    const trimmed = name.trim();
    if (!trimmed) throw new ConflictError('Informe o nome da coluna.');
    if (isBacklogColumn(trimmed)) throw new ConflictError('O nome “Backlog” pertence à coluna inicial do quadro.');
    if (isArchivedColumn(trimmed)) throw new ConflictError('O nome “Arquivadas” pertence à coluna de tarefas arquivadas.');
    return this.sql.tx(() => {
      const columns = ensureBoardColumns(this.sql, projectId);
      if (columns.some((column) => columnKey(column.name) === columnKey(trimmed))) {
        throw new ConflictError(`Já existe uma coluna “${trimmed}” neste projeto.`);
      }
      const id = randomUUID();
      const archived = columns.find((column) => column.archived);
      const position = archived ? archived.position : columns.reduce((max, column) => Math.max(max, column.position), -1) + 1;
      if (archived) this.sql.run('UPDATE board_columns SET position = position + 1 WHERE project_id = ? AND archived = 1', projectId);
      const look = appearanceFor(trimmed, position);
      this.sql.run(
        `INSERT INTO board_columns (id, project_id, name, description, icon, color, position, backlog, archived, status_key, created_at)
         VALUES (?, ?, ?, '', ?, ?, ?, 0, 0, NULL, ?)`,
        id,
        projectId,
        trimmed,
        look.icon,
        look.color,
        position,
        nowIso(),
      );
      const created = readColumns(this.sql, projectId).find((column) => column.id === id);
      if (!created) throw new NotFoundError('Coluna', id);
      return created;
    });
  }

  update(input: UpdateBoardColumnInput): BoardColumn {
    const current = this.sql.get('SELECT * FROM board_columns WHERE id = ?', input.id);
    if (!current) throw new NotFoundError('Coluna', input.id);
    const column = toColumn(current);
    const trimmed = input.name.trim();
    const description = input.description.trim();
    const color = input.color.toLowerCase();
    if (!ColumnIconSchema.safeParse(input.icon).success) throw new ConflictError('Ícone de coluna desconhecido.');
    if (!HexColorSchema.safeParse(color).success) throw new ConflictError('Cor da coluna inválida.');
    if (description.length > 500) throw new ConflictError('A descrição da coluna é longa demais.');
    if (!column.backlog && isBacklogColumn(trimmed)) throw new ConflictError('O nome “Backlog” pertence à coluna inicial do quadro.');
    if (!column.archived && isArchivedColumn(trimmed)) throw new ConflictError('O nome “Arquivadas” pertence à coluna de tarefas arquivadas.');
    const automations = checkedAutomations(input.automations, column.id, readColumns(this.sql, column.projectId));
    return this.sql.tx(() => {
      const columns = readColumns(this.sql, column.projectId);
      if (columns.some((item) => item.id !== column.id && columnKey(item.name) === columnKey(trimmed))) {
        throw new ConflictError(`Já existe uma coluna “${trimmed}” neste projeto.`);
      }
      this.sql.run(
        `UPDATE board_columns
         SET name = ?, description = ?, icon = ?, color = ?, handoff_context = ?, clear_status = ?, automations_json = ?
         WHERE id = ?`,
        trimmed,
        description,
        input.icon,
        color,
        input.handoffContext ? 1 : 0,
        input.clearStatus ? 1 : 0,
        JSON.stringify(automations),
        column.id,
      );
      const saved = readColumns(this.sql, column.projectId).find((item) => item.id === column.id);
      if (!saved) throw new NotFoundError('Coluna', column.id);
      return saved;
    });
  }

  reorder(projectId: string, ids: readonly string[]): BoardColumn[] {
    return this.sql.tx(() => {
      const columns = ensureBoardColumns(this.sql, projectId);
      const known = new Set(columns.map((column) => column.id));
      const backlog = columns.find((column) => column.backlog);
      const archived = columns.find((column) => column.archived);
      if (ids.length !== columns.length || new Set(ids).size !== ids.length || ids.some((id) => !known.has(id))) {
        throw new ConflictError('A ordem das colunas está incompleta.');
      }
      if (backlog && ids[0] !== backlog.id) throw new ConflictError('A coluna Backlog permanece na primeira posição.');
      if (archived && ids[ids.length - 1] !== archived.id) throw new ConflictError('A coluna Arquivadas permanece na última posição.');
      ids.forEach((id, position) => {
        this.sql.run('UPDATE board_columns SET position = ? WHERE id = ? AND project_id = ?', position, id, projectId);
      });
      return readColumns(this.sql, projectId);
    });
  }

  delete(id: string): boolean {
    const current = this.sql.get('SELECT * FROM board_columns WHERE id = ?', id);
    if (!current) return false;
    const column = toColumn(current);
    if (column.backlog) throw new ConflictError('A coluna Backlog não pode ser excluída.');
    if (column.archived) throw new ConflictError('A coluna Arquivadas não pode ser excluída.');
    return this.sql.tx(() => {
      const columns = readColumns(this.sql, column.projectId);
      if (columns.length <= 1) throw new ConflictError('O board precisa de pelo menos uma coluna.');
      for (const item of columns) {
        if (item.id === id) continue;
        const next = item.automations.filter((automation) => automation.action !== 'move_to_column' || automation.targetColumnId !== id);
        if (next.length === item.automations.length) continue;
        this.sql.run('UPDATE board_columns SET automations_json = ? WHERE id = ?', JSON.stringify(next), item.id);
      }
      const index = columns.findIndex((item) => item.id === id);
      const fallback = columns[index - 1] ?? columns[index + 1];
      if (!fallback) throw new ConflictError('O board precisa de pelo menos uma coluna.');
      const mapped = statusForColumn(fallback);
      const now = nowIso();
      if (mapped) {
        this.sql.run('UPDATE tasks SET column_id = ?, status = ?, updated_at = ? WHERE column_id = ?', fallback.id, mapped, now, id);
      } else {
        this.sql.run('UPDATE tasks SET column_id = ?, updated_at = ? WHERE column_id = ?', fallback.id, now, id);
      }
      const bindings = this.sql.all<{ connection_id: string; column_states_json: string }>('SELECT connection_id, column_states_json FROM project_integration_bindings WHERE project_id = ?', column.projectId);
      for (const binding of bindings) {
        const states = parseColumnStates(binding.column_states_json);
        if (!Object.prototype.hasOwnProperty.call(states, id)) continue;
        delete states[id];
        this.sql.run('UPDATE project_integration_bindings SET column_states_json = ? WHERE project_id = ? AND connection_id = ?', JSON.stringify(states), column.projectId, binding.connection_id);
      }
      return this.sql.run('DELETE FROM board_columns WHERE id = ?', id).changes > 0;
    });
  }
}
