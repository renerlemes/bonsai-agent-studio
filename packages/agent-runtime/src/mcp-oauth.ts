import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { createServer, type Server, type ServerResponse } from 'node:http';
import { MCP_OAUTH_REDIRECT_URI } from '@bonsai-agent-studio/contracts';

/**
 * OAuth 2.1 de um MCP remoto, com PKCE e o parâmetro resource.
 * https://modelcontextprotocol.io/specification/2025-06-18/basic/authorization
 * Metadados: RFC 9728 (protected resource) e RFC 8414 (authorization server).
 * Registro dinâmico: RFC 7591. O redirect é loopback (RFC 8252).
 * Tokens não entram em mensagens de erro.
 */
const REDIRECT = new URL(MCP_OAUTH_REDIRECT_URI);
const REDIRECT_PORT = Number(REDIRECT.port);
const REDIRECT_PATH = REDIRECT.pathname;
const FETCH_TIMEOUT_MS = 15_000;
const BROWSER_TIMEOUT_MS = 5 * 60 * 1000;
const GRANT_TTL_MS = 15 * 60 * 1000;
const SKEW_MS = 30_000;

export interface McpOAuthGrant {
  clientId: string;
  clientSecret: string;
  accessToken: string;
  refreshToken: string;
  expiresAt: string | null;
  tokenEndpoint: string;
  resource: string;
  scope: string;
}

export function oauthAccessExpired(expiresAt: string | null, now = Date.now()): boolean {
  if (!expiresAt) return false;
  const time = Date.parse(expiresAt);
  return !Number.isNaN(time) && time - SKEW_MS <= now;
}

/** Concessões ainda não gravadas. O renderer só vê o id. */
export class McpOAuthGrants {
  private readonly grants = new Map<string, { grant: McpOAuthGrant; at: number }>();

  put(grant: McpOAuthGrant): string {
    this.prune();
    const id = randomUUID();
    this.grants.set(id, { grant, at: Date.now() });
    return id;
  }

  peek(id: string): McpOAuthGrant | null {
    const found = this.grants.get(id);
    if (!found || Date.now() - found.at > GRANT_TTL_MS) {
      this.grants.delete(id);
      return null;
    }
    return found.grant;
  }

  replace(id: string, grant: McpOAuthGrant): void {
    const found = this.grants.get(id);
    if (!found) return;
    found.grant = grant;
  }

  consume(id: string): void {
    this.grants.delete(id);
  }

  private prune(): void {
    const now = Date.now();
    for (const [id, found] of this.grants) {
      if (now - found.at > GRANT_TTL_MS) this.grants.delete(id);
    }
  }
}

export function canonicalMcpResource(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new Error('Informe uma URL http ou https.');
  }
  if (url.username || url.password) throw new Error('A URL não pode trazer usuário ou senha.');
  url.hash = '';
  if (!isFetchable(url)) throw new Error('Informe uma URL http ou https.');
  const path = url.pathname.length > 1 && url.pathname.endsWith('/') ? url.pathname.slice(0, -1) : url.pathname;
  if (path === '/') return `${url.origin}${url.search}`;
  return `${url.origin}${path}${url.search}`;
}

export function resourceMetadataFromWwwAuthenticate(header: string | null): string | null {
  if (!header) return null;
  const match = /resource_metadata=(?:"([^"]*)"|([^\s,]+))/i.exec(header);
  const value = (match?.[1] ?? match?.[2] ?? '').trim();
  if (!value) return null;
  try {
    const url = new URL(value);
    return isFetchable(url) ? url.toString() : null;
  } catch {
    return null;
  }
}

/** RFC 9728: insere `/.well-known/oauth-protected-resource` entre o host e o caminho. */
export function protectedResourceMetadataUrls(resource: string, fromHeader: string | null): string[] {
  const url = new URL(resource);
  const path = url.pathname === '/' ? '' : url.pathname.replace(/\/$/, '');
  const inserted = new URL(url.origin);
  inserted.pathname = `/.well-known/oauth-protected-resource${path}`;
  const root = new URL(url.origin);
  root.pathname = '/.well-known/oauth-protected-resource';
  const urls = [fromHeader, inserted.toString(), root.toString()].filter((item): item is string => Boolean(item));
  return [...new Set(urls)];
}

/** RFC 8414: o well-known fica na raiz e o caminho do issuer vai depois. */
export function authorizationServerMetadataUrl(issuer: string): string {
  const url = new URL(issuer);
  const path = url.pathname === '/' ? '' : url.pathname.replace(/\/$/, '');
  const meta = new URL(url.origin);
  meta.pathname = `/.well-known/oauth-authorization-server${path}`;
  return meta.toString();
}

