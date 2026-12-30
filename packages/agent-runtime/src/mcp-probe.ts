import { spawn, type ChildProcess } from 'node:child_process';
import os from 'node:os';
import type { McpTestInput, McpTestResult, McpToolInfo } from '@bonsai-agent-studio/contracts';
import { toSpawnTarget } from './executables';
import { killProcessTree } from './process-supervisor';
import { buildChildEnv, SecretRedactor } from './redact';

/**
 * Testa um servidor MCP com o handshake `initialize` e, em seguida, `tools/list`.
 * stdio e Streamable HTTP: https://modelcontextprotocol.io/specification/2025-06-18/basic/transports
 * Ciclo de vida: https://modelcontextprotocol.io/specification/2025-06-18/basic/lifecycle
 * O HTTP+SSE de 2024-11-05 entra só se o POST de initialize responder 404 ou 405.
 */
const PROTOCOL_VERSION = '2025-06-18';
const ACCEPTED_VERSIONS = new Set(['2024-11-05', '2025-03-26', '2025-06-18']);
const DEFAULT_TIMEOUT_MS = 20_000;
const MAX_TOOLS = 100;
const MAX_TEXT = 400;

interface RpcMessage {
  id?: number | string | null;
  method?: string;
  result?: unknown;
  error?: { message?: unknown };
}

interface Found {
  serverName: string;
  tools: McpToolInfo[];
  toolsNote: string | null;
}

