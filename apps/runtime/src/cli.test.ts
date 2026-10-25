import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WORKFLOW_TEMPLATES } from '@agent-studio/orchestrator';
import { AgentStudioDatabase } from '@agent-studio/persistence';
import { defaultDbPath, runCli, type CliIo } from './cli';

function captureIo(answers: boolean[] | null = null): CliIo & { lines: string[]; errors: string[] } {
  const lines: string[] = [];
  const errors: string[] = [];
  return {
    lines,
    errors,
    out: (l) => lines.push(l),
    err: (l) => errors.push(l),
    env: process.env,
    ask: answers ? async () => answers.shift() ?? false : null,
  };
}

describe('runtime headless (CLI)', () => {
  let dir: string;
  let dbFile: string;

  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'as-cli-'));
    dbFile = path.join(dir, 'data', 'agent-studio.db');
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

  /** Workflow real com nó de comando (node) e aprovação. */
  function seed(): { projectId: string; workflowId: string } {
    const db = AgentStudioDatabase.open({ filename: dbFile });
    const project = db.projects.create({ name: 'CLI', path: dir });
    const wf = db.workflows.save({
      name: 'Comando + aprovação',
      graph: {
        schemaVersion: 1,
        settings: { maxParallel: 1 },
        nodes: [
          { id: 'in', type: 'task_input', label: 'in', position: { x: 0, y: 0 }, config: {} },
          { id: 'cmd', type: 'command', label: 'cmd', position: { x: 0, y: 0 }, config: { executable: 'node', args: ['-e', 'console.log("ola do comando")'] } },
          { id: 'ok', type: 'approval', label: 'ok', position: { x: 0, y: 0 }, config: { message: 'Aprovar resultado?' } },
          { id: 'out', type: 'output', label: 'out', position: { x: 0, y: 0 }, config: {} },
        ],
        edges: [
          { id: 'e1', source: 'in', target: 'cmd', sourceHandle: null },
          { id: 'e2', source: 'cmd', target: 'ok', sourceHandle: null },
          { id: 'e3', source: 'ok', target: 'out', sourceHandle: null },
        ],
      },
    });
    db.close();
    return { projectId: project.id, workflowId: wf.id };
  }

  it('mostra ajuda e recusa comando desconhecido', async () => {
    const io = captureIo();
    expect(await runCli(['--help'], io)).toBe(0);
    expect(io.lines.join('\n')).toContain('Uso: agent-studio-runtime');
    expect(await runCli(['inexistente', '--db', dbFile], captureIo())).toBe(1);
  });

  it('valida arquivo de workflow exportado', async () => {
    const file = path.join(dir, 'wf.json');
    const { agentTemplates: _a, ...exported } = WORKFLOW_TEMPLATES['implement-review-approve']!;
    writeFileSync(file, JSON.stringify(exported));
    const io = captureIo();
    expect(await runCli(['validate', file], io)).toBe(1);
    expect(io.lines.join('\n')).toMatch(/agente/i);
  });

  it('executa workflow real com aprovação interativa e registra no banco', async () => {
    const { projectId, workflowId } = seed();
    const io = captureIo([true]);
    const code = await runCli(['run', '--db', dbFile, '--workflow', workflowId, '--project', projectId], io);
    expect(io.errors).toEqual([]);
    expect(code).toBe(0);
    const out = io.lines.join('\n');
    expect(out).toContain('ola do comando');
    expect(out).toContain('approval.resolved');
    expect(out).toMatch(/finalizada: SUCCEEDED/);

    const list = captureIo();
    expect(await runCli(['runs', '--db', dbFile, '--json'], list)).toBe(0);
    expect(JSON.parse(list.lines.join('\n'))[0].status).toBe('SUCCEEDED');
  });

  it('rejeita aprovações sem terminal interativo', async () => {
    const { projectId, workflowId } = seed();
    const io = captureIo(null);
    const code = await runCli(['run', '--db', dbFile, '--workflow', workflowId, '--project', projectId], io);
    expect(code).toBe(1);
    expect(io.errors.join('\n')).toMatch(/rejeitada automaticamente/);
    expect(io.lines.join('\n')).toMatch(/finalizada: FAILED/);
  });

  it('caminho padrão do banco segue o userData do Electron', () => {
    expect(defaultDbPath({ APPDATA: 'C:\\Users\\x\\AppData\\Roaming' }, 'win32')).toBe(path.join('C:\\Users\\x\\AppData\\Roaming', 'Agent Studio', 'agent-studio.db'));
    expect(defaultDbPath({ XDG_CONFIG_HOME: '/home/x/.config' }, 'linux')).toBe(path.join('/home/x/.config', 'Agent Studio', 'agent-studio.db'));
  });
});
