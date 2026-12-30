import { accessSync, constants, existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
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
        'apontando para um script Node ou .exe. O executável real precisa estar no PATH.',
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
  const content = readFileSync(resolved, 'utf8');
  const { script, exe } = parseCmdShim(content, shimDir);
  if (exe && existsSync(exe)) return { command: exe, prefixArgs: [], resolvedFrom: resolved };
  if (script && existsSync(script)) {
    const localNode = path.join(shimDir, 'node.exe');
    const node = existsSync(localNode) ? localNode : findExecutable('node', env);
    if (!node) throw new ExecutableNotFoundError('node');
    return { command: node, prefixArgs: [script], resolvedFrom: resolved };
  }
  const versioned = resolveCursorAgentLauncher(content, shimDir);
  if (versioned) return { command: versioned.node, prefixArgs: [versioned.index], resolvedFrom: resolved };
  throw new UnsupportedLauncherError(resolved);
}

const CURSOR_VERSION_DIR = /^\d{4}\.\d{1,2}\.\d{1,2}(-\d{2}-\d{2}-\d{2})?-[a-f0-9]+$/;

/**
 * Launcher do instalador oficial do Cursor CLI no Windows: `cursor-agent.cmd` chama `cursor-agent.ps1`, que roda
 * `versions\<versão mais recente>\node.exe index.js`. Vai direto ao node: sem PowerShell e sem reinterpretar os argumentos.
 * Só vale para launchers que apontam para `cursor-agent.ps1` e têm a pasta `versions` ao lado.
 */
function resolveCursorAgentLauncher(content: string, shimDir: string): { node: string; index: string } | null {
  if (!/cursor-agent\.ps1/i.test(content)) return null;
  const versionsDir = path.join(shimDir, 'versions');
  let names: string[];
  try {
    names = readdirSync(versionsDir, { withFileTypes: true })
      .filter((d) => d.isDirectory() && CURSOR_VERSION_DIR.test(d.name))
      .map((d) => d.name);
  } catch {
    return null;
  }
  const dateKey = (name: string): number => {
    const [year = 0, month = 0, day = 0] = (name.split('-')[0] ?? '').split('.').map(Number);
    return year * 10000 + month * 100 + day;
  };
  names.sort((a, b) => dateKey(b) - dateKey(a));
  for (const name of names) {
    const node = path.join(versionsDir, name, 'node.exe');
    const index = path.join(versionsDir, name, 'index.js');
    if (existsSync(node) && existsSync(index)) return { node, index };
  }
  return null;
}