export async function probeMcp(input: McpTestInput, options?: { timeoutMs?: number }): Promise<McpTestResult> {
  const redactor = new SecretRedactor();
  for (const value of [...Object.values(input.env), ...Object.values(input.headers)]) {
    redactor.addSecret(value);
    const bearer = /^Bearer\s+(\S+)/i.exec(value);
    if (bearer?.[1]) redactor.addSecret(bearer[1]);
  }
  if (input.bearerToken) redactor.addSecret(input.bearerToken);
  const deadline = Date.now() + (options?.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  try {
    const found =
      input.transport === 'stdio'
        ? await probeStdio(input, deadline)
        : input.transport === 'sse'
          ? await probeSse(input, deadline)
          : await probeHttp(input, deadline);
    return {
      ok: true,
      message: found.toolsNote ? `Conectado a ${found.serverName}. ${found.toolsNote}` : `Conectado a ${found.serverName}.`,
      tools: found.tools,
    };
  } catch (err) {
    return { ok: false, message: clip(redactor.redact(err instanceof Error ? err.message : String(err))), tools: [] };
  }
}

async function probeStdio(input: McpTestInput, deadline: number): Promise<Found> {
  const env = buildChildEnv(process.env, Object.keys(input.env), input.env);
  const target = toSpawnTarget(input.command.trim(), env);
  const child = spawn(target.command, [...target.prefixArgs, ...input.args], {
    cwd: os.tmpdir(),
    env,
    shell: false,
    windowsHide: true,
    detached: process.platform !== 'win32',
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const session = new RpcSession();
  let stderr = '';
  let bytes = 0;
  child.stderr?.on('data', (chunk: Buffer) => {
    if (stderr.length < 2000) stderr += chunk.toString('utf8');
  });
  child.stdout?.on('data', (chunk: Buffer) => {
    bytes += chunk.length;
    if (bytes > 1_000_000) {
      killProcessTree(child);
      return;
    }
    session.pushText(chunk.toString('utf8'), (message) => {
      if (typeof message.method === 'string' && message.id !== undefined && message.id !== null) {
        writeLine(child, { jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'Method not found' } });
      }
    });
  });
  let failed = false;
  const fail = (error: Error) => {
    if (failed) return;
    failed = true;
    session.rejectAll(error);
  };
  child.once('error', (err) => fail(err));
  child.once('exit', () => fail(new Error(stderr.trim() ? `O processo encerrou antes de responder. ${stderr.trim()}` : 'O processo encerrou antes de responder.')));
  try {
    writeLine(child, { jsonrpc: '2.0', id: 1, method: 'initialize', params: initParams() });
    const init = await session.wait(1, deadline);
    const serverName = serverNameFrom(init);
    writeLine(child, { jsonrpc: '2.0', method: 'notifications/initialized' });
    const tools = await collectTools(async (id, params) => {
      writeLine(child, { jsonrpc: '2.0', id, method: 'tools/list', params });
      return session.wait(id, deadline);
    }).catch((err: unknown) => ({ tools: [], toolsNote: err instanceof Error ? err.message : 'Não foi possível listar as tools.' }));
    return { serverName, ...tools };
  } finally {
    child.stdin?.end();
    killProcessTree(child);
  }
}

async function probeHttp(input: McpTestInput, deadline: number): Promise<Found> {
  const url = input.url.trim();
  assertHttpUrl(url);
  const headers = safeHeaders(input.headers);
  const first = await postJson(url, { jsonrpc: '2.0', id: 1, method: 'initialize', params: initParams() }, headers, null, null, deadline);
  if (first.status < 200 || first.status >= 300) throw new Error(httpFailure(first.status, first.body));
  const init = first.messages.find((message) => message.id === 1);
  if (!init) throw new Error('A resposta não é uma inicialização MCP.');
  const serverName = serverNameFrom(init);
  const version = protocolVersion(init);
  await postJson(url, { jsonrpc: '2.0', method: 'notifications/initialized' }, headers, first.sessionId, version, deadline);
  const tools = await collectTools(async (id, params) => {
    const response = await postJson(url, { jsonrpc: '2.0', id, method: 'tools/list', params }, headers, first.sessionId, version, deadline);
    if (response.status < 200 || response.status >= 300) throw new Error(httpFailure(response.status, response.body));
    const message = response.messages.find((item) => item.id === id);
    if (!message) throw new Error('O servidor não respondeu à lista de tools.');
    return message;
  }).catch((err: unknown) => ({ tools: [], toolsNote: err instanceof Error ? err.message : 'Não foi possível listar as tools.' }));
  return { serverName, ...tools };
}

/** Transporte HTTP+SSE de 2024-11-05: https://modelcontextprotocol.io/specification/2024-11-05/basic/transports */
async function probeSse(input: McpTestInput, deadline: number): Promise<Found> {
  const url = input.url.trim();
  assertHttpUrl(url);
  return probeLegacySse(url, safeHeaders(input.headers), deadline);
}

/** O GET abre o fluxo e o primeiro evento `endpoint` diz para onde postar. */
async function probeLegacySse(url: string, headers: Record<string, string>, deadline: number): Promise<Found> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(1, deadline - Date.now()));
  let response: Response;
  try {
    response = await fetch(url, {
      method: 'GET',
      headers: { ...headers, accept: 'text/event-stream' },
      redirect: 'manual',
      signal: controller.signal,
    });
  } catch (err) {
    clearTimeout(timer);
    throw new Error(fetchError(err));
  }
  if (response.status >= 300 && response.status < 400) {
    clearTimeout(timer);
    throw new Error('O servidor redirecionou a requisição.');
  }
  if (!response.ok || !response.body) {
    clearTimeout(timer);
    throw new Error(httpFailure(response.status, ''));
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const session = new RpcSession();
  let endpoint = '';
  let buffer = '';
  const pump = (async () => {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      buffer += decoder.decode(chunk.value, { stream: true });
      const drained = drainSse(buffer);
      buffer = drained.rest;
      for (const event of drained.events) {
        if (!endpoint && event.data.trim() && (event.event === 'endpoint' || event.event === '')) {
          const data = event.data.trim();
          if (data.startsWith('/') || /^https?:\/\//i.test(data)) endpoint = data;
        }
        const message = parseRpc(event.data);
        if (message) session.accept(message);
      }
    }
  })().catch((err: unknown) => session.rejectAll(err instanceof Error ? err : new Error('A conexão foi interrompida.')));
  try {
    const postUrl = await waitEndpoint();
    const posted = await postJson(postUrl, { jsonrpc: '2.0', id: 1, method: 'initialize', params: initParams() }, headers, null, null, deadline);
    const init = posted.messages.find((message) => message.id === 1) ?? (await session.wait(1, deadline));
    const serverName = serverNameFrom(init);
    const version = protocolVersion(init);
    await postJson(postUrl, { jsonrpc: '2.0', method: 'notifications/initialized' }, headers, null, version, deadline);
    const tools = await collectTools(async (id, params) => {
      const reply = await postJson(postUrl, { jsonrpc: '2.0', id, method: 'tools/list', params }, headers, null, version, deadline);
      return reply.messages.find((message) => message.id === id) ?? session.wait(id, deadline);
    });
    return { serverName, ...tools };
  } finally {
    clearTimeout(timer);
    await reader.cancel().catch(() => undefined);
    void pump;
  }

  function waitEndpoint(): Promise<string> {
    return new Promise((resolve, reject) => {
      const check = () => {
        if (endpoint) {
          try {
            const resolved = new URL(endpoint, url).toString();
            if (new URL(resolved).origin !== new URL(url).origin) reject(new Error('O servidor indicou um endereço de outro domínio.'));
            else resolve(resolved);
          } catch {
            reject(new Error('O servidor indicou um endereço inválido.'));
          }
          return;
        }
        if (Date.now() >= deadline) {
          reject(new Error('O servidor não respondeu a tempo.'));
          return;
        }
        setTimeout(check, 30);
      };
      check();
    });
  }
}

async function collectTools(call: (id: number, params: Record<string, string>) => Promise<RpcMessage>): Promise<Pick<Found, 'tools' | 'toolsNote'>> {
  const tools: McpToolInfo[] = [];
  let cursor = '';
  let id = 2;
  for (let page = 0; page < 20 && tools.length < MAX_TOOLS; page += 1) {
    const params: Record<string, string> = {};
    if (cursor) params.cursor = cursor;
    const message = await call(id, params);
    id += 1;
    if (message.error) {
      const text = typeof message.error.message === 'string' ? message.error.message : 'Não foi possível listar as tools.';
      if (page === 0) return { tools: [], toolsNote: clip(text) };
      break;
    }
    const result = asRecord(message.result);
    for (const tool of toolsFrom(result)) {
      if (tools.length < MAX_TOOLS) tools.push(tool);
    }
    const next = result?.nextCursor;
    if (typeof next !== 'string' || !next || next === cursor) break;
    cursor = next;
  }
  return { tools, toolsNote: null };
}

class RpcSession {
  private buffer = '';
  private readonly inbox: RpcMessage[] = [];
  private readonly waiters: { id: number; resolve: (message: RpcMessage) => void; reject: (error: Error) => void }[] = [];

  accept(message: RpcMessage): void {
    this.deliver(message);
  }

  pushText(chunk: string, onRequest: (message: RpcMessage) => void): void {
    this.buffer += chunk;
    let nl = this.buffer.indexOf('\n');
    while (nl >= 0) {
      const line = this.buffer.slice(0, nl).replace(/\r$/, '').trim();
      this.buffer = this.buffer.slice(nl + 1);
      nl = this.buffer.indexOf('\n');
      const message = line ? parseRpc(line) : null;
      if (!message) continue;
      if (typeof message.method === 'string' && message.id !== undefined && message.id !== null) onRequest(message);
      else this.deliver(message);
    }
  }

  wait(id: number, deadline: number): Promise<RpcMessage> {
    const existing = this.inbox.find((message) => message.id === id && (message.result !== undefined || message.error));
    if (existing) return Promise.resolve(existing);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.remove(id);
        reject(new Error('O servidor não respondeu a tempo.'));
      }, Math.max(1, deadline - Date.now()));
      this.waiters.push({
        id,
        resolve: (message) => {
          clearTimeout(timer);
          resolve(message);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });
    });
  }

  rejectAll(error: Error): void {
    const pending = this.waiters.splice(0);
    for (const waiter of pending) waiter.reject(error);
  }

  private deliver(message: RpcMessage): void {
    this.inbox.push(message);
    const index = this.waiters.findIndex((waiter) => waiter.id === message.id && (message.result !== undefined || message.error));
    const waiter = index >= 0 ? this.waiters.splice(index, 1)[0] : undefined;
    waiter?.resolve(message);
  }

  private remove(id: number): void {
    const index = this.waiters.findIndex((waiter) => waiter.id === id);
    if (index >= 0) this.waiters.splice(index, 1);
  }
}