export async function authorizeMcp(input: { url: string; clientId: string }, openUrl: (url: string) => Promise<void>): Promise<McpOAuthGrant> {
  const resource = canonicalMcpResource(input.url);
  const discovered = await discover(resource);
  const clientId = input.clientId.trim();
  if (!clientId && !discovered.registrationEndpoint) {
    throw new Error('Este servidor não oferece registro automático. Informe o Client ID.');
  }
  const session = await bindCallback();
  const secrets: string[] = [];
  try {
    const client = clientId
      ? { clientId, clientSecret: '' }
      : await registerClient(discovered.registrationEndpoint!, session.redirectUri, secrets);
    const state = randomUrlToken(16);
    const { verifier, challenge } = pkce();
    secrets.push(verifier);
    session.expect(state);
    const authUrl = authorizationUrl(discovered, client.clientId, session.redirectUri, state, challenge, resource);
    if (!isAuthorizationUrl(new URL(authUrl))) throw new Error('O endereço de autorização precisa ser https ou loopback.');
    await openUrl(authUrl);
    const code = await session.result;
    secrets.push(code);
    const grant = await exchangeCode({
      tokenEndpoint: discovered.tokenEndpoint,
      code,
      redirectUri: session.redirectUri,
      clientId: client.clientId,
      clientSecret: client.clientSecret,
      verifier,
      resource,
      scope: discovered.scope,
    });
    secrets.push(grant.accessToken, grant.refreshToken, grant.clientSecret);
    return grant;
  } catch (err) {
    throw new Error(hideSecrets(err instanceof Error ? err.message : String(err), secrets));
  } finally {
    session.close();
  }
}

export async function refreshMcpGrant(grant: McpOAuthGrant): Promise<McpOAuthGrant> {
  if (!grant.refreshToken || !grant.tokenEndpoint) {
    throw new Error('A sessão OAuth expirou. Autentique de novo no navegador.');
  }
  const body = new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: grant.refreshToken,
    client_id: grant.clientId,
    resource: grant.resource,
  });
  if (grant.clientSecret) body.set('client_secret', grant.clientSecret);
  const json = await postForm(grant.tokenEndpoint, body);
  const accessToken = stringField(json, 'access_token');
  if (!accessToken) throw new Error('Não foi possível renovar a sessão OAuth. Autentique de novo no navegador.');
  return {
    ...grant,
    accessToken,
    refreshToken: stringField(json, 'refresh_token') || grant.refreshToken,
    expiresAt: expiresAtFrom(json.expires_in),
    scope: stringField(json, 'scope') || grant.scope,
  };
}

interface Discovered {
  tokenEndpoint: string;
  authorizationEndpoint: string;
  registrationEndpoint: string | null;
  scope: string;
  resource: string;
}

async function discover(resource: string): Promise<Discovered> {
  const header = await wwwAuthenticate(resource);
  const metadata = await firstMetadata(protectedResourceMetadataUrls(resource, resourceMetadataFromWwwAuthenticate(header)));
  if (!metadata) throw new Error('Este servidor não publicou os metadados de autorização OAuth.');
  const servers = stringList(metadata.authorization_servers).filter((issuer) => {
    try {
      return isAuthorizationUrl(new URL(issuer));
    } catch {
      return false;
    }
  });
  if (servers.length === 0) throw new Error('Os metadados do servidor não indicam um authorization server.');
  let serverMeta: Record<string, unknown> | null = null;
  for (const issuer of servers) {
    serverMeta = await getJson(authorizationServerMetadataUrl(issuer));
    if (serverMeta) break;
  }
  if (!serverMeta) throw new Error('Não foi possível ler os metadados do authorization server.');
  const methods = stringList(serverMeta.code_challenge_methods_supported);
  if (methods.length > 0 && !methods.includes('S256')) throw new Error('Este authorization server não aceita PKCE S256.');
  const authorizationEndpoint = absoluteEndpoint(serverMeta.authorization_endpoint);
  const tokenEndpoint = absoluteEndpoint(serverMeta.token_endpoint);
  if (!authorizationEndpoint || !tokenEndpoint) throw new Error('Os metadados do authorization server estão incompletos.');
  const registration = absoluteEndpoint(serverMeta.registration_endpoint);
  const advertised = stringField(metadata, 'resource');
  const scopes = stringList(metadata.scopes_supported);
  return {
    authorizationEndpoint,
    tokenEndpoint,
    registrationEndpoint: registration,
    scope: scopes.join(' '),
    resource: advertised && isAbsoluteAllowed(advertised) ? canonicalMcpResource(advertised) : resource,
  };
}

