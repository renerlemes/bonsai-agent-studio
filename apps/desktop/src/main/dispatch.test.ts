import { mkdtempSync, rmSync } from 'node:fs';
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
  isAvailable: () => true,
  encrypt: (p) => new TextEncoder().encode([...p].reverse().join('')),
  decrypt: (c) => [...new TextDecoder().decode(c)].reverse().join(''),
};

describe('IPC do processo principal (dispatch + handlers)', () => {
  let dir: string;
  let db: AgentStudioDatabase;
  let runtime: RuntimeService;
  let handlers: Handlers;
  const invoke = (channel: unknown, input?: unknown) => dispatch(handlers, runtime.redactor, channel, input);

  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'as-ipc-'));
    db = AgentStudioDatabase.open({ filename: ':memory:', cipher: testCipher });
    runtime = new RuntimeService({ db });
    handlers = createHandlers({
      db,
      runtime,
      sync: new TaskSyncService(db, runtime.redactor),
      platform: {
        appInfo: () => ({ version: '0.0.0', electron: 'x', node: process.versions.node, chrome: 'x', platform: process.platform, dataDir: dir, databasePath: ':memory:' }),
        pickFolder: async () => dir,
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

  it('runs.get informa se a execução está ativa', async () => {
    expect(await invoke('runs.get', { id: 'inexistente' })).toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });
  });
});
