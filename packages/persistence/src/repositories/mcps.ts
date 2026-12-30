import { randomUUID } from 'node:crypto';
import { SaveMcpInputSchema, type McpAuth, type McpServer, type SaveMcpInput } from '@bonsai-agent-studio/contracts';
import type { SecretStore } from './secrets';
import { NotFoundError, json, nowIso, strOrNull, type Row, type Sql } from '../sql';

/** Tokens OAuth no cofre. O access token não volta para a interface. */
export interface McpOauthSecret {
  clientId: string;
  clientSecret: string;
  accessToken: string;
  refreshToken: string;
  expiresAt: string | null;
  tokenEndpoint: string;
  resource: string;
  scope: string;
}

interface McpRow {
  id: string;
  name: string;
  description: string;
  transport: 'stdio' | 'http' | 'sse';
  command: string;
  argsJson: string;
  url: string;
  auth: McpAuth;
  oauthClientId: string;
  scope: 'global' | 'project';
  projectId: string | null;
  secretRef: string | null;
  createdAt: string;
  updatedAt: string;
}

function toRow(r: Row): McpRow {
  return {
    id: String(r.id),
    name: String(r.name),
    description: String(r.description ?? ''),
    transport: r.transport === 'http' || r.transport === 'sse' ? r.transport : 'stdio',
    command: String(r.command ?? ''),
    argsJson: String(r.args_json ?? '[]'),
    url: String(r.url ?? ''),
    auth: r.auth === 'bearer' || r.auth === 'oauth' ? r.auth : 'none',
    oauthClientId: String(r.oauth_client_id ?? ''),
    scope: r.scope === 'project' ? 'project' : 'global',
    projectId: strOrNull(r.project_id),
    secretRef: strOrNull(r.secret_ref),
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
  };
}

interface McpSecret {
  env: Record<string, string>;
  headers: Record<string, string>;
  bearerToken: string;
  oauth: McpOauthSecret | null;
}

/** Cadastro de servidores MCP. Variáveis e cabeçalhos ficam só no cofre, nunca na linha do servidor. */
export class McpsRepository {
  constructor(
    private readonly sql: Sql,
    private readonly secrets: SecretStore,
  ) {}

  /** Servidores globais + os do projeto informado (ou todos, se omitido). */
  async list(projectId?: string): Promise<McpServer[]> {
    const rows = projectId
      ? this.sql.all("SELECT * FROM mcp_servers WHERE scope = 'global' OR project_id = ? ORDER BY name COLLATE NOCASE", projectId)
      : this.sql.all('SELECT * FROM mcp_servers ORDER BY name COLLATE NOCASE');
    const servers: McpServer[] = [];
    for (const row of rows) servers.push(await this.hydrate(toRow(row)));
    return servers;
  }

  async get(id: string): Promise<McpServer> {
    const row = this.findRow(id);
    if (!row) throw new NotFoundError('Servidor MCP', id);
    return this.hydrate(row);
  }