async function bindCallback(): Promise<{ redirectUri: string; result: Promise<string>; expect: (state: string) => void; close: () => void }> {
  let settled = false;
  let expectedState = '';
  let timer: ReturnType<typeof setTimeout> | undefined;
  let server: Server | null = null;
  let resolveCode: (code: string) => void = () => {};
  let rejectCode: (err: Error) => void = () => {};
  const result = new Promise<string>((resolve, reject) => {
    resolveCode = resolve;
    rejectCode = reject;
  });
  result.catch(() => {});
  const finish = (err: Error | null, code?: string) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    server?.close();
    if (err) rejectCode(err);
    else resolveCode(code ?? '');
  };
  const listening = createServer((req, res) => {
    const url = new URL(req.url ?? '/', REDIRECT.origin);
    if (url.pathname !== REDIRECT_PATH) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('Não encontrado.');
      return;
    }
    const error = url.searchParams.get('error') ?? '';
    if (error) {
      const code = /^[A-Za-z0-9_]{1,64}$/.test(error) ? error : 'access_denied';
      html(res, 200, 'Não foi possível autenticar. Pode fechar esta janela.');
      finish(new Error(`O servidor de autorização recusou a autenticação (${code}).`));
      return;
    }
    const returnedState = url.searchParams.get('state') ?? '';
    const code = url.searchParams.get('code') ?? '';
    if (!code || !expectedState || !same(returnedState, expectedState)) {
      html(res, 400, 'Resposta de autenticação inválida. Pode fechar esta janela.');
      finish(new Error('A resposta do navegador não confere com esta autenticação.'));
      return;
    }
    html(res, 200, 'Autenticação concluída. Pode fechar esta janela.');
    finish(null, code);
  });
  server = listening;
  timer = setTimeout(() => finish(new Error('A autenticação no navegador expirou.')), BROWSER_TIMEOUT_MS);
  await new Promise<void>((resolve, reject) => {
    const onError = (err: NodeJS.ErrnoException) => {
      const wrapped = err.code === 'EADDRINUSE' ? new Error(`A porta local ${REDIRECT_PORT} está em uso. Feche o outro processo e tente de novo.`) : err;
      finish(wrapped);
      reject(wrapped);
    };
    listening.once('error', onError);
    listening.listen(REDIRECT_PORT, '127.0.0.1', () => {
      listening.off('error', onError);
      listening.on('error', (err) => finish(err));
      resolve();
    });
  });
  return {
    redirectUri: MCP_OAUTH_REDIRECT_URI,
    result,
    expect: (state) => {
      expectedState = state;
    },
    close: () => finish(new Error('A autenticação foi cancelada.')),
  };
}

async function registerClient(endpoint: string, redirectUri: string, secrets: string[]): Promise<{ clientId: string; clientSecret: string }> {
  const json = await postJson(endpoint, {
    client_name: 'Bonsai Agent Studio',
    redirect_uris: [redirectUri],
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    token_endpoint_auth_method: 'none',
  });
  const clientId = stringField(json, 'client_id');
  if (!clientId) throw new Error('O registro do cliente OAuth não devolveu um client_id.');
  const clientSecret = stringField(json, 'client_secret');
  if (clientSecret) secrets.push(clientSecret);
  return { clientId, clientSecret };
}

function authorizationUrl(discovered: Discovered, clientId: string, redirectUri: string, state: string, challenge: string, fallbackResource: string): string {
  const url = new URL(discovered.authorizationEndpoint);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('client_id', clientId);
  url.searchParams.set('redirect_uri', redirectUri);
  url.searchParams.set('state', state);
  url.searchParams.set('code_challenge', challenge);
  url.searchParams.set('code_challenge_method', 'S256');
  url.searchParams.set('resource', discovered.resource || fallbackResource);
  if (discovered.scope) url.searchParams.set('scope', discovered.scope);
  return url.toString();
}

async function exchangeCode(input: {
  tokenEndpoint: string;
  code: string;
  redirectUri: string;
  clientId: string;
  clientSecret: string;
  verifier: string;
  resource: string;
  scope: string;
}): Promise<McpOAuthGrant> {
  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    code: input.code,
    redirect_uri: input.redirectUri,
    client_id: input.clientId,
    code_verifier: input.verifier,
    resource: input.resource,
  });
  if (input.clientSecret) body.set('client_secret', input.clientSecret);
  const json = await postForm(input.tokenEndpoint, body);
  const accessToken = stringField(json, 'access_token');
  if (!accessToken) throw new Error(`Não foi possível obter o token de acesso${oauthErrorSuffix(json)}.`);
  return {
    clientId: input.clientId,
    clientSecret: input.clientSecret,
    accessToken,
    refreshToken: stringField(json, 'refresh_token'),
    expiresAt: expiresAtFrom(json.expires_in),
    tokenEndpoint: input.tokenEndpoint,
    resource: input.resource,
    scope: stringField(json, 'scope') || input.scope,
  };
}

