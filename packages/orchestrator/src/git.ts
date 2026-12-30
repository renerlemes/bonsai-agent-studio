import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { buildChildEnv, resolveInside, type ProcessSupervisor } from '@bonsai-agent-studio/agent-runtime';
import type { ChangedFile, GitFileChange, RepositoryInfo } from '@bonsai-agent-studio/contracts';
import { readdirSync } from 'node:fs';

export function isGitRepo(dir: string): boolean {
  return existsSync(path.join(dir, '.git'));
}

/** O Git aceita a pasta como árvore de trabalho. Um `.git` vazio ou inválido não conta. */
export async function gitRecognizesWorkTree(supervisor: ProcessSupervisor, dir: string): Promise<boolean> {
  if (!isGitRepo(dir)) return false;
  const r = await git(supervisor, dir, ['rev-parse', '--is-inside-work-tree']);
  return r.ok && r.lines.some((line) => line.trim() === 'true');
}

interface GitOptions {
  timeoutMs?: number;
  extraEnv?: Record<string, string>;
}

async function git(supervisor: ProcessSupervisor, cwd: string, args: string[], maxOutputBytes = 5 * 1024 * 1024, options: GitOptions = {}): Promise<{ ok: boolean; lines: string[]; error: string | null }> {
  const lines: string[] = [];
  const stderr: string[] = [];
  const r = await supervisor.run(
    {
      executable: 'git',
      args: ['--literal-pathspecs', '-c', 'core.quotepath=false', ...args],
      cwd,
      env: buildChildEnv(process.env, [], options.extraEnv ?? {}),
      timeoutMs: options.timeoutMs ?? 30_000,
      maxOutputBytes,
      label: `git ${args[0]}`,
    },
    {
      onLine: (s, l) => {
        if (s === 'stdout') lines.push(l);
        else if (l.trim()) stderr.push(l);
      },
    },
  );
  const detail = stderr.join('\n').trim();
  const failed = r.error ?? (r.exitCode !== 0 ? `git saiu com código ${r.exitCode}${detail ? `: ${detail}` : ''}` : null);
  return { ok: r.state === 'exited' && r.exitCode === 0, lines, error: failed };
}

/** Arquivos alterados segundo `git status --porcelain`. */
export async function changedFiles(supervisor: ProcessSupervisor, projectPath: string): Promise<{ isGitRepo: boolean; files: ChangedFile[] }> {
  if (!isGitRepo(projectPath)) return { isGitRepo: false, files: [] };
  const r = await git(supervisor, projectPath, ['status', '--porcelain=v1', '--untracked-files=all']);
  if (!r.ok) {
    if (r.error?.includes('not a git repository')) return { isGitRepo: false, files: [] };
    throw new Error(`Falha ao consultar o git: ${r.error ?? 'erro desconhecido'}`);
  }
  const unquote = (p: string): string => p.replace(/^"|"$/g, '');
  const files = r.lines
    .filter((l) => l.length > 3)
    .map((l): ChangedFile => {
      const index = l[0]!;
      const worktree = l[1]!;
      let file = l.slice(3);
      let fromPath: string | null = null;
      if ((index === 'R' || index === 'C') && file.includes(' -> ')) {
        const [from, to] = file.split(' -> ') as [string, string];
        fromPath = unquote(from);
        file = to;
      }
      return {
        path: unquote(file),
        status: l.slice(0, 2).trim() || '?',
        fromPath,
        staged: index !== ' ' && index !== '?' && worktree === ' ',
      };
    });
  return { isGitRepo: true, files };
}

async function pendingChange(supervisor: ProcessSupervisor, projectPath: string, relativePath: string): Promise<ChangedFile> {
  resolveInside(projectPath, relativePath);
  const { isGitRepo: repo, files } = await changedFiles(supervisor, projectPath);
  if (!repo) throw new Error('A pasta do projeto não é um repositório Git.');
  const entry = files.find((f) => f.path === relativePath);
  if (!entry) throw new Error(`O arquivo não está entre as alterações pendentes: ${relativePath}`);
  return entry;
}

