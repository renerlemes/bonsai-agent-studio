import { createServer, type Server } from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { REDACTED } from './redact';
import { probeMcp } from './mcp-probe';

const tmp = mkdtempSync(path.join(os.tmpdir(), 'as-mcp-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

function script(name: string, code: string): string {
  const file = path.join(tmp, name);
  writeFileSync(file, code);
  return file;
}

const stdioServer = `
let buf = '';
process.stdin.on('data', (chunk) => {
  buf += chunk;
  let nl = buf.indexOf('\\n');
  while (nl >= 0) {
    const line = buf.slice(0, nl);
    buf = buf.slice(nl + 1);
    nl = buf.indexOf('\\n');
    const msg = JSON.parse(line);
    if (msg.method === 'initialize') {
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2025-06-18', capabilities: {}, serverInfo: { name: 'demo', version: '1' } } }) + '\\n');
    } else if (msg.method === 'tools/list') {
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { tools: [{ name: 'ping', description: 'diz oi' }] } }) + '\\n');
    }
  }
});
`;

describe('probeMcp', () => {
  it('lista as tools de um servidor stdio', async () => {
    const file = script('stdio.mjs', stdioServer);
    const result = await probeMcp({
      transport: 'stdio',
      command: process.execPath,
      args: [file],
      env: {},
      url: '',
      headers: {},
      auth: 'none',
      bearerToken: '',
    });
    expect(result.ok).toBe(true);
    expect(result.message).toContain('demo');
    expect(result.tools).toEqual([{ name: 'ping', description: 'diz oi' }]);
  });

  it('redige segredo na falha do stdio', async () => {
    const file = script(
      'secret.mjs',
      `let buf='';process.stdin.on('data',(c)=>{buf+=c;if(!buf.includes('\\n'))return;const secret=process.env.MCP_TOKEN;process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:1,error:{message:'falhou '+secret}})+'\\n');});`,
    );
    const result = await probeMcp({
      transport: 'stdio',
      command: process.execPath,
      args: [file],
      env: { MCP_TOKEN: 'segredo-mcp-teste' },
      url: '',
      headers: {},
      auth: 'none',
      bearerToken: '',
    });
    expect(result.ok).toBe(false);
    expect(result.message).not.toContain('segredo-mcp-teste');
    expect(result.message).toContain(REDACTED);
    expect(result.tools).toEqual([]);
  });

  it('lista as tools de um servidor HTTP', async () => {
    const server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        const msg = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { id?: number; method?: string };
        if (msg.method === 'notifications/initialized') {
          res.writeHead(202);
          res.end();
          return;
        }
        const result =
          msg.method === 'initialize'
            ? { protocolVersion: '2025-06-18', capabilities: {}, serverInfo: { name: 'http-demo', version: '1' } }
            : { tools: [{ name: 'buscar', description: 'consulta' }] };
        res.writeHead(200, { 'content-type': 'application/json', 'mcp-session-id': 'sessao-1' });
        res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }));
      });
    });
    await listen(server);
    const address = server.address();
    const port = address && typeof address === 'object' ? address.port : 0;
    try {
      const result = await probeMcp({
        transport: 'http',
        command: '',
        args: [],
        env: {},
        url: `http://127.0.0.1:${port}/mcp`,
        headers: { Authorization: 'Bearer segredo-http' },
        auth: 'none',
        bearerToken: '',
      });
      expect(result.ok).toBe(true);
      expect(result.message).toContain('http-demo');
      expect(result.message).not.toContain('segredo-http');
      expect(result.tools).toEqual([{ name: 'buscar', description: 'consulta' }]);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

function listen(server: Server): Promise<void> {
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
}
