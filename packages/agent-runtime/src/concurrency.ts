import path from 'node:path';

/** Semáforo assíncrono com cancelamento. */
export class Semaphore {
  private active = 0;
  private readonly queue: Array<{ resolve: () => void; reject: (e: unknown) => void }> = [];

  constructor(private limit: number) {}

  setLimit(limit: number): void {
    this.limit = Math.max(1, limit);
    this.drain();
  }

  get inUse(): number {
    return this.active;
  }

  get waiting(): number {
    return this.queue.length;
  }

  async acquire(signal?: AbortSignal): Promise<() => void> {
    if (signal?.aborted) throw signal.reason;
    if (this.active < this.limit) {
      this.active++;
      return this.releaser();
    }
    await new Promise<void>((resolve, reject) => {
      const entry = { resolve, reject };
      this.queue.push(entry);
      signal?.addEventListener(
        'abort',
        () => {
          const i = this.queue.indexOf(entry);
          if (i >= 0) {
            this.queue.splice(i, 1);
            reject(signal.reason);
          }
        },
        { once: true },
      );
    });
    return this.releaser();
  }

  private releaser(): () => void {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.active--;
      this.drain();
    };
  }

  private drain(): void {
    while (this.active < this.limit && this.queue.length > 0) {
      this.active++;
      this.queue.shift()!.resolve();
    }
  }
}

export type LockMode = 'read' | 'write';

interface LockState {
  readers: Set<string>;
  writer: string | null;
  queue: Array<{ owner: string; mode: LockMode; resolve: () => void; reject: (e: unknown) => void }>;
}

/**
 * Coordena acesso de agentes concorrentes a um mesmo workspace.
 * Agentes com escrita obtêm lock exclusivo do diretório do projeto; agentes somente leitura compartilham.
 * Evita que dois agentes modifiquem os mesmos arquivos simultaneamente sem coordenação.
 */
export class WorkspaceLockManager {
  private readonly locks = new Map<string, LockState>();

  private key(workspace: string): string {
    const p = path.resolve(workspace);
    return process.platform === 'win32' ? p.toLowerCase() : p;
  }

  async acquire(workspace: string, owner: string, mode: LockMode, signal?: AbortSignal): Promise<() => void> {
    const key = this.key(workspace);
    const state = this.locks.get(key) ?? { readers: new Set(), writer: null, queue: [] };
    this.locks.set(key, state);
    if (signal?.aborted) throw signal.reason;
    if (this.canGrant(state, mode) && state.queue.length === 0) {
      this.grant(state, owner, mode);
      return () => this.release(key, owner);
    }
    await new Promise<void>((resolve, reject) => {
      const entry = { owner, mode, resolve, reject };
      state.queue.push(entry);
      signal?.addEventListener(
        'abort',
        () => {
          const i = state.queue.indexOf(entry);
          if (i >= 0) {
            state.queue.splice(i, 1);
            reject(signal.reason);
          }
        },
        { once: true },
      );
    });
    return () => this.release(key, owner);
  }

  holders(workspace: string): { writer: string | null; readers: string[]; waiting: number } {
    const s = this.locks.get(this.key(workspace));
    return { writer: s?.writer ?? null, readers: [...(s?.readers ?? [])], waiting: s?.queue.length ?? 0 };
  }

  private canGrant(state: LockState, mode: LockMode): boolean {
    return mode === 'read' ? state.writer === null : state.writer === null && state.readers.size === 0;
  }

  private grant(state: LockState, owner: string, mode: LockMode): void {
    if (mode === 'write') state.writer = owner;
    else state.readers.add(owner);
  }

  private release(key: string, owner: string): void {
    const state = this.locks.get(key);
    if (!state) return;
    if (state.writer === owner) state.writer = null;
    state.readers.delete(owner);
    while (state.queue.length > 0 && this.canGrant(state, state.queue[0]!.mode)) {
      const next = state.queue.shift()!;
      this.grant(state, next.owner, next.mode);
      next.resolve();
      if (next.mode === 'write') break;
    }
    if (!state.writer && state.readers.size === 0 && state.queue.length === 0) this.locks.delete(key);
  }
}