async function runOrThrow(supervisor: ProcessSupervisor, cwd: string, args: string[], options: GitOptions = {}): Promise<void> {
  const r = await git(supervisor, cwd, args, undefined, options);
  if (!r.ok) throw new Error(`git ${args[0]} falhou: ${r.error ?? 'erro desconhecido'}`);
}

/** Aceita a alteração adicionando-a ao índice (`git add`). Não altera o conteúdo do arquivo. */
export async function acceptFile(supervisor: ProcessSupervisor, projectPath: string, relativePath: string): Promise<ChangedFile> {
  const entry = await pendingChange(supervisor, projectPath, relativePath);
  await runOrThrow(supervisor, projectPath, ['add', '-A', '--', entry.path, ...(entry.fromPath ? [entry.fromPath] : [])]);
  return entry;
}

/**
 * Rejeita a alteração restaurando o arquivo para o HEAD (índice e árvore de trabalho).
 * Arquivos não rastreados são removidos com `git clean -f`. Ação destrutiva: confirmar antes.
 */
export async function rejectFile(supervisor: ProcessSupervisor, projectPath: string, relativePath: string): Promise<ChangedFile> {
  const entry = await pendingChange(supervisor, projectPath, relativePath);
  if (entry.status === '??') {
    await runOrThrow(supervisor, projectPath, ['clean', '-f', '--', entry.path]);
    return entry;
  }
  const head = await git(supervisor, projectPath, ['rev-parse', '--verify', '--quiet', 'HEAD']);
  if (!head.ok) throw new Error('O repositório ainda não tem commits; não há versão para restaurar.');
  await runOrThrow(supervisor, projectPath, ['restore', '--source=HEAD', '--staged', '--worktree', '--', entry.path, ...(entry.fromPath ? [entry.fromPath] : [])]);
  return entry;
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

/** Alterações separadas como no Git: o que está no índice (staged) e o que só está na árvore de trabalho (unstaged). Um arquivo pode estar nos dois. */
export async function workingChanges(supervisor: ProcessSupervisor, projectPath: string): Promise<{ isGitRepo: boolean; staged: GitFileChange[]; unstaged: GitFileChange[] }> {
  if (!isGitRepo(projectPath)) return { isGitRepo: false, staged: [], unstaged: [] };
  const r = await git(supervisor, projectPath, ['status', '--porcelain=v1', '--untracked-files=all']);
  if (!r.ok) {
    if (r.error?.includes('not a git repository')) return { isGitRepo: false, staged: [], unstaged: [] };
    throw new Error(`Falha ao consultar o git: ${r.error ?? 'erro desconhecido'}`);
  }
  const unquote = (p: string): string => p.replace(/^"|"$/g, '');
  const staged: GitFileChange[] = [];
  const unstaged: GitFileChange[] = [];
  for (const line of r.lines) {
    if (line.length <= 3) continue;
    const index = line[0]!;
    const worktree = line[1]!;
    let file = line.slice(3);
    let fromPath: string | null = null;
    if ((index === 'R' || index === 'C') && file.includes(' -> ')) {
      const [from, to] = file.split(' -> ') as [string, string];
      fromPath = unquote(from);
      file = to;
    }
    const filePath = unquote(file);
    if (index === '?') {
      unstaged.push({ path: filePath, fromPath: null, status: '?' });
      continue;
    }
    if (index !== ' ') staged.push({ path: filePath, fromPath, status: index });
    if (worktree !== ' ') unstaged.push({ path: filePath, fromPath: null, status: worktree });
  }
  return { isGitRepo: true, staged, unstaged };
}

async function hasHead(supervisor: ProcessSupervisor, projectPath: string): Promise<boolean> {
  return (await git(supervisor, projectPath, ['rev-parse', '--verify', '--quiet', 'HEAD'])).ok;
}

async function findChange(supervisor: ProcessSupervisor, projectPath: string, relativePath: string, side: 'staged' | 'unstaged'): Promise<GitFileChange> {
  resolveInside(projectPath, relativePath);
  const changes = await workingChanges(supervisor, projectPath);
  if (!changes.isGitRepo) throw new Error('A pasta do projeto não é um repositório Git.');
  const entry = changes[side].find((f) => f.path === relativePath);
  if (!entry) throw new Error(`O arquivo não está entre as alterações ${side === 'staged' ? 'staged' : 'unstaged'}: ${relativePath}`);
  return entry;
}

/** Leva as alterações da árvore de trabalho para o índice (`git add`). */
export async function stageFile(supervisor: ProcessSupervisor, projectPath: string, relativePath: string): Promise<GitFileChange> {
  const entry = await findChange(supervisor, projectPath, relativePath, 'unstaged');
  await runOrThrow(supervisor, projectPath, ['add', '-A', '--', entry.path]);
  return entry;
}

/** Tira o arquivo do índice sem mexer na árvore de trabalho. */
export async function unstageFile(supervisor: ProcessSupervisor, projectPath: string, relativePath: string): Promise<GitFileChange> {
  const entry = await findChange(supervisor, projectPath, relativePath, 'staged');
  const paths = [entry.path, ...(entry.fromPath ? [entry.fromPath] : [])];
  if (await hasHead(supervisor, projectPath)) await runOrThrow(supervisor, projectPath, ['restore', '--staged', '--', ...paths]);
  else await runOrThrow(supervisor, projectPath, ['rm', '--cached', '--quiet', '--', ...paths]);
  return entry;
}

/**
 * Descarta as alterações da árvore de trabalho, voltando à versão do índice. O que está staged fica como está.
 * Arquivo não rastreado é apagado (`git clean -f`). Ação destrutiva: confirmar antes.
 */
export async function discardFile(supervisor: ProcessSupervisor, projectPath: string, relativePath: string): Promise<GitFileChange> {
  const entry = await findChange(supervisor, projectPath, relativePath, 'unstaged');
  if (entry.status === '?') await runOrThrow(supervisor, projectPath, ['clean', '-f', '--', entry.path]);
  else await runOrThrow(supervisor, projectPath, ['restore', '--worktree', '--', entry.path]);
  return entry;
}

/** Grava o que está em Staged num commit. Não inclui arquivos unstaged. Mensagem e argumentos vão separados, sem shell. */
export async function commitStaged(supervisor: ProcessSupervisor, projectPath: string, subject: string, description: string): Promise<{ hash: string | null }> {
  const title = subject.trim();
  if (!title) throw new Error('Informe o assunto do commit.');
  const changes = await workingChanges(supervisor, projectPath);
  if (!changes.isGitRepo) throw new Error('A pasta do projeto não é um repositório Git.');
  if (changes.staged.length === 0) throw new Error('Não há arquivos em Staged para commitar.');
  const body = description.trim();
  await runOrThrow(supervisor, projectPath, ['commit', '-m', title, ...(body ? ['-m', body] : [])]);
  const head = await git(supervisor, projectPath, ['rev-parse', '--short', 'HEAD']);
  return { hash: head.ok ? (head.lines[0]?.trim() ?? null) : null };
}

/**
 * Envia o branch atual. Sem upstream, usa `-u` com o remoto `origin` ou, se houver só um, com ele.
 * Nunca pergunta usuário e senha no terminal (`GIT_TERMINAL_PROMPT=0`); a autenticação fica por conta do credential helper do Git.
 */
export async function pushCurrent(supervisor: ProcessSupervisor, projectPath: string): Promise<void> {
  const options: GitOptions = { timeoutMs: 120_000, extraEnv: { GIT_TERMINAL_PROMPT: '0' } };
  const upstream = await git(supervisor, projectPath, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}']);
  if (upstream.ok) {
    await runOrThrow(supervisor, projectPath, ['push'], options);
    return;
  }
  const remotes = (await git(supervisor, projectPath, ['remote'])).lines.map((l) => l.trim()).filter(Boolean);
  if (remotes.length === 0) throw new Error('O repositório não tem um remoto configurado para o push.');
  const remote = remotes.includes('origin') ? 'origin' : remotes.length === 1 ? remotes[0]! : null;
  if (!remote) throw new Error('O branch não tem upstream e há mais de um remoto. Configure o upstream no Git.');
  await runOrThrow(supervisor, projectPath, ['push', '-u', remote, 'HEAD'], options);
}

/** Diff de um lado: staged compara índice com HEAD; unstaged compara árvore de trabalho com o índice. */
export async function sideDiff(supervisor: ProcessSupervisor, projectPath: string, relativePath: string, side: 'staged' | 'unstaged'): Promise<{ diff: string; truncated: boolean }> {
  const abs = resolveInside(projectPath, relativePath);
  if (side === 'unstaged') {
    const status = await git(supervisor, projectPath, ['status', '--porcelain=v1', '--untracked-files=all', '--', relativePath]);
    if (status.lines.some((l) => l.startsWith('??'))) {
      if (!existsSync(abs) || !statSync(abs).isFile()) return { diff: '', truncated: false };
      const content = readFileSync(abs, 'utf8');
      const truncated = content.length > MAX_DIFF;
      const body = (truncated ? content.slice(0, MAX_DIFF) : content)
        .split('\n')
        .map((l) => `+${l}`)
        .join('\n');
      return { diff: `--- /dev/null\n+++ b/${relativePath}\n${body}`, truncated };
    }
  }
  const args = side === 'staged' ? ['diff', '--cached', '--', relativePath] : ['diff', '--', relativePath];
  const r = await git(supervisor, projectPath, args, MAX_DIFF * 2);
  if (!r.ok) throw new Error(`git diff falhou: ${r.error ?? 'erro desconhecido'}`);
  const diff = r.lines.join('\n');
  return { diff: diff.length > MAX_DIFF ? diff.slice(0, MAX_DIFF) : diff, truncated: diff.length > MAX_DIFF };
}

/** Branches locais e o branch atual (`null` com HEAD solto). */
export async function listBranches(supervisor: ProcessSupervisor, projectPath: string): Promise<{ current: string | null; branches: string[] }> {
  if (!isGitRepo(projectPath)) throw new Error('A pasta do projeto não é um repositório Git.');
  const current = await git(supervisor, projectPath, ['symbolic-ref', '--short', '-q', 'HEAD']);
  const list = await git(supervisor, projectPath, ['for-each-ref', '--format=%(refname:short)', '--sort=refname', 'refs/heads']);
  if (!list.ok) throw new Error(`Falha ao listar os branches: ${list.error ?? 'erro desconhecido'}`);
  return { current: current.ok ? (current.lines[0]?.trim() || null) : null, branches: list.lines.map((l) => l.trim()).filter(Boolean) };
}

/**
 * Troca para um branch existente ou cria um novo a partir do atual (`git switch`). As alterações locais acompanham a troca;
 * se conflitarem com o destino, o Git recusa e a mensagem dele é repassada.
 */
export async function switchBranch(supervisor: ProcessSupervisor, projectPath: string, name: string, create: boolean): Promise<{ branch: string }> {
  const branch = name.trim();
  if (!isGitRepo(projectPath)) throw new Error('A pasta do projeto não é um repositório Git.');
  // Nome começando com "-" seria lido como opção pelo Git.
  if (!branch || branch.startsWith('-') || !(await git(supervisor, projectPath, ['check-ref-format', '--branch', branch])).ok) {
    throw new Error(`Nome de branch inválido: ${branch}`);
  }
  const existing = (await listBranches(supervisor, projectPath)).branches;
  if (create && existing.includes(branch)) throw new Error(`Já existe um branch chamado ${branch}.`);
  if (!create && !existing.includes(branch)) throw new Error(`O branch ${branch} não existe.`);
  await runOrThrow(supervisor, projectPath, create ? ['switch', '-c', branch] : ['switch', branch]);
  return { branch };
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
