import { existsSync, lstatSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildChildEnv, findExecutable, type ProcessSupervisor } from '@bonsai-agent-studio/agent-runtime';
import type { AppToolId, AppToolStatus } from '@bonsai-agent-studio/contracts';

/** Pastas onde o instalador do Git para Windows grava o `git.exe` (https://git-scm.com/download/win). */
function windowsGitCandidates(env: NodeJS.ProcessEnv): string[] {
  const roots = [env.ProgramFiles, env['ProgramFiles(x86)'], env.LOCALAPPDATA ? path.join(env.LOCALAPPDATA, 'Programs') : undefined];
  return roots.filter((root): root is string => Boolean(root)).map((root) => path.join(root, 'Git', 'cmd', 'git.exe'));
}

/**
 * Localiza o `git`. Logo depois da instalação o PATH deste processo ainda é o antigo,
 * então no Windows também procuramos nas pastas padrão e acrescentamos a pasta ao PATH do processo.
 */
export function locateGit(env: NodeJS.ProcessEnv = process.env): string | null {
  const onPath = findExecutable('git', env);
  if (onPath) return onPath;
  if (process.platform !== 'win32') return null;
  const found = windowsGitCandidates(env).find((candidate) => existsSync(candidate));
  if (!found) return null;
  const dir = path.dirname(found);
  const key = Object.keys(process.env).find((name) => name.toUpperCase() === 'PATH') ?? 'PATH';
  process.env[key] = `${dir}${path.delimiter}${process.env[key] ?? ''}`;
  return found;
}

/**
 * O `winget.exe` é um alias de execução do Windows: `stat` falha nele e o ProcessSupervisor
 * não consegue iniciá-lo pelo nome. Por isso só conferimos a existência (via `lstat`) e o chamamos pelo PowerShell.
 * https://learn.microsoft.com/windows/package-manager/winget/
 */
function wingetAvailable(env: NodeJS.ProcessEnv): boolean {
  if (process.platform !== 'win32' || !env.LOCALAPPDATA) return false;
  try {
    lstatSync(path.join(env.LOCALAPPDATA, 'Microsoft', 'WindowsApps', 'winget.exe'));
    return true;
  } catch {
    return false;
  }
}

const GIT_DOCS_URL = 'https://git-scm.com/downloads';

export async function detectAppTools(supervisor: ProcessSupervisor, env: NodeJS.ProcessEnv = process.env): Promise<AppToolStatus[]> {
  return [await detectGit(supervisor, env)];
}

async function detectGit(supervisor: ProcessSupervisor, env: NodeJS.ProcessEnv): Promise<AppToolStatus> {
  const executablePath = locateGit(env);
  const manageable = wingetAvailable(env);
  const base: AppToolStatus = {
    appId: 'git',
    displayName: 'Git',
    description: 'Controle de versão usado para mostrar as alterações dos projetos.',
    installed: false,
    executablePath: null,
    version: null,
    manageable,
    installHint:
      manageable
        ? null
        : process.platform === 'win32'
          ? 'O winget não foi encontrado. Instale o Git pelo site oficial: https://git-scm.com/download/win'
          : `A instalação automática só está disponível no Windows. Instale o Git pelo site oficial: ${GIT_DOCS_URL}`,
    docsUrl: GIT_DOCS_URL,
  };
  if (!executablePath) return base;
  const lines: string[] = [];
  const result = await supervisor.run(
    { executable: executablePath, args: ['--version'], cwd: os.homedir(), env: buildChildEnv(process.env), timeoutMs: 15_000, maxOutputBytes: 64 * 1024, label: 'git --version' },
    { onLine: (stream, line) => {
      if (stream === 'stdout' && line.trim()) lines.push(line.trim());
    } },
  );
  if (result.state !== 'exited' || result.exitCode !== 0) return { ...base, installed: false, executablePath };
  // Saída esperada: "git version 2.47.1.windows.1".
  const version = (lines[0] ?? '').replace(/^git version\s+/i, '').trim() || null;
  return { ...base, installed: true, executablePath, version };
}

/** Instala o Git no Windows com `winget install --id Git.Git -e --source winget` (https://git-scm.com/download/win). */
export async function installAppTool(appId: AppToolId, supervisor: ProcessSupervisor, env: NodeJS.ProcessEnv = process.env): Promise<{ ok: boolean; message: string }> {
  if (appId !== 'git') return { ok: false, message: 'Aplicativo desconhecido.' };
  if (locateGit(env)) return { ok: true, message: 'O Git já está instalado.' };
  if (process.platform !== 'win32') {
    return { ok: false, message: `A instalação automática só está disponível no Windows. Instale o Git pelo site oficial: ${GIT_DOCS_URL}` };
  }
  if (!wingetAvailable(env)) {
    return { ok: false, message: 'O winget não foi encontrado. Instale o Git pelo site oficial: https://git-scm.com/download/win' };
  }
  const lines: string[] = [];
  const result = await supervisor.run(
    {
      executable: 'powershell',
      args: [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        'winget install --id Git.Git -e --source winget --silent --accept-package-agreements --accept-source-agreements',
      ],
      cwd: os.homedir(),
      env: buildChildEnv(env),
      timeoutMs: 15 * 60 * 1000,
      maxOutputBytes: 1024 * 1024,
      label: 'winget install Git.Git',
    },
    {
      onLine: (_stream, line) => {
        if (!line.trim()) return;
        lines.push(line.trim());
        if (lines.length > 30) lines.shift();
      },
    },
  );
  if (result.state === 'exited' && result.exitCode === 0) {
    if (!locateGit(env)) return { ok: false, message: 'A instalação terminou, mas o Git não foi encontrado. Reinicie o aplicativo e tente de novo.' };
    return { ok: true, message: 'Git instalado.' };
  }
  const detail = lines
    .filter((line) => /[A-Za-zÀ-ÿ]{3}/.test(line))
    .slice(-3)
    .join(' ');
  const why = detail || result.error || result.reason || `O winget terminou com código ${result.exitCode ?? 'desconhecido'}.`;
  return { ok: false, message: why.slice(0, 400) };
}
