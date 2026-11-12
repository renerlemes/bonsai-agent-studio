import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { IPC_CHANNELS } from '@agent-studio/contracts/ipc-constants';
import { RuntimeService, TaskSyncService } from '@agent-studio/orchestrator';
import { AgentStudioDatabase, type SecretCipher } from '@agent-studio/persistence';
import { dispatch } from './dispatch';
import { createHandlers, type Handlers } from './handlers';

/** Cifra reversível apenas para teste (o app real usa Electron safeStorage). */
const testCipher: SecretCipher = {
  isAvailable: async () => true,
  encrypt: async (p) => new TextEncoder().encode([...p].reverse().join('')),
  decrypt: async (c) => ({ plain: [...new TextDecoder().decode(c)].reverse().join(''), shouldReEncrypt: false }),
};

describe('IPC do processo principal (dispatch + handlers)', () => {
  let dir: string;
  let db: AgentStudioDatabase;
  let runtime: RuntimeService;
  let handlers: Handlers;
  let opened: string[];
  const invoke = (channel: unknown, input?: unknown) => dispatch(handlers, runtime.redactor, channel, input);

  beforeEach(() => {
    opened = [];
    dir = mkdtempSync(path.join(os.tmpdir(), 'as-ipc-'));
    db = AgentStudioDatabase.open({ filename: ':memory:', cipher: testCipher });
    runtime = new RuntimeService({ db });
    handlers = createHandlers({
      db,
      runtime,
      sync: new TaskSyncService(db, runtime.redactor),
      platform: {
        appInfo: () => ({ version: '0.0.0', electron: 'x', node: process.versions.node, chrome: 'x', platform: process.platform, dataDir: dir, databasePath: path.join(dir, 'agent-studio.db') }),
        pickFolder: async () => dir,
        pickSaveFile: async () => null,
        pickOpenFile: async () => null,
        openPath: async (folder) => {
          opened.push(folder);
        },
        openExternal: async () => {},
        relaunch: () => {},
        updateStatus: () => ({ version: null, progress: null, busy: false }),
        checkForUpdate: async () => ({ version: null, progress: null, busy: false }),
        downloadUpdate: async () => ({ version: null, progress: null, busy: false }),
      },
    });
  });
  afterEach(() => {
    runtime.shutdown();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('existe um handler para cada canal da allowlist', () => {
    expect(Object.keys(handlers).sort()).toEqual([...IPC_CHANNELS].sort());
  });

  it('rejeita canal desconhecido e entrada inválida', async () => {
    expect(await invoke('fs.read', {})).toMatchObject({ ok: false, error: { code: 'UNKNOWN_CHANNEL' } });
    expect(await invoke('__proto__', {})).toMatchObject({ ok: false, error: { code: 'UNKNOWN_CHANNEL' } });
    const r = await invoke('projects.create', { name: '', path: '' });
    expect(r).toMatchObject({ ok: false, error: { code: 'VALIDATION' } });
  });

  it('cadastra projeto, persiste configurações e recusa pasta inexistente', async () => {
    const created = await invoke('projects.create', { name: 'P', path: dir });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const missing = await invoke('projects.create', { name: 'X', path: path.join(dir, 'nao-existe') });
    expect(missing).toMatchObject({ ok: false, error: { code: 'PROJECT_PATH_MISSING' } });

    const settings = await invoke('settings.get');
    if (!settings.ok) throw new Error('settings.get falhou');
    const next = { ...(settings.data as { security: Record<string, unknown> }) };
    next.security = { ...next.security, maxConcurrentRuns: 5 };
    expect((await invoke('settings.save', next)).ok).toBe(true);
    const again = await invoke('settings.get');
    expect(again).toMatchObject({ ok: true, data: { security: { maxConcurrentRuns: 5 } } });

    const info = await invoke('app.info', {});
    expect(info).toMatchObject({ ok: true, data: { secureStorageAvailable: true } });
    expect(await invoke('dialog.pickFolder', {})).toEqual({ ok: true, data: dir });
    const project = created.data as { id: string; path: string };
    expect(await invoke('projects.openFolder', { id: project.id })).toEqual({ ok: true, data: { opened: true } });
    expect(await invoke('app.openDataFolder', {})).toEqual({ ok: true, data: { opened: true } });
    expect(opened).toEqual([project.path, dir]);
  });

  it('instala template, valida, exporta e importa workflow', async () => {
    const installed = await invoke('templates.install', { kind: 'workflow', id: 'implement-review-approve' });
    if (!installed.ok) throw new Error(installed.error.message);
    const id = (installed.data as { id: string }).id;
    const wf = await invoke('workflows.get', { id });
    if (!wf.ok) throw new Error(wf.error.message);
    const graph = (wf.data as { graph: unknown }).graph;
    expect(await invoke('workflows.validate', { graph })).toMatchObject({ ok: true, data: { valid: true } });
    const exported = await invoke('workflows.export', { id });
    if (!exported.ok) throw new Error(exported.error.message);
    expect(exported.data).toMatchObject({ kind: 'agent-studio/workflow', schemaVersion: 1 });
    const imported = await invoke('workflows.import', { data: exported.data });
    expect(imported.ok).toBe(true);
    const list = await invoke('workflows.list', {});
    expect(list.ok && (list.data as unknown[]).length).toBe(2);
  });

  it('salva credencial de integração apenas cifrada e redige o segredo em erros', async () => {
    const saved = await invoke('integrations.save', { provider: 'linear', name: 'L', config: {}, secret: 'lin_api_SEGREDOsuperSecreto123' });
    expect(saved).toMatchObject({ ok: true, data: { hasSecret: true } });
    const row = db.sql.get<{ c: number }>("SELECT COUNT(*) AS c FROM secrets WHERE CAST(ciphertext AS TEXT) LIKE '%SEGREDO%'");
    expect(row?.c).toBe(0);
    const json = JSON.stringify(await invoke('integrations.list', {}));
    expect(json).not.toContain('SEGREDO');
  });

  it('aceita e rejeita alterações por arquivo e registra auditoria', async () => {
    const git = (...args: string[]) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' });
    git('init', '-q');
    git('config', 'user.email', 't@t');
    git('config', 'user.name', 't');
    writeFileSync(path.join(dir, 'a.txt'), 'a\n');
    git('add', '.');
    git('commit', '-q', '-m', 'init');
    writeFileSync(path.join(dir, 'a.txt'), 'mudou\n');
    writeFileSync(path.join(dir, 'novo.txt'), 'novo\n');

    const created = await invoke('projects.create', { name: 'Repo', path: dir });
    if (!created.ok) throw new Error(created.error.message);
    const id = (created.data as { id: string }).id;

    expect(await invoke('projects.acceptFile', { id, path: 'a.txt' })).toEqual({ ok: true, data: { path: 'a.txt' } });
    expect(await invoke('projects.rejectFile', { id, path: 'novo.txt' })).toEqual({ ok: true, data: { path: 'novo.txt' } });
    expect(existsSync(path.join(dir, 'novo.txt'))).toBe(false);
    const missing = await invoke('projects.rejectFile', { id, path: 'nao-alterado.txt' });
    expect(missing.ok).toBe(false);

    const audit = await invoke('projects.audit', { id });
    if (!audit.ok) throw new Error(audit.error.message);
    expect((audit.data as { action: string; target: string; outcome: string }[]).map((e) => [e.action, e.target, e.outcome])).toEqual([
      ['review.reject', 'nao-alterado.txt', 'error'],
      ['review.reject', 'novo.txt', 'ok'],
      ['review.accept', 'a.txt', 'ok'],
    ]);
  });

  it('runs.get informa se a execução está ativa', async () => {
    expect(await invoke('runs.get', { id: 'inexistente' })).toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });
  });

  it('exporta e importa o arquivo do banco', async () => {
    const file = path.join(dir, 'agent-studio.db');
    const fileDb = AgentStudioDatabase.open({ filename: file, cipher: testCipher });
    const fileRuntime = new RuntimeService({ db: fileDb });
    const copy = path.join(dir, 'copia.db');
    let save: string | null = copy;
    let open: string | null = copy;
    const fileHandlers = createHandlers({
      db: fileDb,
      runtime: fileRuntime,
      sync: new TaskSyncService(fileDb, fileRuntime.redactor),
      platform: {
        appInfo: () => ({ version: '0.0.0', electron: 'x', node: process.versions.node, chrome: 'x', platform: process.platform, dataDir: dir, databasePath: file }),
        pickFolder: async () => dir,
        pickSaveFile: async () => save,
        pickOpenFile: async () => open,
        openPath: async () => {},
        openExternal: async () => {},
        relaunch: () => {},
        updateStatus: () => ({ version: null, progress: null, busy: false }),
        checkForUpdate: async () => ({ version: null, progress: null, busy: false }),
        downloadUpdate: async () => ({ version: null, progress: null, busy: false }),
      },
    });
    const call = (channel: unknown, input?: unknown) => dispatch(fileHandlers, fileRuntime.redactor, channel, input);
    fileDb.projects.create({ name: 'Origem', path: dir });
    expect(await call('database.export', {})).toEqual({ ok: true, data: { path: copy } });
    fileDb.projects.create({ name: 'Depois', path: path.join(dir, 'outro') });
    expect(await call('database.import', {})).toEqual({ ok: true, data: { imported: true } });
    expect(fileDb.projects.list().map((project) => project.name)).toEqual(['Origem']);
    save = null;
    expect(await call('database.export', {})).toEqual({ ok: true, data: { path: null } });
    open = null;
    expect(await call('database.import', {})).toEqual({ ok: true, data: { imported: false } });
    fileRuntime.shutdown();
    fileDb.close();
  });
});
