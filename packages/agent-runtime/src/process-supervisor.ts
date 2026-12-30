import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import type { ProcessState } from '@bonsai-agent-studio/contracts';
import { Semaphore } from './concurrency';
import { toSpawnTarget } from './executables';
import { SecretRedactor } from './redact';

export interface SpawnSpec {
  executable: string;
  args: readonly string[];
  cwd: string;
  env: Record<string, string>;
  /** Conteúdo enviado ao stdin e então fechado. `null` mantém o stdin aberto (entrada interativa). */
  stdin?: string | null;
  timeoutMs?: number | null;
  maxOutputBytes?: number;
  label?: string;
}

export type OutputStream = 'stdout' | 'stderr';

export interface ProcessResult {
  id: string;
  state: Extract<ProcessState, 'exited' | 'killed' | 'failed_to_start' | 'timed_out'>;
  exitCode: number | null;
  signal: string | null;
  durationMs: number;
  stdoutBytes: number;
  stderrBytes: number;
  outputTruncated: boolean;
  error: string | null;
  reason: string | null;
}

export interface ProcessListeners {
  onLine?(stream: OutputStream, line: string): void;
  onStarted?(info: { id: string; pid: number | undefined; command: string; args: readonly string[] }): void;
  signal?: AbortSignal;
}

export interface ActiveProcessInfo {
  id: string;
  pid: number | undefined;
  label: string;
  command: string;
  cwd: string;
  state: ProcessState;
  startedAt: string;
}

const MAX_LINE = 64 * 1024;

class LineSplitter {
  private buffer = '';
  constructor(private readonly emit: (line: string) => void) {}
  push(chunk: string): void {
    this.buffer += chunk;
    let idx: number;
    while ((idx = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, idx).replace(/\r$/, '');
      this.buffer = this.buffer.slice(idx + 1);
      this.emit(line);
    }
    while (this.buffer.length > MAX_LINE) {
      this.emit(this.buffer.slice(0, MAX_LINE));
      this.buffer = this.buffer.slice(MAX_LINE);
    }
  }
  flush(): void {
    if (this.buffer.length > 0) this.emit(this.buffer.replace(/\r$/, ''));
    this.buffer = '';
  }
}

/** Encerra a árvore de processos (no Windows via taskkill, sem shell). */
export function killProcessTree(child: ChildProcess): void {
  if (child.pid === undefined || child.exitCode !== null) return;
  if (process.platform === 'win32') {
    const killer = spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore', shell: false });
    killer.on('error', () => child.kill());
  } else {
    try {
      process.kill(-child.pid, 'SIGTERM');
    } catch {
      child.kill('SIGTERM');
    }
    setTimeout(() => {
      if (child.exitCode === null) {
        try {
          process.kill(-child.pid!, 'SIGKILL');
        } catch {
          child.kill('SIGKILL');
        }
      }
    }, 3000).unref();
  }
}

/**
 * Supervisiona processos do SO: inicia sem shell, captura stdout/stderr por linha (com redação de segredos),
 * aplica timeout, cancelamento, limite de saída e limite global de concorrência.
 * Importante: o término do processo NÃO implica sucesso do trabalho — quem interpreta é o adapter/workflow.
 */
export class ProcessSupervisor extends EventEmitter {
  private readonly slots: Semaphore;
  private readonly active = new Map<string, { info: ActiveProcessInfo; child: ChildProcess }>();

  constructor(
    maxConcurrent: number,
    readonly redactor: SecretRedactor = new SecretRedactor(),
  ) {
    super();
    this.slots = new Semaphore(maxConcurrent);
  }

  setMaxConcurrent(n: number): void {
    this.slots.setLimit(n);
  }

  list(): ActiveProcessInfo[] {
    return [...this.active.values()].map((a) => ({ ...a.info }));
  }

  get queued(): number {
    return this.slots.waiting;
  }

  killAll(): void {
    for (const { child } of this.active.values()) killProcessTree(child);
  }

  async run(spec: SpawnSpec, listeners: ProcessListeners = {}): Promise<ProcessResult> {
    const id = randomUUID();
    const release = await this.slots.acquire(listeners.signal);
    try {
      return await this.runNow(id, spec, listeners);
    } finally {
      release();
    }
  }

