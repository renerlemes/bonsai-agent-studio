import { mkdtempSync, rmSync, writeFileSync, mkdirSync, symlinkSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { ProcessSupervisor } from './process-supervisor';
import { SecretRedactor, buildChildEnv, REDACTED } from './redact';
import { isInside, resolveInside, PathAccessError } from './path-guard';
import { Semaphore, WorkspaceLockManager } from './concurrency';
import { findExecutable, parseCmdShim, toSpawnTarget } from './executables';

const tmp = mkdtempSync(path.join(os.tmpdir(), 'as-rt-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const env = buildChildEnv(process.env);
const node = process.execPath;

function script(name: string, code: string): string {
  const file = path.join(tmp, name);
  writeFileSync(file, code);
  return file;
}

describe('ProcessSupervisor', () => {
  it('captura stdout/stderr por linha, stdin e código de saída sem shell', async () => {
    const file = script(
      'echo.mjs',
      `let input='';process.stdin.on('data',d=>input+=d);process.stdin.on('end',()=>{console.log('linha1');console.log('recebido:'+input.trim());console.error('erro!');process.exit(3);});`,
    );
    const sup = new ProcessSupervisor(2);
    const lines: string[] = [];
    let started = false;
    const r = await sup.run(
      { executable: node, args: [file], cwd: tmp, env, stdin: 'olá; rm -rf / && echo' },
      { onLine: (s, l) => lines.push(`${s}:${l}`), onStarted: () => (started = true) },
    );
    expect(started).toBe(true);
    expect(r.state).toBe('exited');
    expect(r.exitCode).toBe(3);
    expect(lines).toEqual(expect.arrayContaining(['stdout:linha1', 'stdout:recebido:olá; rm -rf / && echo', 'stderr:erro!']));
  });

  it('aplica timeout e encerra a árvore de processos', async () => {
    const file = script('sleep.mjs', `setTimeout(()=>{}, 60000); console.log('dormindo');`);
    const sup = new ProcessSupervisor(1);
    const r = await sup.run({ executable: node, args: [file], cwd: tmp, env, timeoutMs: 800 });
    expect(r.state).toBe('timed_out');
    expect(r.durationMs).toBeLessThan(10_000);
  });

  it('cancela via AbortSignal', async () => {
    const file = script('sleep2.mjs', `setInterval(()=>console.log('tick'), 100);`);
    const sup = new ProcessSupervisor(1);
    const ac = new AbortController();
    const p = sup.run({ executable: node, args: [file], cwd: tmp, env }, { signal: ac.signal, onLine: () => ac.abort(new Error('parar')) });
    const r = await p;
    expect(r.state).toBe('killed');
    expect(r.reason).toBe('parar');
  });

  it('reporta falha ao iniciar executável inexistente', async () => {
    const sup = new ProcessSupervisor(1);
    const r = await sup.run({ executable: 'nao-existe-agent-studio-xyz', args: [], cwd: tmp, env });
    expect(r.state).toBe('failed_to_start');
    expect(r.error).toContain('não encontrado');
  });

  it('redige segredos na saída', async () => {
    const file = script('leak.mjs', `console.log('token=sk-proj-abcdefghijklmnopqrstuvwxyz123456 fim'); console.log('meu-segredo-123');`);
    const redactor = new SecretRedactor();
    redactor.addSecret('meu-segredo-123');
    const sup = new ProcessSupervisor(1, redactor);
    const lines: string[] = [];
    await sup.run({ executable: node, args: [file], cwd: tmp, env }, { onLine: (_s, l) => lines.push(l) });
    expect(lines.join('\n')).not.toContain('sk-proj-abcdef');
    expect(lines.join('\n')).not.toContain('meu-segredo-123');
    expect(lines[1]).toBe(REDACTED);
  });

  it('limita a concorrência de processos', async () => {
    const file = script('short.mjs', `setTimeout(()=>{}, 300);`);
    const sup = new ProcessSupervisor(1);
    const t0 = Date.now();
    await Promise.all([sup.run({ executable: node, args: [file], cwd: tmp, env }), sup.run({ executable: node, args: [file], cwd: tmp, env })]);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(550);
  });
});

describe('executáveis', () => {
  it('encontra executáveis no PATH', () => {
    expect(findExecutable('node')).toBeTruthy();
    expect(findExecutable('nao-existe-agent-studio-xyz')).toBeNull();
  });

  it('interpreta shims cmd do npm e do pnpm', () => {
    const npmShim = [
      '@ECHO off',
      'GOTO start',
      ':find_dp0',
      'SET dp0=%~dp0',
      'EXIT /b',
      ':start',
      'SETLOCAL',
      'CALL :find_dp0',
      'IF EXIST "%dp0%\\node.exe" (',
      '  SET "_prog=%dp0%\\node.exe"',
      ') ELSE (',
      '  SET "_prog=node"',
      ')',
      'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js" %*',
    ].join('\r\n');
    const r = parseCmdShim(npmShim, 'C:\\npm');
    expect(r.script).toBe(path.normalize('C:\\npm\\node_modules\\@openai\\codex\\bin\\codex.js'));
    const exeShim = '@ECHO off\r\n"%~dp0\\node_modules\\pnpm\\pnpm.exe"   %*\r\n';
    expect(parseCmdShim(exeShim, 'C:\\npm').exe).toBe(path.normalize('C:\\npm\\node_modules\\pnpm\\pnpm.exe'));
  });

  it.runIf(process.platform === 'win32')('executa um shim .cmd sem shell (resolve para node + script)', async () => {
    const binDir = path.join(tmp, 'bin');
    mkdirSync(path.join(binDir, 'node_modules', 'fake'), { recursive: true });
    writeFileSync(path.join(binDir, 'node_modules', 'fake', 'cli.js'), `console.log('args=' + JSON.stringify(process.argv.slice(2)));`);
    writeFileSync(path.join(binDir, 'fakecli.cmd'), `@ECHO off\r\nSETLOCAL\r\nSET "_prog=node"\r\n"%_prog%" "%~dp0\\node_modules\\fake\\cli.js" %*\r\n`);
    const target = toSpawnTarget('fakecli', { ...process.env, PATH: `${binDir}${path.delimiter}${process.env.PATH}` });
    expect(target.prefixArgs[0]).toContain('cli.js');
    const sup = new ProcessSupervisor(1);
    const lines: string[] = [];
    const r = await sup.run(
      { executable: 'fakecli', args: ['a b', '&calc', '"x"'], cwd: tmp, env: { ...env, PATH: `${binDir}${path.delimiter}${env.PATH ?? env.Path}` } },
      { onLine: (_s, l) => lines.push(l) },
    );
    expect(r.exitCode).toBe(0);
    expect(lines[0]).toBe('args=["a b","&calc","\\"x\\""]');
  });
});

describe('redação e ambiente', () => {
  it('remove variáveis com aparência de segredo, exceto permitidas', () => {
    const e = buildChildEnv({ PATH: '/bin', OPENAI_API_KEY: 'x', GITHUB_TOKEN: 'y', HOME: '/h' }, ['OPENAI_API_KEY']);
    expect(e).toEqual({ PATH: '/bin', OPENAI_API_KEY: 'x', HOME: '/h' });
  });

  it('redige padrões comuns', () => {
    const r = new SecretRedactor();
    expect(r.redact('Authorization: Bearer abcdefghijklmnopqrstuvwxyz')).not.toContain('abcdefghijklmnop');
    expect(r.redact('ghp_abcdefghijklmnopqrstuvwxyz1234')).toBe(REDACTED);
    expect(r.redact('texto normal')).toBe('texto normal');
    expect(r.redactValue({ a: ['lin_api_abcdefghijklmnopqrstuvwxyz'] })).toEqual({ a: [REDACTED] });
  });
});

describe('path guard', () => {
  it('bloqueia escapes do diretório autorizado', () => {
    const root = path.join(tmp, 'root');
    mkdirSync(root, { recursive: true });
    expect(resolveInside(root, 'src/a.ts')).toBe(path.join(root, 'src', 'a.ts'));
    expect(() => resolveInside(root, '../fora')).toThrow(PathAccessError);
    expect(isInside(root, root)).toBe(true);
    expect(isInside(root, `${root}-irmao`)).toBe(false);
  });

  it.runIf(process.platform !== 'win32')('segue symlinks', () => {
    const root = path.join(tmp, 'root2');
    mkdirSync(root, { recursive: true });
    symlinkSync(os.tmpdir(), path.join(root, 'link'));
    expect(isInside(root, path.join(root, 'link'))).toBe(false);
  });
});

describe('concorrência', () => {
  it('semáforo respeita o limite e suporta cancelamento', async () => {
    const s = new Semaphore(1);
    const r1 = await s.acquire();
    const ac = new AbortController();
    const p = s.acquire(ac.signal);
    ac.abort(new Error('x'));
    await expect(p).rejects.toThrow('x');
    r1();
    expect(s.inUse).toBe(0);
  });

  it('lock de workspace: escritores exclusivos, leitores compartilhados', async () => {
    const locks = new WorkspaceLockManager();
    const order: string[] = [];
    const w1 = await locks.acquire('/repo', 'a', 'write');
    const pr = locks.acquire('/repo', 'b', 'read').then((rel) => (order.push('b'), rel));
    const pw = locks.acquire('/repo', 'c', 'write').then((rel) => (order.push('c'), rel));
    await new Promise((r) => setTimeout(r, 10));
    expect(order).toEqual([]);
    expect(locks.holders('/repo').writer).toBe('a');
    w1();
    const rb = await pr;
    expect(order).toEqual(['b']);
    rb();
    (await pw)();
    expect(order).toEqual(['b', 'c']);
    const r1 = await locks.acquire('/repo2', 'x', 'read');
    const r2 = await locks.acquire('/repo2', 'y', 'read');
    expect(locks.holders('/repo2').readers.sort()).toEqual(['x', 'y']);
    r1();
    r2();
  });
});
