import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';

/**
 * O aplicativo instalado usa a mesma pasta do `pnpm dev`.
 * Um instalador novo precisa abrir um banco vazio, uma vez; a execução seguinte conserva os dados.
 */
export function resetDatabaseForNewBuild(databasePath: string, packagedStamp: string | null, markerPath: string): void {
  if (!packagedStamp) return;
  let previous = '';
  try {
    const parsed = JSON.parse(readFileSync(markerPath, 'utf8')) as { id?: unknown };
    if (typeof parsed.id === 'string') previous = parsed.id;
  } catch {
    previous = '';
  }
  if (previous !== packagedStamp) {
    for (const suffix of ['', '-wal', '-shm']) {
      try {
        unlinkSync(databasePath + suffix);
      } catch {
        // O banco ainda não existe.
      }
    }
  }
  mkdirSync(path.dirname(markerPath), { recursive: true });
  writeFileSync(markerPath, JSON.stringify({ id: packagedStamp }) + '\n', 'utf8');
}

export function readBuildDate(file: string): string | null {
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as { builtAt?: unknown };
    return typeof parsed.builtAt === 'string' && !Number.isNaN(Date.parse(parsed.builtAt)) ? parsed.builtAt : null;
  } catch {
    return null;
  }
}

export function readBuildStamp(file: string): string | null {
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as { id?: unknown };
    return typeof parsed.id === 'string' && parsed.id.length > 0 ? parsed.id : null;
  } catch {
    return null;
  }
}
