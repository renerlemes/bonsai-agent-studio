import { realpathSync } from 'node:fs';
import path from 'node:path';

export class PathAccessError extends Error {
  readonly code = 'PATH_NOT_ALLOWED';
  constructor(message: string) {
    super(message);
    this.name = 'PathAccessError';
  }
}

function normalize(p: string): string {
  const resolved = path.resolve(p);
  let real = resolved;
  try {
    real = realpathSync.native(resolved);
  } catch {
    // Caminho ainda não existe: usa a forma resolvida.
  }
  return process.platform === 'win32' ? real.toLowerCase() : real;
}

export function isInside(root: string, candidate: string): boolean {
  const r = normalize(root);
  const c = normalize(candidate);
  if (c === r) return true;
  const rel = path.relative(r, c);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

/**
 * Resolve `relative` dentro de `root`, seguindo symlinks, e falha se escapar.
 * Observação: isto restringe caminhos passados pelo Bonsai Agent Studio; não é uma sandbox do SO
 * (um processo filho ainda pode acessar outros caminhos por conta própria).
 */
export function resolveInside(root: string, relative: string): string {
  const target = path.resolve(root, relative);
  if (!isInside(root, target)) throw new PathAccessError(`Caminho fora do diretório autorizado: ${relative}`);
  return target;
}

export function assertAuthorized(roots: readonly string[], candidate: string): void {
  if (!roots.some((root) => isInside(root, candidate))) {
    throw new PathAccessError(`Diretório não autorizado: ${candidate}`);
  }
}
