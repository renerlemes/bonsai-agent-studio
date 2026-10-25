import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { buildChildEnv, resolveInside, type ProcessSupervisor } from '@agent-studio/agent-runtime';
import type { ChangedFile, RepositoryInfo } from '@agent-studio/contracts';
import { readdirSync } from 'node:fs';

export function isGitRepo(dir: string): boolean {
  return existsSync(path.join(dir, '.git'));
}

async function git(supervisor: ProcessSupervisor, cwd: string, args: string[], maxOutputBytes = 5 * 1024 * 1024): Promise<{ ok: boolean; lines: string[]; error: string | null }> {
  const lines: string[] = [];
  const r = await supervisor.run(
    { executable: 'git', args: ['-c', 'core.quotepath=false', ...args], cwd, env: buildChildEnv(process.env), timeoutMs: 30_000, maxOutputBytes, label: `git ${args[0]}` },
    { onLine: (s, l) => s === 'stdout' && lines.push(l) },
  );
  return { ok: r.state === 'exited' && r.exitCode === 0, lines, error: r.error ?? (r.exitCode !== 0 ? `git saiu com código ${r.exitCode}` : null) };
}

/** Arquivos alterados segundo `git status --porcelain`. */
export async function changedFiles(supervisor: ProcessSupervisor, projectPath: string): Promise<{ isGitRepo: boolean; files: ChangedFile[] }> {
  if (!isGitRepo(projectPath)) return { isGitRepo: false, files: [] };
  const r = await git(supervisor, projectPath, ['status', '--porcelain=v1', '--untracked-files=all']);
  if (!r.ok) throw new Error(`Falha ao consultar o git: ${r.error ?? 'erro desconhecido'}`);
  const files = r.lines
    .filter((l) => l.length > 3)
    .map((l) => {
      const status = l.slice(0, 2).trim() || '?';
      let file = l.slice(3);
      if (file.includes(' -> ')) file = file.split(' -> ')[1]!;
      return { path: file.replace(/^"|"$/g, ''), status };
    });
  return { isGitRepo: true, files };
}

const MAX_DIFF = 400 * 1024;

/** Diff de um arquivo (rastreado via `git diff HEAD`; não rastreado exibido como conteúdo novo). */
export async function fileDiff(supervisor: ProcessSupervisor, projectPath: string, relativePath: string): Promise<{ diff: string; truncated: boolean }> {
  const abs = resolveInside(projectPath, relativePath);
  const status = await git(supervisor, projectPath, ['status', '--porcelain=v1', '--', relativePath]);
  const untracked = status.lines.some((l) => l.startsWith('??'));
  if (untracked) {
    if (!existsSync(abs) || !statSync(abs).isFile()) return { diff: '', truncated: false };
    const content = readFileSync(abs, 'utf8');
    const truncated = content.length > MAX_DIFF;
    const body = (truncated ? content.slice(0, MAX_DIFF) : content)
      .split('\n')
      .map((l) => `+${l}`)
      .join('\n');
    return { diff: `--- /dev/null\n+++ b/${relativePath}\n${body}`, truncated };
  }
  const r = await git(supervisor, projectPath, ['diff', 'HEAD', '--', relativePath], MAX_DIFF * 2);
  const diff = r.lines.join('\n');
  return { diff: diff.length > MAX_DIFF ? diff.slice(0, MAX_DIFF) : diff, truncated: diff.length > MAX_DIFF };
}

async function currentBranch(supervisor: ProcessSupervisor, dir: string): Promise<string | null> {
  const r = await git(supervisor, dir, ['rev-parse', '--abbrev-ref', 'HEAD']);
  return r.ok ? (r.lines[0] ?? null) : null;
}

/** Repositórios Git na pasta do projeto (raiz e até 2 níveis abaixo). */
export async function findRepositories(supervisor: ProcessSupervisor, projectPath: string): Promise<RepositoryInfo[]> {
  const found: string[] = [];
  const skip = new Set(['node_modules', '.git', 'dist', 'build', 'out', '.venv', 'target']);
  const walk = (dir: string, depth: number) => {
    if (isGitRepo(dir)) found.push(dir);
    if (depth >= 2) return;
    let entries: string[] = [];
    try {
      entries = readdirSync(dir, { withFileTypes: true })
        .filter((d) => d.isDirectory() && !skip.has(d.name) && !d.name.startsWith('.'))
        .map((d) => d.name);
    } catch {
      return;
    }
    for (const e of entries.slice(0, 200)) walk(path.join(dir, e), depth + 1);
  };
  walk(projectPath, 0);
  const repos: RepositoryInfo[] = [];
  for (const dir of found.slice(0, 50)) {
    const rel = path.relative(projectPath, dir) || '.';
    repos.push({ path: dir, relativePath: rel, name: path.basename(dir), branch: await currentBranch(supervisor, dir), isRoot: rel === '.' });
  }
  return repos;
}