function initParams() {
  return { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: 'Bonsai Agent Studio', version: '0.1.0' } };
}

function serverNameFrom(message: RpcMessage): string {
  if (message.error) {
    const text = typeof message.error.message === 'string' ? message.error.message : 'O servidor recusou a inicialização.';
    throw new Error(text);
  }
  const result = asRecord(message.result);
  const version = result?.protocolVersion;
  if (typeof version !== 'string' || !ACCEPTED_VERSIONS.has(version)) throw new Error('A resposta não é uma inicialização MCP.');
  const info = asRecord(result?.serverInfo);
  const name = typeof info?.name === 'string' ? info.name.trim() : '';
  if (!name) throw new Error('A resposta não é uma inicialização MCP.');
  return name.slice(0, 200);
}

function protocolVersion(message: RpcMessage): string {
  const version = asRecord(message.result)?.protocolVersion;
  return typeof version === 'string' && ACCEPTED_VERSIONS.has(version) ? version : PROTOCOL_VERSION;
}

function toolsFrom(result: Record<string, unknown> | null): McpToolInfo[] {
  const list = result?.tools;
  if (!Array.isArray(list)) return [];
  const tools: McpToolInfo[] = [];
  for (const item of list) {
    const tool = asRecord(item);
    const name = typeof tool?.name === 'string' ? tool.name.trim() : '';
    if (!name) continue;
    const description = typeof tool?.description === 'string' ? tool.description.trim() : '';
    tools.push({ name: name.slice(0, 200), description: description.slice(0, 2000) });
  }
  return tools;
}

