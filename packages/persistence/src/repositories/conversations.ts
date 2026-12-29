import { randomUUID } from 'node:crypto';
import { nowIso, strOrNull, type Sql } from '../sql';

export interface StoredChatMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  adapterId: string;
  model: string;
  attachmentNames: string[];
  createdAt: string;
  status: 'done' | 'cancelled';
}

export interface StoredChatSession {
  adapterId: string;
  cliSessionId: string | null;
}

/** Histórico da conversa de uma tarefa. A exclusão da tarefa remove a conversa. */
export class ConversationsRepository {
  constructor(private readonly sql: Sql) {}

  ensure(taskId: string): void {
    const now = nowIso();
    this.sql.run(
      `INSERT INTO task_conversations (task_id, adapter_id, cli_session_id, created_at, updated_at)
       VALUES (?, '', NULL, ?, ?)
       ON CONFLICT(task_id) DO NOTHING`,
      taskId,
      now,
      now,
    );
  }

  session(taskId: string): StoredChatSession | null {
    const row = this.sql.get<{ adapter_id: string; cli_session_id: string | null }>('SELECT adapter_id, cli_session_id FROM task_conversations WHERE task_id = ?', taskId);
    if (!row) return null;
    return { adapterId: String(row.adapter_id), cliSessionId: strOrNull(row.cli_session_id) };
  }

  setSession(taskId: string, adapterId: string, cliSessionId: string): void {
    this.ensure(taskId);
    this.sql.run('UPDATE task_conversations SET adapter_id = ?, cli_session_id = ?, updated_at = ? WHERE task_id = ?', adapterId, cliSessionId, nowIso(), taskId);
  }

  addMessage(
    taskId: string,
    message: { role: 'user' | 'assistant'; text: string; adapterId: string; model: string; attachmentNames?: string[]; status?: 'done' | 'cancelled' },
  ): StoredChatMessage {
    this.ensure(taskId);
    const saved: StoredChatMessage = {
      id: randomUUID(),
      role: message.role,
      text: message.text,
      adapterId: message.adapterId,
      model: message.model,
      attachmentNames: message.attachmentNames ?? [],
      createdAt: nowIso(),
      status: message.status ?? 'done',
    };
    this.sql.tx(() => {
      this.sql.run(
        `INSERT INTO task_messages (id, task_id, role, body, adapter_id, model, attachment_name, attachment_names, created_at, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        saved.id,
        taskId,
        saved.role,
        saved.text,
        saved.adapterId,
        saved.model,
        null,
        encodeAttachmentNames(saved.attachmentNames),
        saved.createdAt,
        saved.status,
      );
      this.sql.run('UPDATE task_conversations SET updated_at = ? WHERE task_id = ?', saved.createdAt, taskId);
    });
    return saved;
  }

  /** Passa para a tarefa o histórico e a sessão de uma conversa que não tinha tarefa. */
  adopt(taskId: string, messages: readonly StoredChatMessage[], session: StoredChatSession | null): void {
    this.sql.tx(() => {
      this.ensure(taskId);
      for (const saved of messages) {
        this.sql.run(
          `INSERT INTO task_messages (id, task_id, role, body, adapter_id, model, attachment_name, attachment_names, created_at, status)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          saved.id,
          taskId,
          saved.role,
          saved.text,
          saved.adapterId,
          saved.model,
          null,
          encodeAttachmentNames(saved.attachmentNames),
          saved.createdAt,
          saved.status,
        );
      }
      if (session?.cliSessionId) this.setSession(taskId, session.adapterId, session.cliSessionId);
    });
  }

  list(taskId: string): StoredChatMessage[] {
    return this.sql
      .all<MessageRow>(
        `SELECT id, role, body, adapter_id, model, attachment_name, attachment_names, created_at, status
         FROM task_messages WHERE task_id = ? ORDER BY created_at, rowid`,
        taskId,
      )
      .map(messageFromRow);
  }

  /** Conversa mais recente do projeto que não pertence a workflow nem a agente. */
  latest(projectId: string): { taskId: string; title: string } | null {
    const row = this.sql.get<{ task_id: string; title: string }>(
      `SELECT c.task_id, t.title
       FROM task_conversations c
       JOIN tasks t ON t.id = c.task_id
       WHERE t.project_id = ?
         AND (t.execution_kind IS NULL OR t.execution_kind NOT IN ('workflow', 'agent'))
       ORDER BY c.updated_at DESC
       LIMIT 1`,
      projectId,
    );
    if (!row) return null;
    return { taskId: String(row.task_id), title: String(row.title) };
  }
}

export interface MessageRow {
  id: string;
  role: string;
  body: string;
  adapter_id: string;
  model: string;
  attachment_name: string | null;
  attachment_names: string | null;
  created_at: string;
  status: string;
}

export function messageFromRow(row: MessageRow): StoredChatMessage {
  return {
    id: String(row.id),
    role: row.role === 'assistant' ? 'assistant' : 'user',
    text: String(row.body),
    adapterId: String(row.adapter_id),
    model: String(row.model),
    attachmentNames: decodeAttachmentNames(strOrNull(row.attachment_names), strOrNull(row.attachment_name)),
    createdAt: String(row.created_at),
    status: row.status === 'cancelled' ? 'cancelled' : 'done',
  };
}

export function encodeAttachmentNames(names: readonly string[]): string | null {
  return names.length === 0 ? null : JSON.stringify(names);
}

/** Mensagens antigas guardam um único nome em `attachment_name`. */
function decodeAttachmentNames(encoded: string | null, legacyName: string | null): string[] {
  if (encoded) {
    try {
      const parsed = JSON.parse(encoded) as unknown;
      if (Array.isArray(parsed) && parsed.every((item) => typeof item === 'string')) return parsed;
    } catch {
      // Valor inválido: usa o nome antigo, se houver.
    }
  }
  return legacyName ? [legacyName] : [];
}