  async save(input: SaveMcpInput, oauthGrant?: McpOauthSecret): Promise<McpServer> {
    const data = SaveMcpInputSchema.parse(input);
    const now = nowIso();
    const current = data.id ? this.findRow(data.id) : null;
    const previous = current ? await this.readSecret(current.secretRef) : emptySecret();
    const stdio = data.transport === 'stdio';
    const command = stdio ? data.command.trim() : '';
    const args = stdio ? data.args.map((arg) => arg.trim()).filter(Boolean) : [];
    const env = stdio ? data.env : {};
    const url = stdio ? '' : data.url.trim();
    const headers = stdio ? {} : data.headers;
    const auth: McpAuth = stdio ? 'none' : data.auth;
    const bearerToken = auth === 'bearer' ? data.bearerToken.trim() : '';
    const oauth = oauthSecret(auth, data.oauthClientId, previous.oauth, oauthGrant);
    const oauthClientId = auth === 'oauth' ? oauth?.clientId || data.oauthClientId.trim() : '';
    const secretRef = await this.writeSecret(current?.secretRef ?? null, { env, headers, bearerToken, oauth });
    const id = current?.id ?? data.id ?? randomUUID();
    if (!current) {
      this.sql.run(
        `INSERT INTO mcp_servers
           (id, name, description, transport, command, args_json, url, auth, oauth_client_id, scope, project_id, secret_ref, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id,
        data.name,
        data.description,
        data.transport,
        command,
        JSON.stringify(args),
        url,
        auth,
        oauthClientId,
        data.scope,
        data.projectId,
        secretRef,
        now,
        now,
      );
    } else {
      this.sql.run(
        `UPDATE mcp_servers
            SET name = ?, description = ?, transport = ?, command = ?, args_json = ?, url = ?,
                auth = ?, oauth_client_id = ?, scope = ?, project_id = ?, secret_ref = ?, updated_at = ?
          WHERE id = ?`,
        data.name,
        data.description,
        data.transport,
        command,
        JSON.stringify(args),
        url,
        auth,
        oauthClientId,
        data.scope,
        data.projectId,
        secretRef,
        now,
        id,
      );
    }
    return this.get(id);
  }

  /** Lê o token OAuth guardado. Não passa pela resposta de listagem. */
  async oauthCredential(id: string): Promise<McpOauthSecret | null> {
    const row = this.findRow(id);
    if (!row) throw new NotFoundError('Servidor MCP', id);
    return (await this.readSecret(row.secretRef)).oauth;
  }

  async saveOauthCredential(id: string, oauth: McpOauthSecret): Promise<void> {
    const row = this.findRow(id);
    if (!row) throw new NotFoundError('Servidor MCP', id);
    const secret = await this.readSecret(row.secretRef);
    const secretRef = await this.writeSecret(row.secretRef, { ...secret, oauth });
    if (secretRef !== row.secretRef) {
      this.sql.run('UPDATE mcp_servers SET secret_ref = ?, oauth_client_id = ?, updated_at = ? WHERE id = ?', secretRef, oauth.clientId, nowIso(), id);
    }
  }

  async delete(id: string): Promise<boolean> {
    const row = this.findRow(id);
    if (!row) return false;
    if (row.scope === 'global') {
      const copies = this.sql.all<{ id: string }>("SELECT id FROM mcp_servers WHERE scope = 'project' AND name = ?", row.name);
      for (const copy of copies) await this.delete(copy.id);
    }
    if (row.secretRef) this.secrets.delete(row.secretRef);
    return this.sql.run('DELETE FROM mcp_servers WHERE id = ?', id).changes > 0;
  }

  /** Apaga cofres de MCP de projeto antes do CASCADE, que não alcança a tabela de segredos. */
  forgetForProjects(projectIds: readonly string[]): void {
    if (projectIds.length === 0) return;
    const marks = projectIds.map(() => '?').join(', ');
    const refs = this.sql
      .all<{ secret_ref: string }>(`SELECT secret_ref FROM mcp_servers WHERE project_id IN (${marks}) AND secret_ref IS NOT NULL`, ...projectIds)
      .map((row) => row.secret_ref);
    for (const ref of refs) this.secrets.delete(ref);
  }

  forgetAllProjectSecrets(): void {
    const refs = this.sql
      .all<{ secret_ref: string }>("SELECT secret_ref FROM mcp_servers WHERE scope = 'project' AND secret_ref IS NOT NULL")
      .map((row) => row.secret_ref);
    for (const ref of refs) this.secrets.delete(ref);
  }

  private findRow(id: string): McpRow | null {
    const row = this.sql.get('SELECT * FROM mcp_servers WHERE id = ?', id);
    return row ? toRow(row) : null;
  }

  private async hydrate(row: McpRow): Promise<McpServer> {
    const secret = await this.readSecret(row.secretRef);
    return {
      id: row.id,
      name: row.name,
      description: row.description,
      transport: row.transport,
      command: row.command,
      args: json<string[]>(row.argsJson, []),
      env: secret.env,
      url: row.url,
      headers: secret.headers,
      auth: row.transport === 'stdio' ? 'none' : row.auth,
      bearerToken: row.auth === 'bearer' ? secret.bearerToken : '',
      oauthClientId: row.auth === 'oauth' ? secret.oauth?.clientId || row.oauthClientId : '',
      oauthConnected: row.auth === 'oauth' && Boolean(secret.oauth?.accessToken),
      scope: row.scope,
      projectId: row.projectId,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  private async readSecret(ref: string | null): Promise<McpSecret> {
    if (!ref) return emptySecret();
    const plain = await this.secrets.get(ref);
    if (!plain) return emptySecret();
    const parsed = json<{ env?: Record<string, string>; headers?: Record<string, string>; bearerToken?: string; oauth?: unknown }>(plain, {});
    return {
      env: parsed.env ?? {},
      headers: parsed.headers ?? {},
      bearerToken: typeof parsed.bearerToken === 'string' ? parsed.bearerToken : '',
      oauth: readOauth(parsed.oauth),
    };
  }

  private async writeSecret(currentRef: string | null, secret: McpSecret): Promise<string | null> {
    const empty = Object.keys(secret.env).length === 0 && Object.keys(secret.headers).length === 0 && !secret.bearerToken && !secret.oauth;
    if (empty) {
      if (currentRef) this.secrets.delete(currentRef);
      return null;
    }
    return this.secrets.put(JSON.stringify(secret), currentRef ?? undefined);
  }
}

function emptySecret(): McpSecret {
  return { env: {}, headers: {}, bearerToken: '', oauth: null };
}

function oauthSecret(auth: McpAuth, clientId: string, previous: McpOauthSecret | null, grant: McpOauthSecret | undefined): McpOauthSecret | null {
  if (auth !== 'oauth') return null;
  if (grant) return grant;
  if (!previous) return null;
  const typed = clientId.trim();
  if (!typed || typed === previous.clientId) return previous;
  return null;
}

function readOauth(value: unknown): McpOauthSecret | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (typeof record.accessToken !== 'string' || !record.accessToken) return null;
  return {
    clientId: typeof record.clientId === 'string' ? record.clientId : '',
    clientSecret: typeof record.clientSecret === 'string' ? record.clientSecret : '',
    accessToken: record.accessToken,
    refreshToken: typeof record.refreshToken === 'string' ? record.refreshToken : '',
    expiresAt: typeof record.expiresAt === 'string' ? record.expiresAt : null,
    tokenEndpoint: typeof record.tokenEndpoint === 'string' ? record.tokenEndpoint : '',
    resource: typeof record.resource === 'string' ? record.resource : '',
    scope: typeof record.scope === 'string' ? record.scope : '',
  };
}
