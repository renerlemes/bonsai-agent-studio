import type { AuditEntry } from '@bonsai-agent-studio/contracts';
import { json, nowIso, strOrNull, type Sql } from '../sql';

export interface AuditInput {
  action: string;
  projectId: string | null;
  target: string;
  outcome: 'ok' | 'error';
  details?: Record<string, unknown>;
}

/** Registro (somente inserção) de ações que alteram arquivos ou sistemas externos. */
export class AuditRepository {
  constructor(private readonly sql: Sql) {}

  record(entry: AuditInput): void {
    this.sql.run(
      'INSERT INTO audit_log (action, project_id, target, outcome, details_json, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      entry.action,
      entry.projectId,
      entry.target,
      entry.outcome,
      JSON.stringify(entry.details ?? {}),
      nowIso(),
    );
  }

  list(projectId: string | null = null, limit = 100): AuditEntry[] {
    const rows = projectId
      ? this.sql.all('SELECT * FROM audit_log WHERE project_id = ? ORDER BY id DESC LIMIT ?', projectId, limit)
      : this.sql.all('SELECT * FROM audit_log ORDER BY id DESC LIMIT ?', limit);
    return rows.map((r) => ({
      id: Number(r.id),
      action: String(r.action),
      projectId: strOrNull(r.project_id),
      target: String(r.target),
      outcome: r.outcome === 'error' ? 'error' : 'ok',
      details: json<Record<string, unknown>>(r.details_json, {}),
      createdAt: String(r.created_at),
    }));
  }
}
