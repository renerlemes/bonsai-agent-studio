import { accessSync, constants, existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

const isWindows = process.platform === 'win32';

export class ExecutableNotFoundError extends Error {
  readonly code = 'EXECUTABLE_NOT_FOUND';
  constructor(name: string) {
    super(`Executável não encontrado no PATH: ${name}`);
    this.name = 'ExecutableNotFoundError';
  }
}

export class UnsupportedLauncherError extends Error {
  readonly code = 'UNSUPPORTED_LAUNCHER';
  constructor(file: string) {
    super(
      `Não foi possível executar "${file}" sem shell. Arquivos .cmd/.bat só são suportados quando são shims do npm/pnpm ` +
        'apontando para um script Node ou .exe. Configure o caminho do executável real nas configurações.',
    );
    this.name = 'UnsupportedLauncherError';
  }
}

function isFile(p: string): boolean {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
}

function isExecutable(p: string): boolean {
  if (!isFile(p)) return false;
  if (isWindows) return true;
  try {
    accessSync(p, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** Localiza um executável (PATH + PATHEXT no Windows). Não usa shell. */
export function findExecutable(name: string, env: NodeJS.ProcessEnv = process.env): string | null {
  const exts = isWindows ? (env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean) : [''];
  const hasExt = isWindows && /\.[A-Za-z0-9]+$/.test(name);
  const candidatesFor = (base: string) => (hasExt ? [base] : isWindows ? exts.map((e) => base + e.toLowerCase()) : [base]);
  if (name.includes('/') || name.includes('\\') || path.isAbsolute(name)) {
    for (const c of [name, ...candidatesFor(name)]) if (isExecutable(c)) return path.resolve(c);
    return null;
  }
  const pathVar = env.PATH ?? env.Path ?? '';
  for (const dir of pathVar.split(path.delimiter).filter(Boolean)) {
    for (const c of candidatesFor(path.join(dir.replace(/^"|"$/g, ''), name))) {
      if (isExecutable(c)) return c;
    }
  }
  return null;
}

/** Interpreta shims .cmd gerados por npm/pnpm/cmd-shim e devolve o alvo real. */
export function parseCmdShim(content: string, shimDir: string): { script: string | null; exe: string | null } {
  const vars = new Map<string, string>();
  for (const m of content.matchAll(/^\s*SET\s+"?([A-Za-z_][\w]*)=([^"\r\n]*)"?\s*$/gim)) {
    const key = m[1]!.toUpperCase();
    if (!vars.has(key)) vars.set(key, m[2]!);
  }
  const dir = shimDir.endsWith('\\') || shimDir.endsWith('/') ? shimDir : `${shimDir}\\`;
  const expand = (s: string): string => {
    let out = s.replace(/%~dp0\\?/gi, dir).replace(/%dp0%\\?/gi, dir);
    for (let i = 0; i < 3; i++) {
      out = out.replace(/%([A-Za-z_][\w]*)%/g, (whole, v: string) => {
        const val = vars.get(v.toUpperCase());
        return val === undefined ? whole : val;
      });
      out = out.replace(/%~dp0\\?/gi, dir).replace(/%dp0%\\?/gi, dir);
    }
    return path.normalize(out);
  };
  const lines = content.split(/\r?\n/).filter((l) => l.includes('%*'));
  const line = lines[lines.length - 1];
  if (!line) return { script: null, exe: null };
  const tokens = [...line.matchAll(/"([^"]+)"/g)].map((m) => expand(m[1]!));
  const script = tokens.find((t) => /\.(c|m)?js$/i.test(t)) ?? null;
  const exe = tokens.find((t) => /\.exe$/i.test(t) && !/[\\/]node\.exe$/i.test(t)) ?? null;
  return { script, exe };
}

export interface SpawnTarget {
  command: string;
  /** Argumentos inseridos antes dos argumentos do usuário (ex.: caminho do script JS). */
  prefixArgs: string[];
  resolvedFrom: string;
}

/**
 * Converte um executável em algo que pode ser iniciado com `spawn(..., { shell: false })`.
 * No Windows, .cmd/.bat não podem ser iniciados sem shell; shims conhecidos são resolvidos.
 */
export function toSpawnTarget(executable: string, env: NodeJS.ProcessEnv = process.env): SpawnTarget {
  const resolved = findExecutable(executable, env);
  if (!resolved) throw new ExecutableNotFoundError(executable);
  if (!isWindows || !/\.(cmd|bat)$/i.test(resolved)) {
    return { command: resolved, prefixArgs: [], resolvedFrom: resolved };
  }
  const shimDir = path.dirname(resolved);
  const { script, exe } = parseCmdShim(readFileSync(resolved, 'utf8'), shimDir);
  if (exe && existsSync(exe)) return { command: exe, prefixArgs: [], resolvedFrom: resolved };
  if (script && existsSync(script)) {
    const localNode = path.join(shimDir, 'node.exe');
    const node = existsSync(localNode) ? localNode : findExecutable('node', env);
    if (!node) throw new ExecutableNotFoundError('node');
    return { command: node, prefixArgs: [script], resolvedFrom: resolved };
  }
  throw new UnsupportedLauncherError(resolved);
}