  private runNow(id: string, spec: SpawnSpec, listeners: ProcessListeners): Promise<ProcessResult> {
    const started = Date.now();
    const maxBytes = spec.maxOutputBytes ?? 20 * 1024 * 1024;
    const base = { id, signal: null, stdoutBytes: 0, stderrBytes: 0, outputTruncated: false, reason: null };

    let target;
    try {
      target = toSpawnTarget(spec.executable, { ...process.env, PATH: spec.env.PATH ?? spec.env.Path ?? process.env.PATH });
    } catch (err) {
      return Promise.resolve({ ...base, state: 'failed_to_start', exitCode: null, durationMs: 0, error: err instanceof Error ? err.message : String(err) });
    }

    return new Promise<ProcessResult>((resolve) => {
      let child: ChildProcess;
      const args = [...target.prefixArgs, ...spec.args];
      try {
        child = spawn(target.command, args, {
          cwd: spec.cwd,
          env: spec.env,
          shell: false,
          windowsHide: true,
          detached: process.platform !== 'win32',
          stdio: ['pipe', 'pipe', 'pipe'],
        });
      } catch (err) {
        resolve({ ...base, state: 'failed_to_start', exitCode: null, durationMs: Date.now() - started, error: err instanceof Error ? err.message : String(err) });
        return;
      }

      const info: ActiveProcessInfo = {
        id,
        pid: child.pid,
        label: spec.label ?? spec.executable,
        command: target.command,
        cwd: spec.cwd,
        state: 'starting',
        startedAt: new Date(started).toISOString(),
      };
      this.active.set(id, { info, child });

      let stdoutBytes = 0;
      let stderrBytes = 0;
      let truncated = false;
      let finalState: ProcessResult['state'] | null = null;
      let reason: string | null = null;
      let spawnError: string | null = null;
      let settled = false;

      const emitLine = (stream: OutputStream) => (line: string) => listeners.onLine?.(stream, this.redactor.redact(line));
      const outSplit = new LineSplitter(emitLine('stdout'));
      const errSplit = new LineSplitter(emitLine('stderr'));

      const onData = (stream: OutputStream, splitter: LineSplitter) => (chunk: Buffer) => {
        if (stream === 'stdout') stdoutBytes += chunk.length;
        else stderrBytes += chunk.length;
        if (stdoutBytes + stderrBytes > maxBytes) {
          if (!truncated) {
            truncated = true;
            finalState = 'killed';
            reason = `Limite de saída excedido (${maxBytes} bytes)`;
            killProcessTree(child);
          }
          return;
        }
        splitter.push(chunk.toString('utf8'));
      };
      child.stdout?.on('data', onData('stdout', outSplit));
      child.stderr?.on('data', onData('stderr', errSplit));

      child.once('spawn', () => {
        info.state = 'running';
        this.emit('changed');
        listeners.onStarted?.({ id, pid: child.pid, command: target.command, args });
        if (spec.stdin !== null && spec.stdin !== undefined) {
          child.stdin?.end(spec.stdin);
        } else if (spec.stdin === undefined) {
          child.stdin?.end();
        }
      });
      child.stdin?.on('error', () => undefined);

      const timer =
        spec.timeoutMs && spec.timeoutMs > 0
          ? setTimeout(() => {
              finalState = 'timed_out';
              reason = `Tempo limite de ${spec.timeoutMs} ms excedido`;
              killProcessTree(child);
            }, spec.timeoutMs)
          : null;

      const onAbort = () => {
        if (finalState === null) {
          finalState = 'killed';
          reason = listeners.signal?.reason instanceof Error ? listeners.signal.reason.message : 'Cancelado';
        }
        killProcessTree(child);
      };
      if (listeners.signal?.aborted) onAbort();
      listeners.signal?.addEventListener('abort', onAbort, { once: true });

      const finish = (exitCode: number | null, signal: NodeJS.Signals | null) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        listeners.signal?.removeEventListener('abort', onAbort);
        outSplit.flush();
        errSplit.flush();
        this.active.delete(id);
        this.emit('changed');
        const state: ProcessResult['state'] = spawnError ? 'failed_to_start' : (finalState ?? 'exited');
        resolve({
          id,
          state,
          exitCode,
          signal,
          durationMs: Date.now() - started,
          stdoutBytes,
          stderrBytes,
          outputTruncated: truncated,
          error: spawnError,
          reason,
        });
      };

      child.once('error', (err) => {
        spawnError = err.message;
        if (child.pid === undefined) finish(null, null);
      });
      child.once('close', (code, signal) => finish(code, signal));
    });
  }
}