interface HttpReply {
  status: number;
  sessionId: string | null;
  messages: RpcMessage[];
  body: string;
}

async function postJson(
  url: string,
  body: unknown,
  headers: Record<string, string>,
  sessionId: string | null,
  protocolVersionHeader: string | null,
  deadline: number,
): Promise<HttpReply> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(1, deadline - Date.now()));
  const requestHeaders: Record<string, string> = {
    ...headers,
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
  };
  if (sessionId && /^[\x21-\x7E]+$/.test(sessionId)) requestHeaders['mcp-session-id'] = sessionId;
  if (protocolVersionHeader) requestHeaders['mcp-protocol-version'] = protocolVersionHeader;
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: requestHeaders,
      body: JSON.stringify(body),
      redirect: 'manual',
      signal: controller.signal,
    });
    if (response.status >= 300 && response.status < 400) throw new Error('O servidor redirecionou a requisição.');
    const text = await readLimited(response, 256 * 1024);
    return {
      status: response.status,
      sessionId: response.headers.get('mcp-session-id'),
      messages: messagesFrom(response.headers.get('content-type') ?? '', text),
      body: text,
    };
  } catch (err) {
    if (err instanceof Error && err.message.startsWith('O servidor')) throw err;
    throw new Error(fetchError(err));
  } finally {
    clearTimeout(timer);
  }
}

function messagesFrom(contentType: string, text: string): RpcMessage[] {
  if (!text.trim()) return [];
  if (contentType.includes('text/event-stream')) {
    const messages: RpcMessage[] = [];
    for (const event of drainSse(`${text}\n\n`).events) {
      const message = parseRpc(event.data);
      if (message) messages.push(message);
    }
    return messages;
  }
  const message = parseRpc(text);
  return message ? [message] : [];
}

function drainSse(buffer: string): { events: { event: string; data: string }[]; rest: string } {
  const events: { event: string; data: string }[] = [];
  const parts = buffer.split(/\r?\n\r?\n/);
  const rest = parts.pop() ?? '';
  for (const part of parts) {
    if (!part.trim()) continue;
    let event = '';
    const data: string[] = [];
    for (const line of part.split(/\r?\n/)) {
      if (line.startsWith('event:')) event = line.slice(6).trim();
      else if (line.startsWith('data:')) data.push(line.slice(5).trim());
    }
    if (data.length > 0) events.push({ event, data: data.join('\n') });
  }
  return { events, rest };
}

async function readLimited(response: Response, max: number): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return '';
  const decoder = new TextDecoder();
  let text = '';
  while (text.length < max) {
    const chunk = await reader.read();
    if (chunk.done) break;
    text += decoder.decode(chunk.value, { stream: true });
  }
  await reader.cancel().catch(() => undefined);
  return text.slice(0, max);
}

function safeHeaders(headers: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    if (/[\r\n]/.test(key) || /[\r\n]/.test(value)) throw new Error('Cabeçalho inválido.');
    out[key.toLowerCase()] = value;
  }
  return out;
}

function assertHttpUrl(url: string): void {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error('Informe uma URL http ou https.');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error('Informe uma URL http ou https.');
}

function writeLine(child: ChildProcess, body: unknown): void {
  child.stdin?.write(`${JSON.stringify(body)}\n`);
}

function parseRpc(text: string): RpcMessage | null {
  try {
    const value = JSON.parse(text) as unknown;
    return asRecord(value) ? (value as RpcMessage) : null;
  } catch {
    return null;
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function httpFailure(status: number, body: string): string {
  const detail = body.trim().slice(0, 180);
  return detail ? `O servidor respondeu HTTP ${status}. ${detail}` : `O servidor respondeu HTTP ${status}.`;
}

function fetchError(err: unknown): string {
  if (err instanceof Error && err.name === 'AbortError') return 'O servidor não respondeu a tempo.';
  return err instanceof Error ? err.message : 'Não foi possível conectar.';
}

function clip(text: string): string {
  const trimmed = text.replace(/\s+/g, ' ').trim();
  return trimmed.length > MAX_TEXT ? `${trimmed.slice(0, MAX_TEXT)}…` : trimmed;
}
