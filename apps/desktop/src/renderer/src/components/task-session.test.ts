import { describe, expect, it } from 'vitest';
import type { RunEvent } from '@agent-studio/contracts';
import { processCommandLine, terminalLines } from './task-session';

function completed(seq: number, payload: Record<string, unknown>): RunEvent {
  return { id: seq, runId: 'run', nodeId: null, seq, type: 'tool.completed', payload, createdAt: '2026-10-27T00:00:00.000Z' };
}

describe('linha do processo', () => {
  it('troca os argumentos de MCP por uma nota curta', () => {
    const args = [
      'codex.js',
      'exec',
      '--cd',
      'D:\\pasta',
      '-c',
      'mcp_servers.agent_studio_railway.enabled=true',
      '-c',
      'mcp_servers.agent_studio_railway.url="https://mcp.railway.com"',
      '-c',
      'mcp_servers.agent_studio_meu-servidor.required=true',
      '-c',
      'model="gpt"',
      '-',
    ];
    const text = processCommandLine('node.exe', args);
    expect(text).toBe('node.exe codex.js exec --cd D:\\pasta -c model="gpt" - · MCP: Railway, Meu Servidor');
    expect(text).not.toContain('mcp.railway.com');
    expect(text).not.toContain('bearer');
    const lines = terminalLines([
      { id: 1, runId: 'run', nodeId: null, seq: 1, type: 'process.started', payload: { command: 'node.exe', args }, createdAt: '2026-10-27T00:00:00.000Z' },
    ]);
    expect(lines[0]?.text).toBe(`$ ${text}`);
  });
});

describe('retorno de ferramenta', () => {
  it('mostra a saída do shell e o texto do MCP', () => {
    const lines = terminalLines([
      completed(1, { tool: 'shell', ok: true, detail: { output: 'ok' } }),
      completed(2, {
        tool: 'agent_studio_railway.whoami',
        detail: { result: { content: [{ type: 'text', text: 'Rener Lemes' }], structured_content: { name: 'Rener Lemes' } } },
      }),
    ]);
    expect(lines.map((line) => line.text)).toEqual(['ok', 'Rener Lemes']);
  });

  it('mostra structured_content e o erro quando não há texto', () => {
    const lines = terminalLines([
      completed(1, { tool: 'agent_studio_railway.whoami', detail: { result: { structured_content: { email: 'a@b.c' } } } }),
      completed(2, { tool: 'agent_studio_railway.whoami', ok: false, detail: { error: { message: 'não autenticado' } } }),
    ]);
    expect(lines.map((line) => line.text)).toEqual(['{\n  "email": "a@b.c"\n}', 'agent_studio_railway.whoami falhou', 'não autenticado']);
  });
});
