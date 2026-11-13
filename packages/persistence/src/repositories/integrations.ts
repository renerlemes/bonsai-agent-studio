import { randomUUID } from 'node:crypto';
import {
  SaveConnectionInputSchema,
  SaveProjectIntegrationBindingSchema,
  type ExternalProject,
  type IntegrationConnection,
  type ProjectIntegrationBinding,
  type SaveConnectionInput,
  type SaveProjectIntegrationBinding,
  type TaskProviderId,
} from '@agent-studio/contracts';
import { NotFoundError, json, nowIso, strOrNull, type Row, type Sql } from '../sql';

function toConnection(r: Row): IntegrationConnection {
  return {
    id: String(r.id),
    provider: r.provider as TaskProviderId,
    name: String(r.name),
    config: json<Record<string, string>>(r.config_json, {}),
    hasSecret: r.secret_ref !== null && r.secret_ref !== undefined,
    status: (r.status as IntegrationConnection['status']) ?? 'untested',
    lastTestedAt: strOrNull(r.last_tested_at),
    lastTestMessage: strOrNull(r.last_test_message),
    createdAt: String(r.created_at),
  };
}

export class IntegrationsRepository {
  constructor(private readonly sql: Sql) {}

  list(): IntegrationConnection[] {
    return this.sql.all('SELECT * FROM integration_connections ORDER BY name COLLATE NOCASE').map(toConnection);
  }

  listForProject(projectId: string): IntegrationConnection[] {
    return this.sql
      .all(
        `SELECT c.* FROM integration_connections c
         INNER JOIN project_integration_links l ON l.connection_id = c.id
         WHERE l.project_id = ?
         ORDER BY c.name COLLATE NOCASE`,
        projectId,
      )
      .map(toConnection);
  }

  link(projectId: string, connectionId: string): void {
    this.sql.run('INSERT INTO project_integration_links (project_id, connection_id) VALUES (?, ?) ON CONFLICT DO NOTHING', projectId, connectionId);
  }

  unlink(projectId: string, connectionId: string): boolean {
    const removed = this.sql.run('DELETE FROM project_integration_links WHERE project_id = ? AND connection_id = ?', projectId, connectionId).changes > 0;
    this.sql.run('DELETE FROM project_integration_bindings WHERE project_id = ? AND connection_id = ?', projectId, connectionId);
    return removed;
  }

  find(id: string): IntegrationConnection | null {
    const r = this.sql.get('SELECT * FROM integration_connections WHERE id = ?', id);
    return r ? toConnection(r) : null;
  }

  get(id: string): IntegrationConnection {
    const c = this.find(id);
    if (!c) throw new NotFoundError('Conexão', id);
    return c;
  }

  secretRef(id: string): string | null {
    return strOrNull(this.sql.get('SELECT secret_ref FROM integration_connections WHERE id = ?', id)?.secret_ref);
  }

