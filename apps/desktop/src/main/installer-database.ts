import { readFileSync } from 'node:fs';

/** Data de geração do instalador, gravada pelo workflow em `build-stamp.json`. */
export function readBuildDate(file: string): string | null {
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as { builtAt?: unknown };
    return typeof parsed.builtAt === 'string' && !Number.isNaN(Date.parse(parsed.builtAt)) ? parsed.builtAt : null;
  } catch {
    return null;
  }
}
