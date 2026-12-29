import { randomUUID } from 'node:crypto';
import { nowIso, strOrNull, type Sql } from '../sql';
import { encodeAttachmentNames, messageFromRow, type MessageRow, type StoredChatMessage, type StoredChatSession } from './conversations';

export interface ChatThread {
  id: string;
  projectId: string;
  title: string;
  adapterId: string;
  model: string;
  accountId: string | null;
  /** Aba aberta no chat. Fechada, a conversa continua no histórico. */
  open: boolean;
  updatedAt: string;
}

function toThread(r: Record<string, unknown>): ChatThread {
  return {
    open: Number(r.is_open) !== 0,
    updatedAt: String(r.updated_at),
    id: String(r.id),
    projectId: String(r.project_id),
    title: String(r.title),
    adapterId: String(r.adapter_id),
    model: String(r.model),
    accountId: strOrNull(r.account_id),
  };
}

/** Conversas do chat sem tarefa. Ficam no histórico até o usuário excluí-las. */
export class ChatThreadsRepository {
  constructor(private readonly sql: Sql) {}

  create(input: { projectId: string; title: string; adapterId: string; model: string; accountId: string | null }): ChatThread {
    const id = randomUUID();
    const now = nowIso();
    this.sql.run(
      `INSERT INTO chat_threads (id, project_id, title, adapter_id, model, account_id, cli_session_id, session_adapter_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, NULL, '', ?, ?)`,
      id,
      input.projectId,
      input.title,
      input.adapterId,
      input.model,
      input.accountId,
      now,
      now,
    );
    return { id, projectId: input.projectId, title: input.title, adapterId: input.adapterId, model: input.model, accountId: input.accountId, open: true, updatedAt: now };
  }

  find(id: string): ChatThread | null {
    const row = this.sql.get('SELECT * FROM chat_threads WHERE id = ?', id);
    return row ? toThread(row) : null;
  }

  list(projectId: string): ChatThread[] {
    return this.sql.all('SELECT * FROM chat_threads WHERE project_id = ? ORDER BY created_at, rowid', projectId).map(toThread);
  }

  /** Não mexe em `updated_at`: abrir ou fechar a aba não muda a ordem do histórico. */
  setOpen(id: string, open: boolean): boolean {
    return this.sql.run('UPDATE chat_threads SET is_open = ? WHERE id = ?', open ? 1 : 0, id).changes > 0;
  }

  rename(id: string, title: string): boolean {
    return this.sql.run('UPDATE chat_threads SET title = ? WHERE id = ?', title, id).changes > 0;
  }

  setChoice(id: string, adapterId: string, model: string, accountId: string | null): void {
    this.sql.run('UPDATE chat_threads SET adapter_id = ?, model = ?, account_id = ?, updated_at = ? WHERE id = ?', adapterId, model, accountId, nowIso(), id);
  }

  session(id: string): StoredChatSession | null {
    const row = this.sql.get<{ session_adapter_id: string; cli_session_id: string | null }>(
      'SELECT session_adapter_id, cli_session_id FROM chat_threads WHERE id = ?',
      id,
    );
    if (!row) return null;
    return { adapterId: String(row.session_adapter_id), cliSessionId: strOrNull(row.cli_session_id) };
  }

  setSession(id: string, adapterId: string, cliSessionId: string): void {
    this.sql.run('UPDATE chat_threads SET session_adapter_id = ?, cli_session_id = ?, updated_at = ? WHERE id = ?', adapterId, cliSessionId, nowIso(), id);
  }

  addMessage(
    id: string,
    message: { role: 'user' | 'assistant'; text: string; adapterId: string; model: string; attachmentNames?: string[]; status?: 'done' | 'cancelled' },
  ): StoredChatMessage {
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
        `INSERT INTO chat_thread_messages (id, thread_id, role, body, adapter_id, model, attachment_names, created_at, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        saved.id,
        id,
        saved.role,
        saved.text,
        saved.adapterId,
        saved.model,
        encodeAttachmentNames(saved.attachmentNames),
        saved.createdAt,
        saved.status,
      );
      this.sql.run('UPDATE chat_threads SET updated_at = ? WHERE id = ?', saved.createdAt, id);
    });
    return saved;
  }

  messages(id: string): StoredChatMessage[] {
    return this.sql
      .all<MessageRow>(
        `SELECT id, role, body, adapter_id, model, NULL AS attachment_name, attachment_names, created_at, status
         FROM chat_thread_messages WHERE thread_id = ? ORDER BY created_at, rowid`,
        id,
      )
      .map(messageFromRow);
  }

  delete(id: string): boolean {
    return this.sql.run('DELETE FROM chat_threads WHERE id = ?', id).changes > 0;
  }
}
