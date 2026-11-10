import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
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
    expect(db1.appliedMigrations).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19]);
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
    expect(db.projects.get(db.projects.create({ name: 'C', path: 'C:/repo/c' }).id).groupId).toBeNull();
  });

  it('grupos reúnem projetos; excluir o grupo remove os projetos dele do cadastro', () => {
    const db = memoryDb();
    const group = db.groups.save({ name: 'Contoso' });
    const web = db.projects.create({ name: 'contoso-web', path: 'C:/contoso/web', groupId: group.id });
    const api = db.projects.create({ name: 'contoso-api', path: 'C:/contoso/api', groupId: group.id });
    expect(db.projects.list().map((p) => p.groupId)).toEqual([group.id, group.id]);
    expect(db.groups.save({ id: group.id, name: 'Contoso 2' }).name).toBe('Contoso 2');
    expect(db.projects.update({ id: web.id, groupId: null }).groupId).toBeNull();
    expect(db.projects.update({ id: web.id, name: 'web' }).groupId).toBeNull();
    expect(db.projects.update({ id: api.id, groupId: group.id }).groupId).toBe(group.id);
    expect(() => db.projects.create({ name: 'x', path: 'C:/x', groupId: 'inexistente' })).toThrow(/não encontrado/);
    expect(db.groups.delete(group.id)).toBe(true);
    expect(db.projects.find(api.id)).toBeNull();
    expect(db.projects.get(web.id).name).toBe('web');
    expect(db.groups.delete(group.id)).toBe(false);
  });

  it('agentes: salvar com skills/ferramentas, duplicar e excluir em cascata', async () => {
    const db = memoryDb();
    const skill = db.skills.save({ name: 'Revisão', scope: 'global', contentMd: '# Revisar' });
    const mcp = await db.mcps.save({ name: 'Git', scope: 'global', transport: 'stdio', command: 'npx' });
    const agent = db.agents.save({
      name: 'Dev',
      adapterId: 'codex-cli',
      skillIds: [skill.id],
      mcpIds: [mcp.id],
      toolIds: ['git.diff'],
      limits: { timeoutMs: 60_000, maxRetries: 1, maxOutputBytes: 1_000_000 },
      permissions: { mode: 'workspace_write', requireApprovalForSensitive: true, allowNetwork: false },
    });
    expect(agent.skillIds).toEqual([skill.id]);
    expect(agent.mcpIds).toEqual([mcp.id]);
    expect(agent.toolIds).toEqual(['git.diff']);
    const copy = db.agents.duplicate(agent.id);
    expect(copy.name).toBe('Dev (cópia)');
    expect(copy.skillIds).toEqual([skill.id]);
    expect(copy.mcpIds).toEqual([mcp.id]);
    db.skills.delete(skill.id);
    expect(db.agents.get(agent.id).skillIds).toEqual([]);
    await db.mcps.delete(mcp.id);
    expect(db.agents.get(agent.id).mcpIds).toEqual([]);
  });

  it('skills: atualização e escopo', () => {
    const db = memoryDb();
    const p = db.projects.create({ name: 'P', path: '/tmp/p' });
    const s1 = db.skills.save({ name: 'S', scope: 'global', contentMd: 'texto' });
    const s2 = db.skills.save({ id: s1.id, name: 'S', scope: 'global', contentMd: 'texto novo' });
    const s3 = db.skills.save({ id: s1.id, name: 'S renomeada', scope: 'global', contentMd: 'texto novo' });
    expect(s2.contentMd).toBe('texto novo');
    expect(s3.name).toBe('S renomeada');
    db.skills.save({ name: 'Local', scope: 'project', projectId: p.id });
    expect(db.skills.list(p.id)).toHaveLength(2);
    expect(() => db.skills.save({ name: 'X', scope: 'project', projectId: null })).toThrow();
  });

  it('mcp: grava credenciais só no cofre e separa escopo', async () => {
    const db = memoryDb();
    const project = db.projects.create({ name: 'P', path: '/tmp/mcp' });
    const saved = await db.mcps.save({
      name: 'GitHub',
      scope: 'global',
      transport: 'stdio',
      command: 'npx',
      args: ['-y', 'server'],
      env: { GITHUB_TOKEN: 'segredo-mcp' },
    });
    const raw = JSON.stringify(db.sql.get('SELECT * FROM mcp_servers WHERE id = ?', saved.id));
    expect(raw).not.toContain('segredo-mcp');
    const listed = await db.mcps.list();
    expect(listed[0]?.env.GITHUB_TOKEN).toBe('segredo-mcp');
    const updated = await db.mcps.save({ id: saved.id, name: saved.name, scope: 'global', transport: 'stdio', command: 'node', env: {} });
    expect(updated.command).toBe('node');
    expect(updated.env).toEqual({});
    expect(db.sql.get<{ secret_ref: string | null }>('SELECT secret_ref FROM mcp_servers WHERE id = ?', saved.id)?.secret_ref).toBeNull();
    await db.mcps.save({
      name: 'Remoto',
      scope: 'project',
      projectId: project.id,
      transport: 'http',
      url: 'https://example.com/mcp',
      auth: 'bearer',
      bearerToken: 'segredo-bearer',
      headers: { Authorization: 'Bearer abc' },
    });
    const remote = (await db.mcps.list(project.id)).find((server) => server.name === 'Remoto');
    expect(remote?.auth).toBe('bearer');
    expect(remote?.bearerToken).toBe('segredo-bearer');
    expect(JSON.stringify(db.sql.all('SELECT * FROM mcp_servers'))).not.toContain('segredo-bearer');
    expect(await db.mcps.list(project.id)).toHaveLength(2);
    await expect(db.mcps.save({ name: 'X', scope: 'project', projectId: null, transport: 'stdio', command: 'npx' })).rejects.toThrow();
    expect(await db.mcps.delete(saved.id)).toBe(true);
  });

  it('workflows: salvar substitui o grafo', () => {
    const db = memoryDb();
    const w1 = db.workflows.save({ name: 'W', graph });
    const w2 = db.workflows.save({ id: w1.id, name: 'W renomeado', graph });
    expect(w2.name).toBe('W renomeado');
    expect(w2.graph).toEqual(w1.graph);
    const changed = { ...graph, nodes: graph.nodes.map((n) => (n.id === 'out' ? { ...n, label: 'Fim' } : n)) };
    const w3 = db.workflows.save({ id: w1.id, name: 'W', graph: changed });
    expect(w3.graph.nodes.find((node) => node.id === 'out')?.label).toBe('Fim');
    expect(db.workflows.get(w1.id).graph.nodes.find((node) => node.id === 'out')?.label).toBe('Fim');
  });

  it('execuções: eventos incrementais, nós, aprovações e snapshot do grafo', () => {
    const db = memoryDb();
    const p = db.projects.create({ name: 'P', path: '/tmp/p2' });
    const w = db.workflows.save({ name: 'W', graph });
    const run = db.runs.create({ workflowId: w.id, workflowName: w.name, graph: w.graph, projectId: p.id, taskId: null, input: {} });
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

  it('colunas do board são de cada projeto e começam com as cinco padrão', () => {
    const db = memoryDb();
    const project = db.projects.create({ name: 'P', path: 'C:/board/p' });
    const other = db.projects.create({ name: 'Q', path: 'C:/board/q' });
    const columns = db.columns.list(project.id);
    expect(columns.map((column) => column.name)).toEqual(['Backlog', 'Planejamento', 'Executando', 'Testes', 'Concluída']);
    expect(columns.find((column) => column.name === 'Backlog')).toMatchObject({ backlog: true, icon: 'circle', color: '#8b98a8', statusKey: 'Backlog' });
    expect(columns.find((column) => column.name === 'Executando')).toMatchObject({ backlog: false, icon: 'terminal', color: '#f97316', statusKey: 'Executando' });
    expect(db.columns.list(other.id).map((column) => column.id)).not.toEqual(columns.map((column) => column.id));

    const task = db.tasks.save({ title: 'T', projectId: project.id, status: 'in_progress' });
    expect(task.columnId).toBe(columns.find((column) => column.name === 'Executando')?.id);

    const urgent = db.columns.create(project.id, 'Urgente');
    expect(db.columns.list(project.id).at(-1)?.name).toBe('Urgente');
    expect(() => db.columns.create(project.id, ' urgente ')).toThrow(/Já existe/);

    const parked = db.tasks.save({ id: task.id, title: task.title, columnId: urgent.id, projectId: project.id });
    expect(parked.columnId).toBe(urgent.id);
    expect(parked.status).toBe('in_progress');

    const reviewed = db.tasks.save({ id: task.id, title: task.title, status: 'in_review', columnId: parked.columnId, projectId: project.id });
    expect(reviewed.columnId).toBe(columns.find((column) => column.name === 'Testes')?.id);

    const again = db.tasks.save({ id: task.id, title: task.title, status: 'todo', columnId: urgent.id, projectId: project.id });
    expect(again.columnId).toBe(urgent.id);
    expect(db.columns.delete(urgent.id)).toBe(true);
    const afterDelete = db.tasks.get(task.id);
    expect(afterDelete.columnId).toBe(columns.find((column) => column.name === 'Concluída')?.id);
    expect(afterDelete.status).toBe('done');
    expect(db.columns.list(project.id).some((column) => column.id === urgent.id)).toBe(false);

    const backlog = columns.find((column) => column.name === 'Backlog');
    const planning = columns.find((column) => column.name === 'Planejamento');
    if (!backlog || !planning) throw new Error('colunas padrão ausentes');
    expect(() => db.columns.delete(backlog.id)).toThrow(/Backlog/);
    const moved = [planning.id, backlog.id, ...columns.filter((column) => column.id !== backlog.id && column.id !== planning.id).map((column) => column.id)];
    expect(() => db.columns.reorder(project.id, moved)).toThrow(/primeira posição/);
    const executing = columns.find((column) => column.name === 'Executando');
    if (!executing) throw new Error('coluna Executando ausente');
    const order = [backlog.id, executing.id, planning.id, ...columns.filter((column) => column.id !== backlog.id && column.id !== planning.id && column.id !== executing.id).map((column) => column.id)];
    expect(db.columns.reorder(project.id, order).map((column) => column.name).slice(0, 3)).toEqual(['Backlog', 'Executando', 'Planejamento']);

    const first = db.tasks.save({ title: 'A', projectId: project.id });
    const second = db.tasks.save({ title: 'B', projectId: project.id });
    const third = db.tasks.save({ title: 'C', projectId: project.id });
    expect([first, second, third].map((item) => item.boardPosition)).toEqual([0, 1, 2]);
    expect(db.tasks.save({ id: third.id, title: third.title, projectId: project.id, columnId: backlog.id, boardIndex: 0 }).boardPosition).toBe(0);
    const titles = db.tasks
      .list({ projectId: project.id })
      .filter((item) => item.columnId === backlog.id)
      .sort((a, b) => a.boardPosition - b.boardPosition)
      .map((item) => item.title);
    expect(titles).toEqual(['C', 'A', 'B']);
  });

  it('grava aparência e agente da coluna e mantém o Backlog depois de renomear', () => {
    const db = memoryDb();
    const project = db.projects.create({ name: 'P', path: 'C:/board/settings' });
    const other = db.projects.create({ name: 'Q', path: 'C:/board/settings-q' });
    const columns = db.columns.list(project.id);
    const backlog = columns.find((column) => column.backlog);
    const executing = columns.find((column) => column.name === 'Executando');
    const planning = columns.find((column) => column.name === 'Planejamento');
    if (!backlog || !executing || !planning) throw new Error('colunas padrão ausentes');
    const planningTo = (column: typeof backlog) => ({
      id: column.id,
      name: column.name,
      description: column.description,
      icon: column.icon,
      color: column.color,
      startAgent: column.startAgent,
      agentId: column.agentId,
      model: column.model,
      permissionMode: column.permissionMode,
      handoffContext: column.handoffContext,
      clearStatus: column.clearStatus,
      automations: column.automations,
    });

    const renamed = db.columns.update({
      id: backlog.id,
      name: 'Entrada',
      description: 'Fila inicial',
      icon: 'flag',
      color: '#EC4899',
      startAgent: false,
      agentId: null,
      model: '',
      permissionMode: 'auto',
      handoffContext: true,
      clearStatus: false,
      automations: [],
    });
    expect(renamed).toMatchObject({
      name: 'Entrada',
      description: 'Fila inicial',
      icon: 'flag',
      color: '#ec4899',
      backlog: true,
      statusKey: 'Backlog',
      handoffContext: true,
      clearStatus: false,
    });
    expect(() => db.columns.delete(renamed.id)).toThrow(/Backlog/);
    expect(() => db.columns.update({ ...planningTo(planning), name: 'Backlog' })).toThrow(/Backlog/);
    expect(() => db.columns.create(project.id, 'Backlog')).toThrow(/Backlog/);

    const moved = [executing.id, renamed.id, ...columns.filter((column) => column.id !== renamed.id && column.id !== executing.id).map((column) => column.id)];
    expect(() => db.columns.reorder(project.id, moved)).toThrow(/primeira posição/);

    const agent = db.agents.save({
      name: 'Dev',
      adapterId: 'codex-cli',
      skillIds: [],
      toolIds: [],
      model: 'gpt-test',
      limits: { timeoutMs: 60_000, maxRetries: 0, maxOutputBytes: 1_000_000 },
      permissions: { mode: 'workspace_write', requireApprovalForSensitive: true, allowNetwork: false },
    });
    expect(() => db.columns.update({ ...planningTo(executing), name: 'Fazendo', startAgent: true, agentId: null })).toThrow(/agente/i);
    const saved = db.columns.update({
      ...planningTo(executing),
      name: 'Fazendo',
      description: 'Roda o agente',
      startAgent: true,
      agentId: agent.id,
      model: '',
      permissionMode: 'read_only',
      handoffContext: false,
      clearStatus: false,
    });
    expect(saved).toMatchObject({ name: 'Fazendo', startAgent: true, agentId: agent.id, model: '', permissionMode: 'read_only', statusKey: 'Executando' });

    const parked = db.tasks.save({ title: 'Continua em execução', projectId: project.id, status: 'in_progress' });
    expect(parked.columnId).toBe(executing.id);

    const foreign = db.agents.save({
      name: 'Outro',
      adapterId: 'codex-cli',
      skillIds: [],
      toolIds: [],
      projectId: other.id,
      limits: { timeoutMs: 60_000, maxRetries: 0, maxOutputBytes: 1_000_000 },
      permissions: { mode: 'read_only', requireApprovalForSensitive: true, allowNetwork: false },
    });
    expect(() => db.columns.update({ ...planningTo(saved), agentId: foreign.id })).toThrow(/projeto/);
    expect(() => db.columns.update({ ...planningTo(planning), name: 'Fazendo' })).toThrow(/Já existe/);

    const withMove = db.columns.update({
      ...planningTo(saved),
      automations: [{ id: 'move-1', trigger: 'task_completed', action: 'move_to_column', enabled: true, statusEnabled: true, status: 'success', message: '', title: '', body: '', targetColumnId: planning.id }],
    });
    expect(withMove.automations).toEqual([
      {
        id: 'move-1',
        trigger: 'task_completed',
        action: 'move_to_column',
        enabled: true,
        statusEnabled: true,
        status: 'success',
        message: '',
        title: '',
        body: '',
        targetColumnId: planning.id,
      },
    ]);
    expect(() =>
      db.columns.update({
        ...planningTo(withMove),
        automations: [{ id: 'bad', trigger: 'task_completed', action: 'move_to_column', enabled: true, statusEnabled: true, status: 'error', message: '', title: '', body: '', targetColumnId: withMove.id }],
      }),
    ).toThrow(/mesma coluna/);

    expect(db.agents.delete(agent.id)).toBe(true);
    expect(db.columns.list(project.id).find((column) => column.id === executing.id)?.agentId).toBeNull();
    expect(db.columns.delete(planning.id)).toBe(true);
    expect(db.columns.list(project.id).find((column) => column.id === executing.id)?.automations).toEqual([]);
  });

  it('tarefas: locais, importação externa idempotente e filtros', () => {
    const db = memoryDb();
    const first = db.tasks.save({ title: 'Local 1', labels: ['ui'] });
    const second = db.tasks.save({ title: 'Local 2' });
    expect(first.localNumber).toBe(1);
    expect(second.localNumber).toBe(2);
    const conn = db.integrations.save({ provider: 'linear', name: 'Linear', config: {} }, null);
    const ext = {
      externalId: 'abc',
      key: 'ENG-1',
      title: 'Importada',
      description: 'd',
      state: 'In Progress',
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
    expect(imported[0]).toMatchObject({ title: 'Renomeada', status: 'in_progress', externalKey: 'ENG-1', localNumber: null });
    expect(db.tasks.list({ search: 'local' })).toHaveLength(2);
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

  it('limpar o banco remove projetos, grupos e o que está ligado a eles', async () => {
    const db = memoryDb();
    const group = db.groups.save({ name: 'Contoso' });
    const project = db.projects.create({ name: 'web', path: 'C:/contoso/web', groupId: group.id });
    db.projects.create({ name: 'solo', path: 'C:/solo' });
    db.columns.list(project.id);
    db.tasks.save({ title: 'Do projeto', projectId: project.id });
    const loose = db.tasks.save({ title: 'Sem projeto' });
    const limits = { timeoutMs: 60_000, maxRetries: 1, maxOutputBytes: 1_000_000 };
    const permissions = { mode: 'read_only' as const, requireApprovalForSensitive: true, allowNetwork: false };
    const globalAgent = db.agents.save({ name: 'Global', adapterId: 'codex-cli', limits, permissions });
    db.agents.save({ name: 'Do projeto', adapterId: 'codex-cli', projectId: project.id, limits, permissions });
    const globalSkill = db.skills.save({ name: 'Global', scope: 'global', contentMd: 'g' });
    db.skills.save({ name: 'Do projeto', scope: 'project', projectId: project.id, contentMd: 'p' });
    const globalMcp = await db.mcps.save({ name: 'Global MCP', scope: 'global', transport: 'stdio', command: 'npx' });
    await db.mcps.save({
      name: 'Projeto MCP',
      scope: 'project',
      projectId: project.id,
      transport: 'stdio',
      command: 'node',
      env: { TOKEN: 'nao-fica' },
    });
    const globalWorkflow = db.workflows.save({ name: 'Global', graph });
    const projectWorkflow = db.workflows.save({ name: 'Do projeto', projectId: project.id, graph });
    db.runs.create({
      workflowId: projectWorkflow.id,
      workflowName: projectWorkflow.name,
      graph,
      projectId: project.id,
      taskId: null,
      input: {},
    });
    db.audit.record({ action: 'review.accept', projectId: project.id, target: 'a.ts', outcome: 'ok' });
    const settings = db.settings.getGlobal();
    db.settings.saveGlobal({ ...settings, theme: 'light' });
    const secret = await db.secrets.put('token-que-fica');

    db.clearProjectData();

    expect(db.projects.list()).toEqual([]);
    expect(db.groups.list()).toEqual([]);
    expect(db.tasks.list().map((task) => task.id)).toEqual([loose.id]);
    expect(db.sql.get<{ n: number }>('SELECT COUNT(*) AS n FROM board_columns')?.n).toBe(0);
    expect(db.workflows.list().map((workflow) => workflow.id)).toEqual([globalWorkflow.id]);
    expect(db.agents.list().map((agent) => agent.id)).toEqual([globalAgent.id]);
    expect(db.skills.list().map((skill) => skill.id)).toEqual([globalSkill.id]);
    expect((await db.mcps.list()).map((server) => server.id)).toEqual([globalMcp.id]);
    const secretBlobs = db.sql.all<{ ciphertext: Uint8Array }>('SELECT ciphertext FROM secrets').map((row) => Buffer.from(row.ciphertext).toString('utf8'));
    expect(secretBlobs.join('\n')).not.toContain('acif-oan');
    expect(db.runs.list()).toEqual([]);
    expect(db.audit.list()).toEqual([]);
    expect(db.settings.getGlobal().theme).toBe('light');
    expect(await db.secrets.get(secret)).toBe('token-que-fica');
  });

  it('exporta uma cópia e importa no lugar do banco aberto', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'as-db-'));
    dirs.push(dir);
    const file = path.join(dir, 'agent-studio.db');
    const copy = path.join(dir, 'copia.db');
    const db = AgentStudioDatabase.open({ filename: file, cipher: fakeCipher });
    const project = db.projects.create({ name: 'Origem', path: dir });
    await db.exportTo(copy);
    db.projects.create({ name: 'Depois', path: path.join(dir, 'outro') });
    await expect(db.exportTo(file)).rejects.toThrow(/em uso/);
    await expect(db.replaceWith(file)).rejects.toThrow(/em uso/);
    writeFileSync(path.join(dir, 'vazio.db'), 'isso nao e um sqlite');
    await expect(db.replaceWith(path.join(dir, 'vazio.db'))).rejects.toThrow(/não é um banco/);
    await db.replaceWith(copy);
    expect(db.projects.list().map((item) => item.name)).toEqual(['Origem']);
    expect(db.projects.get(project.id).name).toBe('Origem');
    db.close();

    const opened = AgentStudioDatabase.open({ filename: copy });
    expect(opened.projects.get(project.id).name).toBe('Origem');
    opened.sql.run(`INSERT INTO schema_migrations (version, name, applied_at) VALUES (999, 'future', ?)`, new Date().toISOString());
    opened.close();
    const current = AgentStudioDatabase.open({ filename: file, cipher: fakeCipher });
    await expect(current.replaceWith(copy)).rejects.toThrow(/mais nova/);
    expect(current.projects.get(project.id).name).toBe('Origem');
    current.close();
  });

  it('normaliza estados externos', () => {
    expect(normalizeExternalState('Done')).toBe('done');
    expect(normalizeExternalState('Active')).toBe('in_progress');
    expect(normalizeExternalState('Code Review')).toBe('in_review');
    expect(normalizeExternalState('New')).toBe('todo');
    expect(normalizeExternalState(null)).toBe('todo');
  });
});
