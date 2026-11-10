import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { AgentStudioDatabase, type SecretCipher } from '@agent-studio/persistence';
import { FAKE_CODEX_SCRIPT, envWithPath, installFakeCli } from '@agent-studio/testing';
import type { RunEvent, RunStatus, WorkflowGraph } from '@agent-studio/contracts';
import { RuntimeService } from './runtime-service';
import { installTemplate, WORKFLOW_TEMPLATES, SKILL_TEMPLATES, AGENT_TEMPLATES } from './seed';
import { TaskSyncService } from './task-sync';
import { acceptFile, changedFiles, fileDiff, findRepositories, rejectFile } from './git';
import type { FetchLike } from '@agent-studio/integrations';

const tmp = mkdtempSync(path.join(os.tmpdir(), 'as-orch-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
const bin = path.join(tmp, 'bin');
installFakeCli(bin, 'codex', FAKE_CODEX_SCRIPT);
const baseEnv = envWithPath(bin);

const cipher: SecretCipher = {
  isAvailable: async () => true,
  encrypt: async (p) => Buffer.from(p, 'utf8').map((b) => b ^ 0x5a),
  decrypt: async (c) => ({ plain: Buffer.from(Buffer.from(c).map((b) => b ^ 0x5a)).toString('utf8'), shouldReEncrypt: false }),
};

let counter = 0;
function setup() {
  const projectDir = path.join(tmp, `proj-${++counter}`);
  execFileSync('git', ['init', '-q', projectDir]);
  execFileSync('git', ['-C', projectDir, 'config', 'user.email', 't@t']);
  execFileSync('git', ['-C', projectDir, 'config', 'user.name', 't']);
  writeFileSync(path.join(projectDir, 'README.md'), '# teste\n');
  execFileSync('git', ['-C', projectDir, 'add', '.']);
  execFileSync('git', ['-C', projectDir, 'commit', '-q', '-m', 'init']);
  const db = AgentStudioDatabase.open({ filename: ':memory:', cipher });
  const events: RunEvent[] = [];
  const service = new RuntimeService({ db, baseEnv, onEvent: (e) => events.push(e) });
  const project = db.projects.create({ name: `P${counter}`, path: projectDir });
  return { db, service, project, events, projectDir };
}

async function waitFor(db: AgentStudioDatabase, runId: string, pred: (s: RunStatus) => boolean, timeoutMs = 20_000): Promise<RunStatus> {
  const t0 = Date.now();
  for (;;) {
    const s = db.runs.get(runId).status;
    if (pred(s)) return s;
    if (Date.now() - t0 > timeoutMs) throw new Error(`Timeout aguardando execução (status atual ${s})`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

describe('RuntimeService (ponta a ponta com dublê do Codex)', () => {
  it('executa implementar → revisar → aprovação → saída, com eventos e arquivos alterados', async () => {
    const { db, service, project, events, projectDir } = setup();
    const { id: workflowId } = installTemplate(db, 'workflow', 'implement-review-approve');
    const task = db.tasks.save({ title: 'Criar arquivo', description: 'TAREFA: criar WRITE_FILE:feito.txt' });
    const run = service.startRun({ workflowId, projectId: project.id, taskId: task.id });

    await waitFor(db, run.id, (s) => s === 'WAITING_APPROVAL' || s === 'FAILED');
    expect(db.runs.get(run.id).status).toBe('WAITING_APPROVAL');
    expect(existsSync(path.join(projectDir, 'feito.txt'))).toBe(true);
    const [approval] = db.runs.pendingApprovals();
    expect(approval?.nodeId).toBe('approve');

    const diff = await changedFiles(service.supervisor, projectDir);
    expect(diff.files).toEqual([{ path: 'feito.txt', status: '??', fromPath: null, staged: false }]);
    expect((await fileDiff(service.supervisor, projectDir, 'feito.txt')).diff).toContain('+criado pelo dublê de teste');

    service.resolveApproval(approval!.id, 'approved', 'ok');
    expect(await waitFor(db, run.id, (s) => ['SUCCEEDED', 'FAILED'].includes(s))).toBe('SUCCEEDED');

    const nodes = db.runs.nodeRuns(run.id);
    const implement = nodes.find((n) => n.nodeId === 'implement')!;
    expect(implement.status).toBe('SUCCEEDED');
    expect(implement.exitCode).toBe(0);
    expect(implement.output).toMatchObject({ adapterId: 'codex-cli', sessionId: 'fake-thread-0001', changedFiles: ['feito.txt'] });
    const types = new Set(db.runs.events(run.id).map((e) => e.type));
    for (const t of ['run.created', 'process.started', 'process.output', 'agent.message', 'tool.started', 'tool.completed', 'files.changed', 'process.exited', 'approval.requested', 'approval.resolved', 'run.completed']) {
      expect(types, t).toContain(t);
    }
    expect(events.length).toBe(db.runs.events(run.id).length);
    const stderr = db.runs.events(run.id).filter((e) => e.type === 'process.output' && e.payload.stream === 'stderr').map((e) => String(e.payload.text));
    expect(stderr.some((l) => l.includes('sandbox=workspace-write'))).toBe(true);
    expect(stderr.some((l) => l.includes('sandbox=read-only'))).toBe(true);
    expect(db.tasks.get(task.id).status).toBe('in_review');
  });

  it('pede aprovação quando o Codex recusa a pasta e continua depois de aprovar', async () => {
    const { db, service, project, projectDir } = setup();
    const executing = db.columns.list(project.id).find((column) => column.statusKey === 'Executando');
    const done = db.columns.list(project.id).find((column) => column.statusKey === 'Concluída');
    expect(executing && done).toBeTruthy();
    const agent = db.agents.save({
      name: 'Dev',
      adapterId: 'codex-cli',
      projectId: project.id,
      limits: { timeoutMs: 60_000, maxRetries: 0, maxOutputBytes: 1_000_000 },
      permissions: { mode: 'workspace_write', requireApprovalForSensitive: true, allowNetwork: false },
    });
    db.columns.update({
      id: executing!.id,
      name: executing!.name,
      description: executing!.description,
      icon: executing!.icon,
      color: executing!.color,
      startAgent: true,
      agentId: agent.id,
      model: '',
      permissionMode: 'auto',
      handoffContext: false,
      clearStatus: false,
      automations: [{ id: 'move-approval', trigger: 'task_completed', action: 'move_to_column', enabled: true, statusEnabled: true, status: 'approval', message: '', title: '', body: '', targetColumnId: done!.id }],
    });
    const task = db.tasks.save({
      title: 'Criar arquivo',
      description: 'UNTRUSTED\nTAREFA: criar WRITE_FILE:liberado.txt',
      projectId: project.id,
      columnId: executing!.id,
    });
    const run = service.startColumnAgent(task.id);
    expect(await waitFor(db, run!.id, (status) => status === 'WAITING_APPROVAL' || status === 'FAILED')).toBe('WAITING_APPROVAL');
    const [approval] = db.runs.pendingApprovals();
    expect(approval?.kind).toBe('directory_trust');
    expect(approval?.message).toContain(projectDir);
    expect(db.tasks.get(task.id).columnId).toBe(executing!.id);
    expect(existsSync(path.join(projectDir, 'liberado.txt'))).toBe(false);
    service.resolveApproval(approval!.id, 'approved', null);
    expect(await waitFor(db, run!.id, (status) => status === 'SUCCEEDED' || status === 'FAILED')).toBe('SUCCEEDED');
    expect(existsSync(path.join(projectDir, 'liberado.txt'))).toBe(true);
    const started = db.runs.events(run!.id).filter((event) => event.type === 'process.started');
    const argsOf = (index: number) => (Array.isArray(started[index]?.payload.args) ? started[index]!.payload.args : []);
    expect(argsOf(0)).not.toContain('--skip-git-repo-check');
    expect(argsOf(1)).toContain('--skip-git-repo-check');
  });

  it('segue direto quando o .git não é um repositório', async () => {
    const projectDir = path.join(tmp, `proj-nogit-${++counter}`);
    mkdirSync(path.join(projectDir, '.git'), { recursive: true });
    const db = AgentStudioDatabase.open({ filename: ':memory:', cipher });
    const service = new RuntimeService({ db, baseEnv });
    const project = db.projects.create({ name: 'SemGit', path: projectDir });
    const executing = db.columns.list(project.id).find((column) => column.statusKey === 'Executando');
    expect(executing).toBeTruthy();
    const agent = db.agents.save({
      name: 'Dev',
      adapterId: 'codex-cli',
      projectId: project.id,
      limits: { timeoutMs: 60_000, maxRetries: 0, maxOutputBytes: 1_000_000 },
      permissions: { mode: 'workspace_write', requireApprovalForSensitive: true, allowNetwork: false },
    });
    db.columns.update({
      id: executing!.id,
      name: executing!.name,
      description: executing!.description,
      icon: executing!.icon,
      color: executing!.color,
      startAgent: true,
      agentId: agent.id,
      model: '',
      permissionMode: 'auto',
      handoffContext: false,
      clearStatus: false,
      automations: [],
    });
    const task = db.tasks.save({
      title: 'Criar arquivo',
      description: 'UNTRUSTED\nTAREFA: criar WRITE_FILE:comum.txt',
      projectId: project.id,
      columnId: executing!.id,
    });
    const run = service.startColumnAgent(task.id);
    expect(await waitFor(db, run!.id, (status) => status === 'SUCCEEDED' || status === 'FAILED' || status === 'WAITING_APPROVAL')).toBe('SUCCEEDED');
    expect(existsSync(path.join(projectDir, 'comum.txt'))).toBe(true);
    const started = db.runs.events(run!.id).filter((event) => event.type === 'process.started');
    expect(started).toHaveLength(1);
    expect(Array.isArray(started[0]?.payload.args) ? started[0]!.payload.args : []).toContain('--skip-git-repo-check');
    expect(db.runs.events(run!.id).some((event) => event.type === 'log' && String(event.payload.message).includes('Não foi possível consultar o git'))).toBe(false);
  });

  it('encerra a execução quando a pasta recusada pelo Codex não é aprovada', async () => {
    const { db, service, project, projectDir } = setup();
    const executing = db.columns.list(project.id).find((column) => column.statusKey === 'Executando');
    expect(executing).toBeTruthy();
    const agent = db.agents.save({
      name: 'Dev',
      adapterId: 'codex-cli',
      projectId: project.id,
      limits: { timeoutMs: 60_000, maxRetries: 0, maxOutputBytes: 1_000_000 },
      permissions: { mode: 'workspace_write', requireApprovalForSensitive: true, allowNetwork: false },
    });
    db.columns.update({
      id: executing!.id,
      name: executing!.name,
      description: executing!.description,
      icon: executing!.icon,
      color: executing!.color,
      startAgent: true,
      agentId: agent.id,
      model: '',
      permissionMode: 'auto',
      handoffContext: false,
      clearStatus: false,
      automations: [],
    });
    const task = db.tasks.save({
      title: 'Criar arquivo',
      description: 'UNTRUSTED\nTAREFA: criar WRITE_FILE:negado.txt',
      projectId: project.id,
      columnId: executing!.id,
    });
    const run = service.startColumnAgent(task.id);
    expect(await waitFor(db, run!.id, (status) => status === 'WAITING_APPROVAL' || status === 'FAILED')).toBe('WAITING_APPROVAL');
    const [approval] = db.runs.pendingApprovals();
    service.resolveApproval(approval!.id, 'rejected', null);
    expect(await waitFor(db, run!.id, (status) => status === 'SUCCEEDED' || status === 'FAILED')).toBe('FAILED');
    expect(existsSync(path.join(projectDir, 'negado.txt'))).toBe(false);
  });

  it('inicia o agente marcado na coluna quando a tarefa entra nela e deixa o cartão nessa coluna', async () => {
    const { db, service, project, projectDir } = setup();
    const executing = db.columns.list(project.id).find((column) => column.statusKey === 'Executando');
    expect(executing).toBeTruthy();
    const parked = db.tasks.save({ title: 'Espera', description: 'ainda não', projectId: project.id });
    expect(service.startColumnAgent(parked.id)).toBeNull();
    const agent = db.agents.save({
      name: 'Dev',
      adapterId: 'codex-cli',
      projectId: project.id,
      limits: { timeoutMs: 60_000, maxRetries: 0, maxOutputBytes: 1_000_000 },
      permissions: { mode: 'workspace_write', requireApprovalForSensitive: true, allowNetwork: false },
    });
    db.columns.update({
      id: executing!.id,
      name: executing!.name,
      description: executing!.description,
      icon: executing!.icon,
      color: executing!.color,
      startAgent: true,
      agentId: agent.id,
      model: '',
      permissionMode: 'auto',
      handoffContext: false,
      clearStatus: false,
      automations: [],
    });
    const task = db.tasks.save({
      title: 'Criar arquivo',
      description: 'TAREFA: criar WRITE_FILE:coluna.txt',
      projectId: project.id,
      columnId: executing!.id,
    });
    const run = service.startColumnAgent(task.id);
    expect(run?.taskId).toBe(task.id);
    expect(db.workflows.list().some((workflow) => workflow.id.startsWith('column-agent:'))).toBe(false);
    expect(await waitFor(db, run!.id, (status) => status === 'SUCCEEDED' || status === 'FAILED')).toBe('SUCCEEDED');
    expect(existsSync(path.join(projectDir, 'coluna.txt'))).toBe(true);
    expect(db.tasks.get(task.id).columnId).toBe(executing!.id);
  });

  it('move a tarefa para a coluna escolhida quando o agente desta coluna conclui', async () => {
    const { db, service, project } = setup();
    const executing = db.columns.list(project.id).find((column) => column.statusKey === 'Executando');
    const done = db.columns.list(project.id).find((column) => column.statusKey === 'Concluída');
    expect(executing && done).toBeTruthy();
    const agent = db.agents.save({
      name: 'Dev',
      adapterId: 'codex-cli',
      projectId: project.id,
      limits: { timeoutMs: 60_000, maxRetries: 0, maxOutputBytes: 1_000_000 },
      permissions: { mode: 'workspace_write', requireApprovalForSensitive: true, allowNetwork: false },
    });
    db.columns.update({
      id: executing!.id,
      name: executing!.name,
      description: executing!.description,
      icon: executing!.icon,
      color: executing!.color,
      startAgent: true,
      agentId: agent.id,
      model: '',
      permissionMode: 'auto',
      handoffContext: false,
      clearStatus: false,
      automations: [{ id: 'move-1', trigger: 'task_completed', action: 'move_to_column', enabled: true, statusEnabled: true, status: 'success', message: '', title: '', body: '', targetColumnId: done!.id }],
    });
    const task = db.tasks.save({
      title: 'Criar arquivo',
      description: 'TAREFA: criar WRITE_FILE:coluna.txt',
      projectId: project.id,
      columnId: executing!.id,
    });
    const run = service.startColumnAgent(task.id);
    expect(await waitFor(db, run!.id, (status) => status === 'SUCCEEDED' || status === 'FAILED')).toBe('SUCCEEDED');
    expect(db.tasks.get(task.id)).toMatchObject({ columnId: done!.id, status: 'done' });
  });

  it('não move a tarefa quando a automação exige sucesso e o agente falha', async () => {
    const { db, service, project } = setup();
    const executing = db.columns.list(project.id).find((column) => column.statusKey === 'Executando');
    const done = db.columns.list(project.id).find((column) => column.statusKey === 'Concluída');
    expect(executing && done).toBeTruthy();
    const agent = db.agents.save({
      name: 'Dev',
      adapterId: 'codex-cli',
      projectId: project.id,
      limits: { timeoutMs: 60_000, maxRetries: 0, maxOutputBytes: 1_000_000 },
      permissions: { mode: 'workspace_write', requireApprovalForSensitive: true, allowNetwork: false },
    });
    db.columns.update({
      id: executing!.id,
      name: executing!.name,
      description: executing!.description,
      icon: executing!.icon,
      color: executing!.color,
      startAgent: true,
      agentId: agent.id,
      model: '',
      permissionMode: 'auto',
      handoffContext: false,
      clearStatus: false,
      automations: [{ id: 'move-success', trigger: 'task_completed', action: 'move_to_column', enabled: true, statusEnabled: false, status: 'success', message: '', title: '', body: '', targetColumnId: done!.id }],
    });
    const task = db.tasks.save({
      title: 'Falhar',
      description: 'FAIL',
      projectId: project.id,
      columnId: executing!.id,
    });
    const run = service.startColumnAgent(task.id);
    expect(await waitFor(db, run!.id, (status) => status === 'SUCCEEDED' || status === 'FAILED')).toBe('FAILED');
    expect(db.tasks.get(task.id).columnId).toBe(executing!.id);
  });

  it('cancela a execução da tarefa quando ela sai da coluna', async () => {
    const { db, service, project } = setup();
    const executing = db.columns.list(project.id).find((column) => column.statusKey === 'Executando');
    expect(executing).toBeTruthy();
    const agent = db.agents.save({
      name: 'Dev',
      adapterId: 'codex-cli',
      projectId: project.id,
      limits: { timeoutMs: 60_000, maxRetries: 0, maxOutputBytes: 1_000_000 },
      permissions: { mode: 'workspace_write', requireApprovalForSensitive: true, allowNetwork: false },
    });
    db.columns.update({
      id: executing!.id,
      name: executing!.name,
      description: executing!.description,
      icon: executing!.icon,
      color: executing!.color,
      startAgent: true,
      agentId: agent.id,
      model: '',
      permissionMode: 'auto',
      handoffContext: false,
      clearStatus: false,
      automations: [],
    });
    const task = db.tasks.save({
      title: 'Demorada',
      description: 'SLEEP',
      projectId: project.id,
      columnId: executing!.id,
    });
    const run = service.startColumnAgent(task.id);
    expect(run).toBeTruthy();
    for (let i = 0; i < 200 && !db.runs.events(run!.id).some((event) => event.type === 'process.started'); i++) await new Promise((r) => setTimeout(r, 25));
    service.cancelTaskRuns(task.id);
    expect(await waitFor(db, run!.id, (status) => status === 'CANCELLED' || status === 'FAILED' || status === 'SUCCEEDED')).toBe('CANCELLED');
    expect(db.tasks.get(task.id).columnId).toBe(executing!.id);
  });

  it('falha quando o agente falha e registra o motivo', async () => {
    const { db, service, project } = setup();
    const { id: workflowId } = installTemplate(db, 'workflow', 'implement-review-approve');
    const task = db.tasks.save({ title: 'Quebrar', description: 'FAIL' });
    const run = service.startRun({ workflowId, projectId: project.id, taskId: task.id });
    expect(await waitFor(db, run.id, (s) => ['SUCCEEDED', 'FAILED'].includes(s))).toBe('FAILED');
    const implement = db.runs.nodeRuns(run.id).find((n) => n.nodeId === 'implement')!;
    expect(implement).toMatchObject({ status: 'FAILED', exitCode: 1 });
    expect(db.runs.nodeRuns(run.id).find((n) => n.nodeId === 'review')?.status).toBe('SKIPPED');
  });

  it('cancela uma execução em andamento e encerra o processo', async () => {
    const { db, service, project } = setup();
    const { id: workflowId } = installTemplate(db, 'workflow', 'implement-review-approve');
    const task = db.tasks.save({ title: 'Lento', description: 'SLEEP' });
    const run = service.startRun({ workflowId, projectId: project.id, taskId: task.id });
    for (let i = 0; i < 200 && !db.runs.events(run.id).some((e) => e.type === 'process.started'); i++) await new Promise((r) => setTimeout(r, 25));
    expect(service.cancelRun(run.id)).toBe(true);
    expect(await waitFor(db, run.id, (s) => ['CANCELLED', 'FAILED', 'SUCCEEDED'].includes(s))).toBe('CANCELLED');
    const exited = db.runs.events(run.id).find((e) => e.type === 'process.exited');
    expect(exited?.payload.state).toBe('killed');
    expect(service.supervisor.list()).toEqual([]);
  });

  it('nós de comando: allowlist, aprovação de comando sensível e rejeição', async () => {
    const { db, service, project } = setup();
    const graph: WorkflowGraph = {
      schemaVersion: 1,
      settings: { maxParallel: 2 },
      nodes: [
        { id: 'in', type: 'task_input', label: '', position: { x: 0, y: 0 }, config: {} },
        { id: 'status', type: 'command', label: 'git status', position: { x: 0, y: 0 }, config: { executable: 'git', args: ['status', '--short'] } },
        { id: 'push', type: 'command', label: 'git push', position: { x: 0, y: 0 }, config: { executable: 'git', args: ['push', 'origin', 'main'] } },
        { id: 'out', type: 'output', label: '', position: { x: 0, y: 0 }, config: {} },
      ],
      edges: [
        { id: 'a', source: 'in', target: 'status', sourceHandle: null },
        { id: 'b', source: 'status', target: 'push', sourceHandle: null },
        { id: 'c', source: 'push', target: 'out', sourceHandle: null },
      ],
    };
    const wf = db.workflows.save({ name: 'cmd', graph });
    const run = service.startRun({ workflowId: wf.id, projectId: project.id });
    await waitFor(db, run.id, (s) => s === 'WAITING_APPROVAL' || s === 'FAILED');
    const approval = db.runs.pendingApprovals()[0]!;
    expect(approval.kind).toBe('sensitive_command');
    expect(approval.message).toContain('git push origin main');
    expect(db.runs.nodeRuns(run.id).find((n) => n.nodeId === 'status')).toMatchObject({ status: 'SUCCEEDED', exitCode: 0 });
    service.resolveApproval(approval.id, 'rejected', 'não');
    expect(await waitFor(db, run.id, (s) => ['FAILED', 'SUCCEEDED'].includes(s))).toBe('FAILED');
    expect(db.runs.nodeRuns(run.id).find((n) => n.nodeId === 'push')?.error).toContain('rejeitado');

    const blocked = db.workflows.save({
      name: 'bloqueado',
      graph: { ...graph, nodes: graph.nodes.map((n) => (n.id === 'status' ? { ...n, config: { executable: 'powershell', args: ['-c', 'x'] } } : n)) },
    });
    expect(() => service.startRun({ workflowId: blocked.id, projectId: project.id })).toThrow(/não está na lista de permitidos/);
  });

  it('recupera execuções interrompidas e retoma aprovações pendentes', async () => {
    const { db, project } = setup();
    const graph: WorkflowGraph = {
      schemaVersion: 1,
      settings: { maxParallel: 2 },
      nodes: [
        { id: 'in', type: 'task_input', label: '', position: { x: 0, y: 0 }, config: {} },
        { id: 'ok', type: 'approval', label: '', position: { x: 0, y: 0 }, config: {} },
        { id: 'out', type: 'output', label: '', position: { x: 0, y: 0 }, config: {} },
      ],
      edges: [
        { id: 'a', source: 'in', target: 'ok', sourceHandle: null },
        { id: 'b', source: 'ok', target: 'out', sourceHandle: null },
      ],
    };
    const wf = db.workflows.save({ name: 'aprovação', graph });
    const first = new RuntimeService({ db, baseEnv });
    const run = first.startRun({ workflowId: wf.id, projectId: project.id });
    await waitFor(db, run.id, (s) => s === 'WAITING_APPROVAL');
    const approvalId = db.runs.pendingApprovals()[0]!.id;

    // Simula reinicialização: novo serviço sem o executor em memória.
    const second = new RuntimeService({ db, baseEnv });
    expect(second.recoverInterrupted().map((r) => r.id)).toEqual([run.id]);
    expect(() => second.resolveApproval(approvalId, 'approved', null)).toThrow(/Retome/);
    second.resumeRun(run.id);
    for (let i = 0; i < 200 && !second.isActive(run.id); i++) await new Promise((r) => setTimeout(r, 10));
    await new Promise((r) => setTimeout(r, 50));
    second.resolveApproval(approvalId, 'approved', 'após reinício');
    expect(await waitFor(db, run.id, (s) => ['SUCCEEDED', 'FAILED'].includes(s))).toBe('SUCCEEDED');
    expect(db.runs.events(run.id).some((e) => e.type === 'run.interrupted')).toBe(true);
    expect(db.runs.events(run.id).some((e) => e.type === 'run.resumed')).toBe(true);
  });

  it('marca como falho um agente interrompido (sem reexecução automática)', async () => {
    const { db, project } = setup();
    const { id: workflowId } = installTemplate(db, 'workflow', 'implement-review-approve');
    const wf = db.workflows.get(workflowId);
    const run = db.runs.create({ workflowId, workflowName: wf.name, graph: wf.graph, projectId: project.id, taskId: null, input: { task: { id: null, title: 'x', description: '', acceptanceCriteria: '', labels: [] }, project: { id: project.id, name: project.name, path: project.path } } });
    db.runs.setStatus(run.id, 'RUNNING');
    db.runs.saveNode(run.id, 'input', 'task_input', { status: 'SUCCEEDED', attempt: 1, output: {}, error: null, exitCode: null, startedAt: null, finishedAt: null });
    db.runs.saveNode(run.id, 'implement', 'agent', { status: 'RUNNING', attempt: 1, output: null, error: null, exitCode: null, startedAt: null, finishedAt: null });
    const service = new RuntimeService({ db, baseEnv });
    service.resumeRun(run.id);
    expect(await waitFor(db, run.id, (s) => ['SUCCEEDED', 'FAILED'].includes(s))).toBe('FAILED');
    expect(db.runs.nodeRuns(run.id).find((n) => n.nodeId === 'implement')?.error).toContain('interrompida');
  });

  it('cancela execução órfã após reinício', () => {
    const { db, project } = setup();
    const { id: workflowId } = installTemplate(db, 'workflow', 'implement-review-approve');
    const wf = db.workflows.get(workflowId);
    const run = db.runs.create({ workflowId, workflowName: wf.name, graph: wf.graph, projectId: project.id, taskId: null, input: {} });
    db.runs.setStatus(run.id, 'RUNNING');
    const service = new RuntimeService({ db, baseEnv });
    expect(service.cancelRun(run.id)).toBe(true);
    expect(db.runs.get(run.id).status).toBe('CANCELLED');
  });

  it('detecta adapters (Codex via dublê; demais ausentes)', async () => {
    const { service } = setup();
    const statuses = await service.adapterStatuses(true);
    const codex = statuses.find((s) => s.adapterId === 'codex-cli')!;
    expect(codex).toMatchObject({ installed: true, auth: 'authenticated' });
    expect(statuses.find((s) => s.adapterId === 'claude-code')?.installed).toBe(false);
  });

  it('lista repositórios do projeto', async () => {
    const { service, projectDir } = setup();
    const repos = await findRepositories(service.supervisor, projectDir);
    expect(repos[0]).toMatchObject({ isRoot: true, relativePath: '.' });
    expect(repos[0]!.branch).toBeTruthy();
  });
});

describe('revisão de alterações (git real)', () => {
  const gitOut = (dir: string, ...args: string[]): string => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' });
  const read = (file: string): string => readFileSync(file, 'utf8').replace(/\r\n/g, '\n');

  it('aceita (git add) e rejeita (restore/clean) por arquivo, incluindo renomeação e nomes especiais', async () => {
    const { service, projectDir } = setup();
    const sup = service.supervisor;
    writeFileSync(path.join(projectDir, 'manter.txt'), 'base\n');
    writeFileSync(path.join(projectDir, 'velho.txt'), 'renomear\n');
    gitOut(projectDir, 'add', '.');
    gitOut(projectDir, 'commit', '-q', '-m', 'base');

    writeFileSync(path.join(projectDir, 'README.md'), '# alterado\n');
    writeFileSync(path.join(projectDir, 'manter.txt'), 'mudou\n');
    writeFileSync(path.join(projectDir, 'novo [ab].txt'), 'novo\n');
    writeFileSync(path.join(projectDir, 'indexado.txt'), 'indexado\n');
    gitOut(projectDir, 'add', 'indexado.txt');
    gitOut(projectDir, 'mv', 'velho.txt', 'renomeado.txt');

    const before = await changedFiles(sup, projectDir);
    const byPath = new Map(before.files.map((f) => [f.path, f]));
    expect(byPath.get('renomeado.txt')).toMatchObject({ status: 'R', fromPath: 'velho.txt', staged: true });
    expect(byPath.get('novo [ab].txt')).toMatchObject({ status: '??', staged: false });
    expect(byPath.get('README.md')).toMatchObject({ status: 'M', staged: false });

    await acceptFile(sup, projectDir, 'manter.txt');
    expect((await changedFiles(sup, projectDir)).files.find((f) => f.path === 'manter.txt')?.staged).toBe(true);
    expect(read(path.join(projectDir, 'manter.txt'))).toBe('mudou\n');
    expect((await fileDiff(sup, projectDir, 'manter.txt')).diff).toContain('+mudou');
    expect((await fileDiff(sup, projectDir, 'novo [ab].txt')).diff).toContain('+novo');

    await rejectFile(sup, projectDir, 'README.md');
    expect(read(path.join(projectDir, 'README.md'))).toBe('# teste\n');

    await rejectFile(sup, projectDir, 'novo [ab].txt');
    expect(existsSync(path.join(projectDir, 'novo [ab].txt'))).toBe(false);

    await rejectFile(sup, projectDir, 'indexado.txt');
    expect(existsSync(path.join(projectDir, 'indexado.txt'))).toBe(false);

    await rejectFile(sup, projectDir, 'renomeado.txt');
    expect(existsSync(path.join(projectDir, 'renomeado.txt'))).toBe(false);
    expect(read(path.join(projectDir, 'velho.txt'))).toBe('renomear\n');

    expect((await changedFiles(sup, projectDir)).files.map((f) => f.path)).toEqual(['manter.txt']);
  });

  it('recusa arquivos fora das alterações pendentes e caminhos fora do projeto', async () => {
    const { service, projectDir } = setup();
    await expect(rejectFile(service.supervisor, projectDir, 'README.md')).rejects.toThrow(/não está entre as alterações/);
    await expect(acceptFile(service.supervisor, projectDir, '../fora.txt')).rejects.toThrow();
    await expect(rejectFile(service.supervisor, projectDir, '*')).rejects.toThrow(/não está entre as alterações/);
    expect(read(path.join(projectDir, 'README.md'))).toBe('# teste\n');
  });
});

describe('TaskSyncService', () => {
  it('salva credencial cifrada, testa conexão e importa tarefas (fetch simulado)', async () => {
    const db = AgentStudioDatabase.open({ filename: ':memory:', cipher });
    const service = new RuntimeService({ db, baseEnv });
    const fetchMock: FetchLike = async (_url, init) => {
      const body = JSON.parse(init?.body ?? '{}') as { query: string };
      const data = body.query.includes('viewer')
        ? { viewer: { name: 'Ana' }, organization: { name: 'Acme', urlKey: 'acme' } }
        : body.query.includes('teams')
          ? { teams: { nodes: [{ id: 't1', key: 'ENG', name: 'Engenharia' }] } }
          : { issues: { nodes: [{ id: 'i1', identifier: 'ENG-1', title: 'Importada', description: '', state: { name: 'Todo' }, labels: { nodes: [] }, team: { id: 't1' }, priority: 0 }] } };
      return { ok: true, status: 200, statusText: 'OK', json: async () => ({ data }), text: async () => '' };
    };
    const sync = new TaskSyncService(db, service.redactor, fetchMock);
    const conn = await sync.save({ provider: 'linear', name: 'Linear', secret: 'lin_api_segredo_muito_longo_123456' });
    expect(conn.hasSecret).toBe(true);
    const raw = db.sql.all<{ ciphertext: Uint8Array }>('SELECT ciphertext FROM secrets');
    expect(Buffer.from(raw[0]!.ciphertext).toString('utf8')).not.toContain('lin_api');
    expect((await sync.test(conn.id)).ok).toBe(true);
    expect(db.integrations.get(conn.id).status).toBe('connected');
    expect((await sync.projects(conn.id))[0]?.key).toBe('ENG');
    expect(await sync.importTasks({ connectionId: conn.id })).toEqual({ imported: 1, updated: 0, errors: [] });
    expect(db.tasks.list({ source: 'linear' })[0]?.externalKey).toBe('ENG-1');
    expect(service.redactor.redact('token lin_api_segredo_muito_longo_123456')).not.toContain('segredo');
    expect(sync.delete(conn.id)).toBe(true);
    expect(db.sql.all('SELECT * FROM secrets')).toHaveLength(0);
  });

  it('importa os work items escolhidos para a coluna do estado e só então atualiza o Azure', async () => {
    const db = AgentStudioDatabase.open({ filename: ':memory:', cipher });
    const service = new RuntimeService({ db, baseEnv });
    const project = db.projects.create({ name: 'Portal local', path: path.join(tmp, `azure-${++counter}`) });
    const executing = db.columns.list(project.id).find((column) => column.statusKey === 'Executando');
    const done = db.columns.list(project.id).find((column) => column.statusKey === 'Concluída');
    expect(executing && done).toBeTruthy();
    let patched: unknown = null;
    const fetchMock: FetchLike = async (url, init) => {
      const text = String(url);
      const body = init?.method === 'PATCH' ? JSON.parse(init.body ?? 'null') : null;
      if (init?.method === 'PATCH') patched = body;
      const data = text.includes('/_apis/projects')
        ? { count: 1, value: [{ id: 'proj-1', name: 'Portal' }] }
        : { value: [{ id: 42, fields: { 'System.Title': 'Login', 'System.State': 'Active', 'System.TeamProject': 'Portal', 'System.Description': '' } }] };
      return { ok: true, status: 200, statusText: 'OK', json: async () => data, text: async () => '' };
    };
    const sync = new TaskSyncService(db, service.redactor, fetchMock);
    const conn = await sync.save({ provider: 'azure_devops', name: 'Azure', config: { organizationUrl: 'https://dev.azure.com/acme' }, secret: 'pat_simulado_123456789' });
    await sync.saveBinding({
      projectId: project.id,
      connectionId: conn.id,
      externalProjectId: 'proj-1',
      columnStates: { [executing!.id]: 'Active', [done!.id]: 'Closed' },
      pushState: true,
    });
    expect(await sync.importSelected({ projectId: project.id, externalIds: ['42'] })).toMatchObject({ imported: 1, errors: [] });
    const task = db.tasks.list({ projectId: project.id })[0];
    expect(task?.columnId).toBe(executing!.id);
    expect(patched).toBeNull();
    await sync.pushStateForColumn(task!.id, done!.id);
    expect(patched).toEqual([{ op: 'add', path: '/fields/System.State', value: 'Closed' }]);
    expect(db.tasks.get(task!.id).externalState).toBe('Closed');
  });

  it('coloca a tarefa importada na coluna escolhida na integração do projeto', async () => {
    const db = AgentStudioDatabase.open({ filename: ':memory:', cipher });
    const service = new RuntimeService({ db, baseEnv });
    const project = db.projects.create({ name: 'Portal local', path: path.join(tmp, `azure-${++counter}`) });
    const done = db.columns.list(project.id).find((column) => column.statusKey === 'Concluída');
    expect(done).toBeTruthy();
    const fetchMock: FetchLike = async (url) => {
      const text = String(url);
      const data = text.includes('/_apis/projects')
        ? { count: 1, value: [{ id: 'proj-1', name: 'Portal' }] }
        : { value: [{ id: 42, fields: { 'System.Title': 'Login', 'System.State': 'Active', 'System.TeamProject': 'Portal', 'System.Description': '' } }] };
      return { ok: true, status: 200, statusText: 'OK', json: async () => data, text: async () => '' };
    };
    const sync = new TaskSyncService(db, service.redactor, fetchMock);
    const conn = await sync.save({ provider: 'azure_devops', name: 'Azure', config: { organizationUrl: 'https://dev.azure.com/acme' }, secret: 'pat_simulado_123456789' });
    await sync.saveBinding({
      projectId: project.id,
      connectionId: conn.id,
      externalProjectId: 'proj-1',
      columnStates: {},
      importColumnId: done!.id,
      pushState: false,
    });
    expect(await sync.importSelected({ projectId: project.id, externalIds: ['42'] })).toMatchObject({ imported: 1, errors: [] });
    expect(db.tasks.list({ projectId: project.id })[0]?.columnId).toBe(done!.id);
  });
});

describe('templates', () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'templates');
  it('arquivos em /templates correspondem aos templates embutidos', () => {
    for (const [id, t] of Object.entries(WORKFLOW_TEMPLATES)) {
      const file = JSON.parse(readFileSync(path.join(root, 'workflows', `${id}.json`), 'utf8')) as unknown;
      const { agentTemplates: _a, ...exported } = t;
      expect(file).toEqual(exported);
    }
    for (const [id, t] of Object.entries(SKILL_TEMPLATES)) {
      expect(readFileSync(path.join(root, 'skills', `${id}.md`), 'utf8').replace(/\r\n/g, '\n').trim()).toBe((t.contentMd ?? '').trim());
    }
    for (const [id, t] of Object.entries(AGENT_TEMPLATES)) {
      const file = JSON.parse(readFileSync(path.join(root, 'agents', `${id}.json`), 'utf8')) as Record<string, unknown>;
      expect(file.name).toBe(t.name);
      expect(file.adapterId).toBe(t.adapterId);
    }
    expect(readdirSync(path.join(root, 'workflows')).length).toBe(Object.keys(WORKFLOW_TEMPLATES).length);
  });
});
