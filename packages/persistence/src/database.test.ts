import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AgentStudioDatabase } from './database';
import { normalizeExternalState } from './repositories/tasks';
import type { SecretCipher } from './repositories/secrets';
import type { WorkflowGraph } from '@agent-studio/contracts';

const graph: WorkflowGraph = {
  schemaVersion: 1,
  nodes: [
    { id: 'in', type: 'task_input', label: 'Entrada', position: { x: 0, y: 0 }, config: {} },
    { id: 'out', type: 'output', label: 'Saída', position: { x: 200, y: 0 }, config: {} },
  ],
  edges: [{ id: 'e1', source: 'in', target: 'out', sourceHandle: null }],
  settings: { maxParallel: 4 },
};

const reverse = (s: string): string => s.split('').reverse().join('');
const fakeCipher: SecretCipher = {
  isAvailable: async () => true,
  encrypt: async (p) => Buffer.from(reverse(p), 'utf8'),
  decrypt: async (c) => ({ plain: reverse(Buffer.from(c).toString('utf8')), shouldReEncrypt: false }),
};

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function memoryDb(cipher: SecretCipher | null = fakeCipher) {
  return AgentStudioDatabase.open({ filename: ':memory:', cipher });
}

describe('AgentStudioDatabase', () => {
  it('aplica migrations, habilita chaves estrangeiras e persiste em arquivo', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'as-db-'));
    dirs.push(dir);
    const file = path.join(dir, 'data', 'agent-studio.db');
    const db1 = AgentStudioDatabase.open({ filename: file });
    expect(db1.appliedMigrations).toEqual([1, 2]);
    expect(db1.foreignKeysEnabled()).toBe(true);
    const p = db1.projects.create({ name: 'Demo', path: dir });
    const settings = db1.settings.getGlobal();
    db1.settings.saveGlobal({ ...settings, theme: 'light' });
    db1.close();

    const db2 = AgentStudioDatabase.open({ filename: file });
    expect(db2.appliedMigrations).toEqual([]);
    expect(db2.projects.get(p.id).name).toBe('Demo');
    expect(db2.settings.getGlobal().theme).toBe('light');
    db2.close();
  });

  it('projetos: CRUD, caminho único e configurações', () => {
    const db = memoryDb();
    const p = db.projects.create({ name: 'A', path: 'C:/repo/a' });
    expect(() => db.projects.create({ name: 'B', path: 'C:/repo/a' })).toThrow(/Já existe/);
    expect(db.projects.update({ id: p.id, name: 'A2' }).name).toBe('A2');
    const s = db.projects.saveSettings(p.id, { schemaVersion: 1, security: { allowCommandNodes: false }, defaultWorkflowId: null });
    expect(db.projects.getSettings(p.id)).toEqual(s);
    expect(db.projects.delete(p.id)).toBe(true);
    expect(db.projects.list()).toEqual([]);
  });

  it('agentes: salvar com skills/ferramentas, duplicar e excluir em cascata', () => {
    const db = memoryDb();
    const skill = db.skills.save({ name: 'Revisão', scope: 'global', contentMd: '# Revisar' });
    const agent = db.agents.save({
      name: 'Dev',
      adapterId: 'codex-cli',
      skillIds: [skill.id],
      toolIds: ['git.diff'],
      limits: { timeoutMs: 60_000, maxRetries: 1, maxOutputBytes: 1_000_000 },
      permissions: { mode: 'workspace_write', requireApprovalForSensitive: true, allowNetwork: false },
    });
    expect(agent.skillIds).toEqual([skill.id]);
    expect(agent.toolIds).toEqual(['git.diff']);
    const copy = db.agents.duplicate(agent.id);
    expect(copy.name).toBe('Dev (cópia)');
    expect(copy.skillIds).toEqual([skill.id]);
    db.skills.delete(skill.id);
    expect(db.agents.get(agent.id).skillIds).toEqual([]);
  });

  it('skills: versionamento e escopo', () => {
    const db = memoryDb();
    const p = db.projects.create({ name: 'P', path: '/tmp/p' });
    const s1 = db.skills.save({ name: 'S', scope: 'global', contentMd: 'v1' });
    const s2 = db.skills.save({ id: s1.id, name: 'S', scope: 'global', contentMd: 'v2' });
    const s3 = db.skills.save({ id: s1.id, name: 'S renomeada', scope: 'global', contentMd: 'v2' });
    expect([s1.version, s2.version, s3.version]).toEqual([1, 2, 2]);
    expect(db.skills.versions(s1.id).map((v) => v.contentMd)).toEqual(['v2', 'v1']);
    db.skills.save({ name: 'Local', scope: 'project', projectId: p.id });
    expect(db.skills.list(p.id)).toHaveLength(2);
    expect(() => db.skills.save({ name: 'X', scope: 'project', projectId: null })).toThrow();
  });

  it('workflows: novas versões imutáveis quando o grafo muda', () => {
    const db = memoryDb();
    const w1 = db.workflows.save({ name: 'W', graph });
    const w2 = db.workflows.save({ id: w1.id, name: 'W renomeado', graph });
    expect(w2.currentVersion).toBe(1);
    const changed = { ...graph, nodes: graph.nodes.map((n) => (n.id === 'out' ? { ...n, label: 'Fim' } : n)) };
    const w3 = db.workflows.save({ id: w1.id, name: 'W', graph: changed });
    expect(w3.currentVersion).toBe(2);
    expect(db.workflows.get(w1.id, 1).graph.nodes[1]?.label).toBe('Saída');
    expect(db.workflows.versions(w1.id).map((v) => v.version)).toEqual([2, 1]);
  });

  it('execuções: eventos incrementais, nós, aprovações e snapshot do grafo', () => {
    const db = memoryDb();
    const p = db.projects.create({ name: 'P', path: '/tmp/p2' });
    const w = db.workflows.save({ name: 'W', graph });
    const run = db.runs.create({ workflowId: w.id, workflowName: w.name, workflowVersion: 1, graph: w.graph, projectId: p.id, taskId: null, input: {} });
    expect(run.status).toBe('PENDING');
    db.runs.setStatus(run.id, 'RUNNING', { startedAt: 'x' });
    const e1 = db.runs.appendEvent(run.id, null, 'run.status_changed', { to: 'RUNNING' });
    const e2 = db.runs.appendEvent(run.id, 'in', 'node.status_changed', { status: 'RUNNING' });
    expect([e1.seq, e2.seq]).toEqual([1, 2]);
    expect(db.runs.events(run.id, 1).map((e) => e.type)).toEqual(['node.status_changed']);
    const snap = { status: 'RUNNING' as const, attempt: 1, output: null, error: null, exitCode: null, startedAt: 'a', finishedAt: null };
    db.runs.saveNode(run.id, 'in', 'task_input', snap);
    db.runs.saveNode(run.id, 'in', 'task_input', { ...snap, status: 'SUCCEEDED', output: { ok: true } });
    expect(db.runs.nodeRuns(run.id)).toHaveLength(1);
    expect(db.runs.latestNodeSnapshots(run.id).in?.output).toEqual({ ok: true });
    const approvalId = db.runs.createApproval({ runId: run.id, nodeId: 'in', kind: 'workflow_node', message: 'ok?', details: {} });
    expect(db.runs.pendingApprovals()).toHaveLength(1);
    expect(db.runs.resolveApproval(approvalId, 'approved', null).status).toBe('approved');
    expect(db.runs.listActive().map((r) => r.id)).toEqual([run.id]);
    // A versão usada na execução não pode ser apagada sem apagar a execução (FK composta).
    expect(db.runs.get(run.id).graph).toEqual(graph);
  });

  it('tarefas: locais, importação externa idempotente e filtros', () => {
    const db = memoryDb();
    db.tasks.save({ title: 'Local 1', labels: ['ui'] });
    const conn = db.integrations.save({ provider: 'linear', name: 'Linear', config: {} }, null);
    const ext = {
      externalId: 'abc',
      key: 'ENG-1',
      title: 'Importada',
      description: 'd',
      state: 'In Progress',
      priority: 'High',
      assignee: 'Ana',
      labels: ['bug'],
      projectExternalId: null,
      acceptanceCriteria: '',
      url: 'https://linear.app/x/issue/ENG-1',
      updatedAt: null,
    };
    expect(db.tasks.upsertExternal(conn.id, 'linear', ext, {}, null)).toBe('imported');
    expect(db.tasks.upsertExternal(conn.id, 'linear', { ...ext, title: 'Renomeada' }, {}, null)).toBe('updated');
    const imported = db.tasks.list({ source: 'linear' });
    expect(imported).toHaveLength(1);
    expect(imported[0]).toMatchObject({ title: 'Renomeada', status: 'in_progress', externalKey: 'ENG-1' });
    expect(db.tasks.list({ search: 'local' })).toHaveLength(1);
    expect(db.tasks.list({ search: '%' })).toHaveLength(0);
  });

  it('segredos: somente texto cifrado é gravado; recusa sem cifra disponível', async () => {
    const db = memoryDb();
    const ref = await db.secrets.put('token-super-secreto');
    const raw = db.sql.get<{ ciphertext: Uint8Array }>('SELECT ciphertext FROM secrets WHERE ref = ?', ref)!;
    expect(Buffer.from(raw.ciphertext).toString('utf8')).not.toContain('token-super-secreto');
    expect(await db.secrets.get(ref)).toBe('token-super-secreto');
    expect(await db.secrets.get('inexistente')).toBeNull();
    const noCipher = memoryDb(null);
    expect(await noCipher.secrets.isAvailable()).toBe(false);
    await expect(noCipher.secrets.put('x')).rejects.toThrow(/indisponível/);
    const unavailable = memoryDb({ ...fakeCipher, isAvailable: async () => false });
    await expect(unavailable.secrets.put('x')).rejects.toThrow(/indisponível/);
  });

  it('segredos: recifra quando o SO sinaliza rotação de chave', async () => {
    let keyVersion = 1;
    const rotating: SecretCipher = {
      isAvailable: async () => true,
      encrypt: async (p) => Buffer.from(`v${keyVersion}:${reverse(p)}`, 'utf8'),
      decrypt: async (c) => {
        const [version, body] = Buffer.from(c).toString('utf8').split(':') as [string, string];
        return { plain: reverse(body), shouldReEncrypt: version !== `v${keyVersion}` };
      },
    };
    const db = memoryDb(rotating);
    const ref = await db.secrets.put('segredo');
    const stored = (): string =>
      Buffer.from(db.sql.get<{ ciphertext: Uint8Array }>('SELECT ciphertext FROM secrets WHERE ref = ?', ref)!.ciphertext).toString('utf8');
    expect(stored().startsWith('v1:')).toBe(true);
    keyVersion = 2;
    expect(await db.secrets.get(ref)).toBe('segredo');
    expect(stored().startsWith('v2:')).toBe(true);
  });

  it('normaliza estados externos', () => {
    expect(normalizeExternalState('Done')).toBe('done');
    expect(normalizeExternalState('Active')).toBe('in_progress');
    expect(normalizeExternalState('Code Review')).toBe('in_review');
    expect(normalizeExternalState('New')).toBe('todo');
    expect(normalizeExternalState(null)).toBe('todo');
  });
});