async function wwwAuthenticate(resource: string): Promise<string | null> {
  try {
    const response = await fetch(resource, {
      method: 'POST',
      redirect: 'manual',
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      headers: { accept: 'application/json, text/event-stream', 'content-type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'Bonsai Agent Studio', version: '0.1.0' } },
      }),
    });
    return response.headers.get('www-authenticate');
  } catch {
    return null;
  }
}

async function firstMetadata(urls: string[]): Promise<Record<string, unknown> | null> {
  for (const url of urls) {
    const json = await getJson(url);
    if (json && Array.isArray(json.authorization_servers)) return json;
  }
  return null;
}

async function getJson(url: string): Promise<Record<string, unknown> | null> {
  try {
    if (!isFetchable(new URL(url))) return null;
    const response = await fetch(url, {
      redirect: 'follow',
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      headers: { accept: 'application/json' },
    });
    if (!response.ok || !isFetchable(new URL(response.url))) return null;
    return readJson(await response.text());
  } catch {
    return null;
  }
}

async function postJson(url: string, body: unknown): Promise<Record<string, unknown>> {
  assertAllowed(url);
  const response = await fetch(url, {
    method: 'POST',
    redirect: 'manual',
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    headers: { accept: 'application/json', 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  return readTokenResponse(response);
}

async function postForm(url: string, body: URLSearchParams): Promise<Record<string, unknown>> {
  assertAllowed(url);
  const response = await fetch(url, {
    method: 'POST',
    redirect: 'manual',
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' },
    body,
  });
  return readTokenResponse(response);
}

async function readTokenResponse(response: Response): Promise<Record<string, unknown>> {
  if (response.status >= 300 && response.status < 400) throw new Error('O authorization server recusou o redirecionamento.');
  const json = readJson(await response.text()) ?? {};
  if (!response.ok) throw new Error(`Não foi possível concluir o OAuth${oauthErrorSuffix(json)}.`);
  return json;
}

function readJson(text: string): Record<string, unknown> | null {
  if (text.length > 1_000_000) return null;
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function oauthErrorSuffix(json: Record<string, unknown>): string {
  const error = stringField(json, 'error');
  return error && /^[A-Za-z0-9_]{1,64}$/.test(error) ? ` (${error})` : '';
}

function absoluteEndpoint(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    return isAuthorizationUrl(url) ? url.toString() : null;
  } catch {
    return null;
  }
}

function isAbsoluteAllowed(value: string): boolean {
  try {
    return isFetchable(new URL(value));
  } catch {
    return false;
  }
}

function assertAllowed(value: string): void {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error('O endereço de autorização precisa ser https ou loopback.');
  }
  if (!isAuthorizationUrl(url)) throw new Error('O endereço de autorização precisa ser https ou loopback.');
}

function isFetchable(url: URL): boolean {
  if (url.username || url.password) return false;
  return url.protocol === 'https:' || url.protocol === 'http:';
}

/** Endpoints do authorization server: HTTPS, com http só em loopback. */
function isAuthorizationUrl(url: URL): boolean {
  if (url.username || url.password) return false;
  if (url.protocol === 'https:') return true;
  return url.protocol === 'http:' && (url.hostname === '127.0.0.1' || url.hostname === 'localhost');
}

function stringField(record: Record<string, unknown>, key: string): string {
  const value = record[key];
  return typeof value === 'string' ? value.trim() : '';
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string' && item.trim() !== '') : [];
}

function expiresAtFrom(value: unknown): string | null {
  const seconds = typeof value === 'number' ? value : typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : Number.NaN;
  if (!Number.isFinite(seconds) || seconds <= 0) return null;
  return new Date(Date.now() + seconds * 1000).toISOString();
}

function pkce(): { verifier: string; challenge: string } {
  const verifier = randomUrlToken(32);
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

function randomUrlToken(bytes: number): string {
  return randomBytes(bytes).toString('base64url');
}

function same(left: string, right: string): boolean {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

function html(res: ServerResponse, status: number, message: string): void {
  const safe = message.replace(/[&<>]/g, (char) => (char === '&' ? '&amp;' : char === '<' ? '&lt;' : '&gt;'));
  res.writeHead(status, { 'content-type': 'text/html; charset=utf-8' });
  res.end(`<!doctype html><meta charset="utf-8"><title>Bonsai Agent Studio</title><p>${safe}</p>`);
}

function hideSecrets(message: string, secrets: string[]): string {
  let out = message;
  for (const secret of secrets) {
    if (secret.length >= 6 && out.includes(secret)) out = out.split(secret).join('[REDACTED]');
  }
  return out;
}
