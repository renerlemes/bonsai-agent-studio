import { createServer, type Server } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { MCP_OAUTH_REDIRECT_URI } from '@agent-studio/contracts';
import { authorizeMcp, canonicalMcpResource, refreshMcpGrant, resourceMetadataFromWwwAuthenticate } from './mcp-oauth';

let server: Server | null = null;

afterEach(async () => {
  const current = server;
  server = null;
  if (!current) return;
  await new Promise<void>((resolve) => current.close(() => resolve()));
});

describe('oauth de MCP', () => {
  it('normaliza o recurso e lê o resource_metadata', () => {
    expect(canonicalMcpResource('https://mcp.example.com/mcp/')).toBe('https://mcp.example.com/mcp');
    expect(resourceMetadataFromWwwAuthenticate('Bearer realm="mcp", resource_metadata="https://mcp.example.com/.well-known/oauth-protected-resource"')).toBe(
      'https://mcp.example.com/.well-known/oauth-protected-resource',
    );
  });

  it('pede o Client ID quando não há registro automático', async () => {
    const base = await listen((req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (req.method === 'POST') {
        res.writeHead(401, { 'www-authenticate': `Bearer resource_metadata="${baseHint(req)}/.well-known/oauth-protected-resource"` });
        res.end();
        return;
      }
      if (url.pathname === '/.well-known/oauth-protected-resource') {
        json(res, { resource: `${originOf(req)}/mcp`, authorization_servers: [originOf(req)] });
        return;
      }
      if (url.pathname === '/.well-known/oauth-authorization-server') {
        json(res, { authorization_endpoint: `${originOf(req)}/authorize`, token_endpoint: `${originOf(req)}/token`, code_challenge_methods_supported: ['S256'] });
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await expect(authorizeMcp({ url: `${base}/mcp`, clientId: '' }, async () => {})).rejects.toThrow('Informe o Client ID');
  });

  it('autentica no loopback com PKCE e renova o token', async () => {
    let registered = false;
    let tokenBody = '';
    const base = await listen((req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      const origin = originOf(req);
      if (req.method === 'POST' && url.pathname === '/mcp') {
        res.writeHead(401, { 'www-authenticate': `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource"` });
        res.end();
        return;
      }
      if (url.pathname === '/.well-known/oauth-protected-resource') {
        json(res, { resource: `${origin}/mcp`, authorization_servers: [origin], scopes_supported: ['mcp.read'] });
        return;
      }
      if (url.pathname === '/.well-known/oauth-authorization-server') {
        json(res, {
          authorization_endpoint: `${origin}/authorize`,
          token_endpoint: `${origin}/token`,
          registration_endpoint: `${origin}/register`,
          code_challenge_methods_supported: ['S256'],
        });
        return;
      }
      if (req.method === 'POST' && url.pathname === '/register') {
        registered = true;
        json(res, { client_id: 'cid-test' });
        return;
      }
      if (req.method === 'POST' && url.pathname === '/token') {
        readBody(req).then((body) => {
          tokenBody = body;
          const params = new URLSearchParams(body);
          const refreshed = params.get('grant_type') === 'refresh_token';
          json(res, {
            access_token: refreshed ? 'access-2' : 'access-1',
            refresh_token: refreshed ? 'refresh-2' : 'refresh-1',
            expires_in: 3600,
            token_type: 'Bearer',
          });
        }).catch(() => {
          res.writeHead(400);
          res.end();
        });
        return;
      }
      res.writeHead(404);
      res.end();
    });

    const grant = await authorizeMcp({ url: `${base}/mcp`, clientId: '' }, async (target) => {
      const parsed = new URL(target);
      expect(parsed.searchParams.get('code_challenge_method')).toBe('S256');
      expect(parsed.searchParams.get('resource')).toBe(`${base}/mcp`);
      expect(parsed.searchParams.get('scope')).toBe('mcp.read');
      expect(parsed.searchParams.get('redirect_uri')).toBe(MCP_OAUTH_REDIRECT_URI);
      const state = parsed.searchParams.get('state') ?? '';
      const response = await fetch(`${MCP_OAUTH_REDIRECT_URI}?code=auth-code&state=${encodeURIComponent(state)}`);
      expect(response.status).toBe(200);
      expect(await response.text()).not.toContain('auth-code');
    });

    expect(registered).toBe(true);
    const exchanged = new URLSearchParams(tokenBody);
    expect(exchanged.get('grant_type')).toBe('authorization_code');
    expect(exchanged.get('code')).toBe('auth-code');
    expect(exchanged.get('code_verifier')?.length).toBeGreaterThan(20);
    expect(exchanged.get('resource')).toBe(`${base}/mcp`);
    expect(exchanged.get('client_secret')).toBeNull();
    expect(grant.clientId).toBe('cid-test');
    expect(grant.accessToken).toBe('access-1');

    const refreshed = await refreshMcpGrant(grant);
    expect(refreshed.accessToken).toBe('access-2');
    expect(refreshed.refreshToken).toBe('refresh-2');
  });
});

function listen(handler: (req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse) => void): Promise<string> {
  return new Promise((resolve) => {
    const created = createServer(handler);
    server = created;
    created.listen(0, '127.0.0.1', () => {
      const address = created.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      resolve(`http://127.0.0.1:${port}`);
    });
  });
}

function json(res: import('node:http').ServerResponse, body: unknown): void {
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

function readBody(req: import('node:http').IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (chunk: Buffer) => {
      body += chunk.toString('utf8');
    });
    req.on('end', () => resolve(body));
    req.on('error', reject);
  });
}

function originOf(req: import('node:http').IncomingMessage): string {
  return `http://${req.headers.host}`;
}

function baseHint(req: import('node:http').IncomingMessage): string {
  return originOf(req);
}