  /** Salva metadados não secretos. O segredo é tratado por SecretStore (`secretRef`). */
  save(input: Omit<SaveConnectionInput, 'secret'>, secretRef: string | null | undefined): IntegrationConnection {
    const data = SaveConnectionInputSchema.omit({ secret: true }).parse(input);
    const now = nowIso();
    const current = data.id ? this.find(data.id) : null;
    if (current) {
      this.sql.run(
        `UPDATE integration_connections SET name = ?, config_json = ?, status = 'untested', updated_at = ?
         ${secretRef !== undefined ? ', secret_ref = ?' : ''} WHERE id = ?`,
        ...([data.name, JSON.stringify(data.config), now, ...(secretRef !== undefined ? [secretRef] : []), current.id] as (string | number | null)[]),
      );
      return this.get(current.id);
    }
    const id = data.id ?? randomUUID();
    this.sql.run(
      `INSERT INTO integration_connections (id, provider, name, config_json, secret_ref, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      id,
      data.provider,
      data.name,
      JSON.stringify(data.config),
      secretRef ?? null,
      now,
      now,
    );
    return this.get(id);
  }

  setTestResult(id: string, ok: boolean, message: string): IntegrationConnection {
    this.sql.run('UPDATE integration_connections SET status = ?, last_tested_at = ?, last_test_message = ? WHERE id = ?', ok ? 'connected' : 'error', nowIso(), message, id);
    return this.get(id);
  }

  delete(id: string): boolean {
    return this.sql.run('DELETE FROM integration_connections WHERE id = ?', id).changes > 0;
  }

  upsertExternalProject(connectionId: string, p: { externalId: string; key: string | null; name: string; url: string | null }, raw: unknown): string {
    const existing = this.sql.get<{ id: string }>('SELECT id FROM external_projects WHERE connection_id = ? AND external_id = ?', connectionId, p.externalId);
    const now = nowIso();
    if (existing) {
      this.sql.run('UPDATE external_projects SET key = ?, name = ?, url = ?, raw_json = ?, synced_at = ? WHERE id = ?', p.key, p.name, p.url, JSON.stringify(raw ?? {}), now, existing.id);
      return existing.id;
    }
    const id = randomUUID();
    this.sql.run(
      'INSERT INTO external_projects (id, connection_id, external_id, key, name, url, raw_json, synced_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      id,
      connectionId,
      p.externalId,
      p.key,
      p.name,
      p.url,
      JSON.stringify(raw ?? {}),
      now,
    );
    return id;
  }

  externalProjects(connectionId: string): ExternalProject[] {
    return this.sql.all('SELECT * FROM external_projects WHERE connection_id = ? ORDER BY name COLLATE NOCASE', connectionId).map((r) => ({
      id: String(r.id),
      connectionId: String(r.connection_id),
      externalId: String(r.external_id),
      key: strOrNull(r.key),
      name: String(r.name),
      url: strOrNull(r.url),
    }));
  }

  externalProjectRowId(connectionId: string, externalId: string | null): string | null {
    if (!externalId) return null;
    return strOrNull(this.sql.get('SELECT id FROM external_projects WHERE connection_id = ? AND external_id = ?', connectionId, externalId)?.id);
  }

  addSyncEvent(
    connectionId: string,
    operation: string,
    status: 'ok' | 'error',
    detail: Record<string, unknown>,
    direction: 'import' | 'export' = 'import',
    externalTaskId: string | null = null,
  ): void {
    this.sql.run(
      `INSERT INTO task_sync_events (connection_id, external_task_id, direction, operation, status, detail_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      connectionId,
      externalTaskId,
      direction,
      operation,
      status,
      JSON.stringify(detail),
      nowIso(),
    );
  }

  binding(projectId: string): ProjectIntegrationBinding | null {
    const row = this.sql.get('SELECT * FROM project_integration_bindings WHERE project_id = ?', projectId);
    if (!row) return null;
    return {
      projectId: String(row.project_id),
      connectionId: String(row.connection_id),
      externalProjectId: strOrNull(row.external_project_id),
      externalProjectName: strOrNull(row.external_project_name),
      teamId: strOrNull(row.team_id),
      teamName: strOrNull(row.team_name),
      iterationId: strOrNull(row.iteration_id),
      columnStates: json<Record<string, string>>(row.column_states_json, {}),
      importColumnId: strOrNull(row.import_column_id),
      pushState: Number(row.push_state) === 1,
    };
  }

  saveBinding(input: SaveProjectIntegrationBinding): ProjectIntegrationBinding {
    const data = SaveProjectIntegrationBindingSchema.parse(input);
    this.sql.run(
      `INSERT INTO project_integration_bindings (project_id, connection_id, external_project_id, external_project_name, team_id, team_name, iteration_id, column_states_json, import_column_id, push_state)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(project_id) DO UPDATE SET connection_id = excluded.connection_id, external_project_id = excluded.external_project_id, external_project_name = excluded.external_project_name, team_id = excluded.team_id, team_name = excluded.team_name, iteration_id = excluded.iteration_id, column_states_json = excluded.column_states_json, import_column_id = excluded.import_column_id, push_state = excluded.push_state`,
      data.projectId,
      data.connectionId,
      data.externalProjectId,
      data.externalProjectName,
      data.teamId,
      data.teamName,
      data.iterationId,
      JSON.stringify(data.columnStates),
      data.importColumnId,
      data.pushState ? 1 : 0,
    );
    this.link(data.projectId, data.connectionId);
    const saved = this.binding(data.projectId);
    if (!saved) throw new NotFoundError('Integração do projeto', data.projectId);
    return saved;
  }
}
