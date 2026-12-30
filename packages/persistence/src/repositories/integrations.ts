import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import {
  SaveConnectionInputSchema,
  SaveProjectIntegrationBindingSchema,
  type ExternalProject,
  type IntegrationConnection,
  type ProjectIntegrationBinding,
  type SaveConnectionInput,
  type SaveProjectIntegrationBinding,
  type TaskProviderId,
} from '@bonsai-agent-studio/contracts';
import { NotFoundError, Sql, json, nowIso, strOrNull, type Row } from '../sql';

function toBinding(row: Row): ProjectIntegrationBinding {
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
    return this.sql.all('SELECT * FROM integration_connections WHERE project_id IS NULL ORDER BY name COLLATE NOCASE').map(toConnection);
  }

  listForProject(projectId: string): IntegrationConnection[] {
    return this.sql
      .all(
        `SELECT c.id, c.provider, c.name, c.config_json, c.secret_ref, c.status, c.last_tested_at, c.last_test_message, c.created_at
         FROM integration_connections c
         INNER JOIN project_integration_links l ON l.connection_id = c.id AND l.project_id = c.project_id
         WHERE c.project_id = ?
         ORDER BY c.name COLLATE NOCASE`,
        projectId,
      )
      .map(toConnection);
  }

  /** Importa a conexão global como cópia do projeto. Uma cópia que já é dele só é vinculada de novo. */
  link(projectId: string, connectionId: string): IntegrationConnection {
    return this.sql.tx(() => {
      const source = this.connectionRow(connectionId);
      const owner = strOrNull(source.project_id);
      if (owner === projectId) {
        this.attach(projectId, connectionId, String(source.name));
        return this.projectConnection(projectId, connectionId);
      }
      if (owner) throw new Error('Esta integração pertence a outro projeto.');
      return this.fork(projectId, source);
    });
  }

  /** O nome da cópia do projeto. A conexão global não é alterada. */
  renameForProject(projectId: string, connectionId: string, name: string): IntegrationConnection {
    this.owned(projectId, connectionId);
    this.sql.run('UPDATE integration_connections SET name = ?, updated_at = ? WHERE id = ? AND project_id = ?', name, nowIso(), connectionId, projectId);
    this.sql.run('UPDATE project_integration_links SET name = ? WHERE project_id = ? AND connection_id = ?', name, projectId, connectionId);
    return this.projectConnection(projectId, connectionId);
  }

  unlink(projectId: string, connectionId: string): { removed: boolean; secretRef: string | null } {
    const row = this.sql.get('SELECT project_id, secret_ref FROM integration_connections WHERE id = ?', connectionId);
    if (!row) return { removed: false, secretRef: null };
    if (strOrNull(row.project_id) === projectId) {
      const secretRef = strOrNull(row.secret_ref);
      this.sql.run('DELETE FROM project_integration_bindings WHERE project_id = ? AND connection_id = ?', projectId, connectionId);
      const removed = this.sql.run('DELETE FROM integration_connections WHERE id = ? AND project_id = ?', connectionId, projectId).changes > 0;
      return { removed, secretRef: removed ? secretRef : null };
    }
    const removed = this.sql.run('DELETE FROM project_integration_links WHERE project_id = ? AND connection_id = ?', projectId, connectionId).changes > 0;
    this.sql.run('DELETE FROM project_integration_bindings WHERE project_id = ? AND connection_id = ?', projectId, connectionId);
    return { removed, secretRef: null };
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
    const current = data.id ? this.connectionRow(data.id) : null;
    if (current) {
      const owner = strOrNull(current.project_id);
      if (data.projectId && owner !== data.projectId) throw new Error('A integração global não é alterada pelo projeto.');
      this.sql.run(
        `UPDATE integration_connections SET name = ?, config_json = ?, status = 'untested', updated_at = ?
         ${secretRef !== undefined ? ', secret_ref = ?' : ''} WHERE id = ?`,
        ...([data.name, JSON.stringify(data.config), now, ...(secretRef !== undefined ? [secretRef] : []), String(current.id)] as (string | number | null)[]),
      );
      if (owner) this.sql.run('UPDATE project_integration_links SET name = ? WHERE project_id = ? AND connection_id = ?', data.name, owner, current.id);
      return owner ? this.projectConnection(owner, String(current.id)) : this.get(String(current.id));
    }
    const id = data.id ?? randomUUID();
    this.sql.run(
      `INSERT INTO integration_connections (id, provider, name, config_json, secret_ref, project_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      data.provider,
      data.name,
      JSON.stringify(data.config),
      secretRef ?? null,
      data.projectId ?? null,
      now,
      now,
    );
    if (data.projectId) this.attach(data.projectId, id, data.name);
    return data.projectId ? this.projectConnection(data.projectId, id) : this.get(id);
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

  bindings(projectId: string): ProjectIntegrationBinding[] {
    return this.sql.all('SELECT * FROM project_integration_bindings WHERE project_id = ?', projectId).map(toBinding);
  }

  binding(projectId: string, connectionId: string): ProjectIntegrationBinding | null {
    const row = this.sql.get('SELECT * FROM project_integration_bindings WHERE project_id = ? AND connection_id = ?', projectId, connectionId);
    return row ? toBinding(row) : null;
  }

  saveBinding(input: SaveProjectIntegrationBinding): ProjectIntegrationBinding {
    const data = SaveProjectIntegrationBindingSchema.parse(input);
    const connection = this.link(data.projectId, data.connectionId);
    this.sql.run(
      `INSERT INTO project_integration_bindings (project_id, connection_id, external_project_id, external_project_name, team_id, team_name, iteration_id, column_states_json, import_column_id, push_state)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(project_id, connection_id) DO UPDATE SET external_project_id = excluded.external_project_id, external_project_name = excluded.external_project_name, team_id = excluded.team_id, team_name = excluded.team_name, iteration_id = excluded.iteration_id, column_states_json = excluded.column_states_json, import_column_id = excluded.import_column_id, push_state = excluded.push_state`,
      data.projectId,
      connection.id,
      data.externalProjectId,
      data.externalProjectName,
      data.teamId,
      data.teamName,
      data.iterationId,
      JSON.stringify(data.columnStates),
      data.importColumnId,
      data.pushState ? 1 : 0,
    );
    const saved = this.binding(data.projectId, connection.id);
    if (!saved) throw new NotFoundError('Integração do projeto', data.projectId);
    return saved;
  }

  private connectionRow(id: string): Row {
    const row = this.sql.get('SELECT * FROM integration_connections WHERE id = ?', id);
    if (!row) throw new NotFoundError('Conexão', id);
    return row;
  }

  private owned(projectId: string, connectionId: string): Row {
    const row = this.connectionRow(connectionId);
    if (strOrNull(row.project_id) !== projectId) throw new Error('A integração global não é alterada pelo projeto.');
    return row;
  }

  private projectConnection(projectId: string, connectionId: string): IntegrationConnection {
    const found = this.listForProject(projectId).find((item) => item.id === connectionId);
    if (!found) throw new NotFoundError('Integração do projeto', connectionId);
    return found;
  }

  private attach(projectId: string, connectionId: string, name: string): void {
    this.sql.run(
      'INSERT INTO project_integration_links (project_id, connection_id, name) VALUES (?, ?, ?) ON CONFLICT DO NOTHING',
      projectId,
      connectionId,
      name,
    );
  }

  /** Copia o blob cifrado. A leitura não depende da referência, então a cópia não volta a texto puro. */
  private copySecret(ref: string | null): string | null {
    if (!ref) return null;
    const row = this.sql.get<{ ciphertext: Uint8Array }>('SELECT ciphertext FROM secrets WHERE ref = ?', ref);
    if (!row) return null;
    const next = randomUUID();
    this.sql.run('INSERT INTO secrets (ref, ciphertext, created_at) VALUES (?, ?, ?)', next, row.ciphertext, nowIso());
    return next;
  }

  private fork(projectId: string, source: Row): IntegrationConnection {
    const sourceId = String(source.id);
    const id = randomUUID();
    const now = nowIso();
    const linked = strOrNull(this.sql.get('SELECT name FROM project_integration_links WHERE project_id = ? AND connection_id = ?', projectId, sourceId)?.name);
    const name = linked || String(source.name);
    this.sql.run(
      `INSERT INTO integration_connections (id, provider, name, config_json, secret_ref, status, last_tested_at, last_test_message, project_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      String(source.provider),
      name,
      String(source.config_json ?? '{}'),
      this.copySecret(strOrNull(source.secret_ref)),
      String(source.status ?? 'untested'),
      strOrNull(source.last_tested_at),
      strOrNull(source.last_test_message),
      projectId,
      now,
      now,
    );
    this.retargetTasks(projectId, sourceId, id);
    this.sql.run('UPDATE project_integration_bindings SET connection_id = ? WHERE project_id = ? AND connection_id = ?', id, projectId, sourceId);
    this.sql.run('DELETE FROM project_integration_links WHERE project_id = ? AND connection_id = ?', projectId, sourceId);
    this.attach(projectId, id, name);
    return this.projectConnection(projectId, id);
  }

  private retargetTasks(projectId: string, fromId: string, toId: string): void {
    const rows = this.sql.all<{ id: string }>(
      `SELECT tasks.external_task_id AS id
       FROM tasks
       JOIN external_tasks ON external_tasks.id = tasks.external_task_id
       WHERE tasks.project_id = ? AND external_tasks.connection_id = ?`,
      projectId,
      fromId,
    );
    for (const row of rows) {
      const ext = this.sql.get('SELECT * FROM external_tasks WHERE id = ?', row.id);
      if (!ext) continue;
      const next = randomUUID();
      this.sql.run(
        'INSERT INTO external_tasks (id, connection_id, external_project_id, external_id, raw_json, external_updated_at, synced_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        next,
        toId,
        strOrNull(ext.external_project_id),
        String(ext.external_id),
        String(ext.raw_json ?? '{}'),
        strOrNull(ext.external_updated_at),
        String(ext.synced_at),
      );
      this.sql.run('UPDATE tasks SET external_task_id = ? WHERE external_task_id = ? AND project_id = ?', next, row.id, projectId);
    }
  }
}

/** Separa as integrações já vinculadas. Cada projeto fica com a própria cópia da conexão global. */
export function forkExistingProjectLinks(db: DatabaseSync): void {
  const sql = new Sql(db);
  const repo = new IntegrationsRepository(sql);
  const links = sql.all<{ project_id: string; connection_id: string }>('SELECT project_id, connection_id FROM project_integration_links');
  for (const link of links) {
    const owner = sql.get('SELECT project_id FROM integration_connections WHERE id = ?', link.connection_id);
    if (!owner || owner.project_id != null) continue;
    repo.link(String(link.project_id), String(link.connection_id));
  }
}
