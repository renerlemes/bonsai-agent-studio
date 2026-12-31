import { existsSync, lstatSync, renameSync, rmSync, unlinkSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildChildEnv, findExecutable, type ProcessResult, type ProcessSupervisor } from '@bonsai-agent-studio/agent-runtime';
import type { AdapterStatus, AuthState } from '@bonsai-agent-studio/contracts';
import type { AgentAdapter, AgentEvent, AgentInvocationRequest, ResultInterpretation } from './types';

export interface AgentRunOptions {
  executable?: string | null;
  signal?: AbortSignal;
  timeoutMs?: number | null;
  maxOutputBytes?: number;
  baseEnv?: NodeJS.ProcessEnv;
  onEvent?(event: AgentEvent): void | Promise<void>;
  onProcessStarted?(info: { pid: number | undefined; command: string; args: readonly string[] }): void;
}

export interface AgentRunResult {
  process: ProcessResult;
  interpretation: ResultInterpretation;
  finalText: string | null;
  sessionId: string | null;
  filesChanged: string[];
  toolCalls: number;
  usage: Record<string, unknown> | null;
  errors: string[];
}

/** Executa uma CLI de agente via ProcessSupervisor e normaliza seus eventos. */
export async function runAgentProcess(adapter: AgentAdapter, req: AgentInvocationRequest, supervisor: ProcessSupervisor, opts: AgentRunOptions = {}): Promise<AgentRunResult> {
  const invocation = adapter.buildInvocation(req);
  const env = buildChildEnv(opts.baseEnv ?? process.env, invocation.envAllow, invocation.env);
  const parser = adapter.createParser();
  let finalText: string | null = null;
  let finalOk: boolean | null = null;
  let lastMessage: string | null = null;
  let sessionId: string | null = null;
  let usage: Record<string, unknown> | null = null;
  let toolCalls = 0;
  const files = new Set<string>();
  const fatalErrors: string[] = [];
  const errors: string[] = [];
  let gate: Promise<void> = Promise.resolve();

  const handle = (e: AgentEvent) => {
    switch (e.kind) {
      case 'session':
        sessionId = e.sessionId;
        break;
      case 'message':
        lastMessage = e.text;
        break;
      case 'final':
        finalText = e.text;
        finalOk = e.ok;
        break;
      case 'tool_started':
        toolCalls++;
        break;
      case 'file_change':
        if (e.path) files.add(e.path);
        break;
      case 'usage':
        usage = e.usage;
        break;
      case 'error':
        errors.push(e.message);
        if (e.fatal) fatalErrors.push(e.message);
        break;
      default:
        break;
    }
    const waited = opts.onEvent?.(e);
    if (waited) gate = gate.then(() => waited);
  };

  const result = await supervisor.run(
    {
      executable: opts.executable || adapter.executable,
      args: invocation.args,
      cwd: req.cwd,
      env,
      stdin: invocation.stdin,
      timeoutMs: opts.timeoutMs ?? null,
      maxOutputBytes: opts.maxOutputBytes,
      label: adapter.displayName,
    },
    {
      signal: opts.signal,
      onStarted: (info) => opts.onProcessStarted?.(info),
      onLine: (stream, line) => {
        for (const e of parser.parseLine(stream, line)) handle(e);
      },
    },
  );

  let interpretation: ResultInterpretation;
  if (result.state === 'failed_to_start') interpretation = { ok: false, reason: `Falha ao iniciar: ${result.error ?? 'erro desconhecido'}` };
  else if (result.state === 'timed_out') interpretation = { ok: false, reason: result.reason ?? 'Tempo limite excedido' };
  else if (result.state === 'killed') interpretation = { ok: false, reason: result.reason ?? 'Processo encerrado' };
  else interpretation = adapter.interpretResult({ exitCode: result.exitCode, finalText: finalText ?? lastMessage, finalOk, fatalErrors });

  await gate;

  return {
    process: result,
    interpretation,
    finalText: finalText ?? lastMessage,
    sessionId,
    filesChanged: [...files],
    toolCalls,
    usage,
    errors,
  };
}

async function capture(
  supervisor: ProcessSupervisor,
  executable: string,
  args: string[],
  timeoutMs: number,
  cwd: string,
  baseEnv: NodeJS.ProcessEnv,
  options: { maxOutputBytes?: number; stdoutOnly?: boolean } = {},
): Promise<{ exitCode: number | null; output: string; state: string; error: string | null }> {
  const lines: string[] = [];
  const r = await supervisor.run(
    { executable, args, cwd, env: buildChildEnv(baseEnv), timeoutMs, maxOutputBytes: options.maxOutputBytes ?? 256 * 1024, label: `${executable} ${args.join(' ')}` },
    { onLine: (stream, line) => {
      if (options.stdoutOnly && stream !== 'stdout') return;
      lines.push(line);
    } },
  );
  return { exitCode: r.exitCode, output: lines.join('\n'), state: r.state, error: r.error };
}

/** Detecta instalação, versão e autenticação reais da CLI. Não instala nem autentica nada. */
export async function detectAdapter(
  adapter: AgentAdapter,
  supervisor: ProcessSupervisor,
  opts: { executableOverride?: string | null; cwd?: string; env?: NodeJS.ProcessEnv } = {},
): Promise<AdapterStatus> {
  const exe = opts.executableOverride || adapter.executable;
  const cwd = opts.cwd ?? process.cwd();
  const env = opts.env ?? process.env;
  const base: AdapterStatus = {
    adapterId: adapter.id,
    displayName: adapter.displayName,
    implemented: true,
    installed: false,
    executablePath: null,
    version: null,
    auth: 'unknown',
    problems: [],
    guidance: [],
    capabilities: adapter.capabilities,
    docsUrl: adapter.docsUrl,
    manageable: adapter.npmPackage !== null || adapter.nativeInstall !== null,
    canLogin: (adapter.loginArgs?.length ?? 0) > 0,
    models: [],
    enabledModels: null,
    checkedAt: new Date().toISOString(),
    enabled: true,
  };
  const found = findExecutable(exe, env);
  if (!found) {
    return { ...base, problems: [`Executável "${exe}" não encontrado no PATH.`], guidance: adapter.installGuidance };
  }
  const status: AdapterStatus = { ...base, installed: true, executablePath: found };
  if (!adapter.verifiedWithRealCli) {
    status.problems.push('Implementado a partir da documentação oficial; ainda não validado com esta versão instalada.');
  }
  const catalog = adapter.modelCatalog
    ? capture(supervisor, exe, [...adapter.modelCatalog.args], 30_000, cwd, env, { maxOutputBytes: 2_000_000, stdoutOnly: true })
    : null;
  const [version, auth, models] = await Promise.all([
    capture(supervisor, exe, adapter.versionArgs, 15_000, cwd, env),
    adapter.authCheck ? capture(supervisor, exe, adapter.authCheck.args, 20_000, cwd, env) : Promise.resolve(null),
    catalog,
  ]);
  if (version.state === 'exited' && version.exitCode === 0) {
    status.version = version.output.split('\n').find((l) => l.trim())?.trim() ?? null;
  } else {
    status.problems.push(`Não foi possível obter a versão (${version.error ?? `estado ${version.state}, código ${version.exitCode}`}).`);
  }
  if (adapter.authCheck && auth) {
    const state: AuthState = auth.state === 'exited' ? adapter.authCheck.interpret(auth.exitCode, auth.output) : 'unknown';
    status.auth = state;
    if (state !== 'authenticated') status.guidance.push(...adapter.authGuidance);
  } else if (!adapter.authCheck) {
    status.guidance.push(...adapter.authGuidance);
  }
  if (adapter.modelCatalog && models?.state === 'exited' && models.exitCode === 0) status.models = adapter.modelCatalog.parse(models.output);
  return status;
}

/** Consulta só o estado de autenticação, no ambiente recebido. */
export async function checkAdapterAuth(
  adapter: AgentAdapter,
  executable: string,
  supervisor: ProcessSupervisor,
  opts: { cwd?: string; env?: NodeJS.ProcessEnv } = {},
): Promise<AuthState> {
  if (!adapter.authCheck) return 'unknown';
  let cwd = opts.cwd;
  if (!cwd) {
    try {
      cwd = os.homedir();
    } catch {
      cwd = os.tmpdir();
    }
  }
  const auth = await capture(supervisor, executable, [...adapter.authCheck.args], 20_000, cwd, opts.env ?? process.env);
  if (auth.state !== 'exited') return 'unknown';
  return adapter.authCheck.interpret(auth.exitCode, auth.output);
}

/** Nome de pacote npm (com escopo opcional). Recusa qualquer outra string antes de montar o argv. */
const NPM_PACKAGE_NAME = /^(@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*$/i;

/**
 * Argumentos fixos do npm para instalar ou remover um pacote global.
 * `npm uninstall` é o comando documentado em https://docs.npmjs.com/cli/v10/commands/npm-uninstall
 */
export function npmGlobalArgs(action: 'install' | 'remove', packageName: string): string[] {
  if (!NPM_PACKAGE_NAME.test(packageName)) throw new Error(`Nome de pacote npm inválido: ${packageName}`);
  return [action === 'install' ? 'install' : 'uninstall', '-g', packageName];
}

/**
 * Instala ou remove o pacote npm global do adapter, sem shell.
 * O nome do pacote vem do adapter, nunca da entrada do usuário.
 */
export async function manageNpmPackage(
  adapter: AgentAdapter,
  action: 'install' | 'remove',
  supervisor: ProcessSupervisor,
  opts: { env?: NodeJS.ProcessEnv; cwd?: string } = {},
): Promise<{ ok: boolean; message: string }> {
  if (!adapter.npmPackage) {
    return { ok: false, message: `A instalação automática de ${adapter.displayName} ainda não está disponível. Siga a documentação oficial.` };
  }
  let args: string[];
  try {
    args = npmGlobalArgs(action, adapter.npmPackage);
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err) };
  }
  const lines: string[] = [];
  let cwd = opts.cwd;
  if (!cwd) {
    try {
      cwd = os.homedir();
    } catch {
      cwd = os.tmpdir();
    }
  }
  const result = await supervisor.run(
    {
      executable: 'npm',
      args,
      cwd,
      env: buildChildEnv(opts.env ?? process.env),
      timeoutMs: 5 * 60 * 1000,
      maxOutputBytes: 1024 * 1024,
      label: `npm ${args.join(' ')}`,
    },
    {
      onLine: (_stream, line) => {
        lines.push(line);
        if (lines.length > 30) lines.shift();
      },
    },
  );
  if (result.state === 'exited' && result.exitCode === 0) {
    const verb = action === 'install' ? 'instalado' : 'removido';
    return { ok: true, message: `${adapter.displayName} ${verb}.` };
  }
  if (result.state === 'failed_to_start' && /não encontrado/i.test(result.error ?? '')) {
    return { ok: false, message: 'npm não encontrado no PATH. Instale o Node.js e tente de novo.' };
  }
  const detail = lines
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(-4)
    .join(' ');
  const why = detail || result.error || result.reason || `npm terminou com código ${result.exitCode ?? 'desconhecido'}.`;
  return { ok: false, message: why.slice(0, 400) };
}

/**
 * Versão mais nova publicada no npm para o pacote do adapter (`npm view <pacote> version`).
 * https://docs.npmjs.com/cli/v10/commands/npm-view
 * Devolve null sem registro, sem npm, sem rede ou com saída que não parece versão.
 */
export async function latestRegistryVersion(
  adapter: AgentAdapter,
  supervisor: ProcessSupervisor,
  opts: { env?: NodeJS.ProcessEnv } = {},
): Promise<string | null> {
  const pkg = adapter.registryPackage;
  if (!pkg || !NPM_PACKAGE_NAME.test(pkg)) return null;
  let cwd: string;
  try {
    cwd = os.homedir();
  } catch {
    cwd = os.tmpdir();
  }
  const lines: string[] = [];
  const result = await supervisor.run(
    {
      executable: 'npm',
      args: ['view', pkg, 'version'],
      cwd,
      env: buildChildEnv(opts.env ?? process.env),
      timeoutMs: 20_000,
      maxOutputBytes: 64 * 1024,
      label: `npm view ${pkg}`,
    },
    {
      onLine: (stream, line) => {
        if (stream === 'stdout') lines.push(line);
      },
    },
  );
  if (result.state !== 'exited' || result.exitCode !== 0) return null;
  const version = lines.map((line) => line.trim()).find(Boolean) ?? '';
  return /^\d+(\.\d+)+([-+][0-9A-Za-z.-]+)?$/.test(version) ? version : null;
}

/**
 * Comando oficial do quickstart no Windows PowerShell.
 * https://code.claude.com/docs/en/quickstart
 * O script chama `Get-FileHash`. Esse cmdlet fica no módulo Microsoft.PowerShell.Utility
 * e some quando o script roda só via `iex` sem o módulo já carregado.
 */
export const CLAUDE_NATIVE_INSTALL_COMMAND = 'irm https://claude.ai/install.ps1 | iex';

/**
 * Acrescenta `%USERPROFILE%\.local\bin` ao PATH do usuário se ainda não estiver lá.
 * O instalador nativo deixa o `claude.exe` nessa pasta e não altera o PATH.
 * https://code.claude.com/docs/en/troubleshoot-install
 */
export function claudeUserPathArgs(binDir: string): string[] {
  const quoted = `'${binDir.replace(/'/g, "''")}'`;
  const command = [
    `$bin = ${quoted}`,
    `$current = [Environment]::GetEnvironmentVariable('Path', 'User')`,
    `if ($null -eq $current) { $current = '' }`,
    `$present = @($current -split ';' | Where-Object { $_.TrimEnd('\\') -eq $bin.TrimEnd('\\') })`,
    `if ($present.Count -eq 0) {`,
    `  $parts = @($current -split ';' | Where-Object { $_ })`,
    `  [Environment]::SetEnvironmentVariable('Path', ((@($parts) + $bin) -join ';'), 'User')`,
    `}`,
  ].join('; ');
  return ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', command];
}

export async function ensureClaudeOnUserPath(home: string, supervisor: ProcessSupervisor, env?: NodeJS.ProcessEnv): Promise<string | null> {
  if (process.platform !== 'win32' || process.env.VITEST) return null;
  if (path.resolve(home) !== path.resolve(os.homedir())) return null;
  let executable: string;
  try {
    executable = claudeNativePaths(home).executable;
  } catch {
    return null;
  }
  if (!existsSync(executable)) return null;
  const binDir = path.win32.dirname(executable);
  const result = await supervisor.run(
    {
      executable: 'powershell',
      args: claudeUserPathArgs(binDir),
      cwd: home,
      env: buildChildEnv(env ?? process.env),
      timeoutMs: 20_000,
      maxOutputBytes: 64 * 1024,
      label: 'powershell claude-path',
    },
    {},
  );
  if (result.state === 'exited' && result.exitCode === 0) return null;
  return result.error || result.reason || `Não foi possível incluir ${binDir} no PATH.`;
}

/**
 * Argumentos fixos. O pipe roda dentro do PowerShell, com `shell: false` no processo.
 * Testes não podem dar spawn nessa linha: o Defender classifica o quickstart como Trojan:Win32/Command.A!ml.
 */
export function claudeNativeInstallArgs(): string[] {
  return powershellInstallArgs(CLAUDE_NATIVE_INSTALL_COMMAND);
}

function powershellInstallArgs(installCommand: string): string[] {
  const systemRoot = process.env.SystemRoot || process.env.WINDIR || 'C:\\Windows';
  const modules = path.win32.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'Modules');
  const quoted = `'${modules.replace(/'/g, "''")}'`;
  const command = [
    `$env:PSModulePath = ${quoted} + ';' + $env:PSModulePath`,
    'Import-Module Microsoft.PowerShell.Utility',
    installCommand,
  ].join('; ');
  return ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', command];
}

/**
 * Comando oficial do Cursor CLI no Windows PowerShell: https://cursor.com/docs/cli/overview
 * O script baixa a versão atual para `%LOCALAPPDATA%\cursor-agent` e põe essa pasta no PATH do usuário.
 * Mesmo aviso do Claude: testes não podem dar spawn nessa linha.
 */
export const CURSOR_NATIVE_INSTALL_COMMAND = "irm 'https://cursor.com/install?win32=true' | iex";

/**
 * Versão que o instalador oficial vai baixar. O Cursor CLI não tem registro npm nem API publicada para isso:
 * o script de instalação (https://cursor.com/docs/cli/overview) declara `$version = '...'` e baixa exatamente essa versão.
 * Só lê o texto do script, nunca o executa. Devolve null sem rede ou se o formato do script mudar.
 */
export async function latestCursorVersion(): Promise<string | null> {
  try {
    const response = await fetch('https://cursor.com/install?win32=true', { signal: AbortSignal.timeout(10_000) });
    if (!response.ok) return null;
    const script = (await response.text()).slice(0, 64 * 1024);
    const version = /^\s*\$version\s*=\s*'([^']+)'/m.exec(script)?.[1] ?? '';
    return /^\d+(\.\d+)+(-[0-9A-Za-z.]+)?$/.test(version) ? version : null;
  } catch {
    return null;
  }
}

export function cursorNativeInstallArgs(): string[] {
  return powershellInstallArgs(CURSOR_NATIVE_INSTALL_COMMAND);
}

function cursorNativeRoot(env: NodeJS.ProcessEnv, home: string): string {
  const localAppData = path.win32.resolve(env.LOCALAPPDATA || path.win32.join(home, 'AppData', 'Local'));
  return path.win32.join(localAppData, 'cursor-agent');
}

/** Launcher que o instalador do Cursor CLI deixa em `%LOCALAPPDATA%\cursor-agent`. */
export function cursorNativeExecutable(env: NodeJS.ProcessEnv, home: string): string {
  return path.win32.join(cursorNativeRoot(env, home), 'cursor-agent.cmd');
}

/** Launchers que o script oficial copia para a raiz (o `.exe` só existe em algumas versões). */
const CURSOR_LAUNCHERS = ['cursor-agent.exe', 'cursor-agent.cmd', 'cursor-agent.ps1', 'agent.exe', 'agent.cmd', 'agent.ps1'];

/**
 * Apaga os launchers e a pasta `versions`. O resto de `%LOCALAPPDATA%\cursor-agent` fica: o script de instalação
 * avisa que ela também é a pasta de dados dos agentes. `versions` é renomeada antes de apagar; com o CLI em uso
 * o Windows recusa a troca de nome e nada é removido.
 */
export function removeCursorNativeFiles(env: NodeJS.ProcessEnv, home: string): string[] {
  const root = cursorNativeRoot(env, home);
  const inside = (target: string) => {
    const rel = path.win32.relative(root, target);
    return rel !== '' && !rel.startsWith('..') && !path.win32.isAbsolute(rel);
  };
  const versions = path.win32.join(root, 'versions');
  const removed: string[] = [];
  if (existsSync(versions)) {
    const staging = path.win32.join(root, `versions.removing-${Date.now()}`);
    if (!inside(versions) || !inside(staging)) throw new Error('Caminho de remoção do Cursor CLI fora da pasta de instalação.');
    try {
      renameSync(versions, staging);
    } catch {
      throw new Error('O Cursor CLI está em uso. Feche os terminais e execuções do Cursor e tente de novo.');
    }
    rmSync(staging, { recursive: true, force: true });
    removed.push(versions);
  }
  for (const name of CURSOR_LAUNCHERS) {
    const target = path.win32.join(root, name);
    if (inside(target) && removeInstallPath(target, false)) removed.push(target);
  }
  return removed;
}

/**
 * Tira a pasta do PATH do usuário como o script de instalação a pôs: lê o valor sem expandir `%VAR%` e grava
 * com o mesmo tipo de registro. A troca da variável auxiliar avisa os novos terminais (WM_SETTINGCHANGE).
 */
export function cursorUserPathRemovalArgs(dir: string): string[] {
  const quoted = `'${dir.replace(/'/g, "''")}'`;
  const command = [
    `$dir = ${quoted}`,
    `$want = $dir.TrimEnd('\\')`,
    `$key = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Environment')`,
    `try { if ($key.GetValueNames() -contains 'Path') {`,
    `  $raw = [string]$key.GetValue('Path', '', [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)`,
    `  $kind = $key.GetValueKind('Path')`,
    `  $rest = @($raw -split ';' | Where-Object { $_ -and ([Environment]::ExpandEnvironmentVariables($_).TrimEnd('\\') -ne $want) })`,
    `  $updated = $rest -join ';'`,
    `  if ($updated -cne $raw) { $key.SetValue('Path', $updated, $kind) }`,
    `} } finally { $key.Dispose() }`,
    `[Environment]::SetEnvironmentVariable('CURSOR_AGENT_PATH_UPDATED', '1', 'User')`,
    `[Environment]::SetEnvironmentVariable('CURSOR_AGENT_PATH_UPDATED', [NullString]::Value, 'User')`,
  ].join('\n');
  return ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', command];
}

/**
 * Instala o Cursor CLI pelo script oficial ou remove os arquivos que ele cria. Não faz login.
 * Não há desinstalador documentado; configuração e login em `%USERPROFILE%\.cursor` ficam.
 */
export async function manageCursorNative(
  action: 'install' | 'remove',
  supervisor: ProcessSupervisor,
  opts: { env?: NodeJS.ProcessEnv; cwd?: string; home?: string } = {},
): Promise<{ ok: boolean; message: string; executablePath: string | null }> {
  if (process.platform !== 'win32') {
    return { ok: false, message: 'A instalação automática do Cursor CLI está disponível no Windows. Nos outros sistemas, siga a documentação oficial.', executablePath: null };
  }
  const home = opts.home ?? os.homedir();
  const env = opts.env ?? process.env;
  if (action === 'remove') {
    try {
      removeCursorNativeFiles(env, home);
    } catch (err) {
      return { ok: false, message: err instanceof Error ? err.message : String(err), executablePath: null };
    }
    const root = cursorNativeRoot(env, home);
    const result = await supervisor.run(
      {
        executable: 'powershell',
        args: cursorUserPathRemovalArgs(root),
        cwd: opts.cwd ?? home,
        env: buildChildEnv(env),
        timeoutMs: 20_000,
        maxOutputBytes: 64 * 1024,
        label: 'powershell cursor-path-remove',
      },
      {},
    );
    const message =
      result.state === 'exited' && result.exitCode === 0
        ? 'Cursor CLI removido. A configuração e o login em %USERPROFILE%\\.cursor foram mantidos.'
        : `Cursor CLI removido, mas ${root} continua no PATH do usuário.`;
    return { ok: true, message, executablePath: null };
  }
  const lines: string[] = [];
  const result = await supervisor.run(
    {
      executable: 'powershell',
      args: cursorNativeInstallArgs(),
      cwd: opts.cwd ?? home,
      env: buildChildEnv(env),
      timeoutMs: 5 * 60 * 1000,
      maxOutputBytes: 1024 * 1024,
      label: 'powershell cursor-install',
    },
    {
      onLine: (_stream, line) => {
        lines.push(line);
        if (lines.length > 30) lines.shift();
      },
    },
  );
  if (result.state === 'exited' && result.exitCode === 0) {
    return {
      ok: true,
      message: 'Cursor CLI instalado. Falta autenticar a conta.',
      executablePath: cursorNativeExecutable(env, home),
    };
  }
  if (result.state === 'failed_to_start' && /não encontrado/i.test(result.error ?? '')) {
    return { ok: false, message: 'PowerShell não encontrado no PATH.', executablePath: null };
  }
  const detail = lines
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(-4)
    .join(' ');
  const why = detail || result.error || result.reason || `A instalação terminou com código ${result.exitCode ?? 'desconhecido'}.`;
  return { ok: false, message: why.slice(0, 400), executablePath: null };
}

export interface ClaudeNativePaths {
  executable: string;
  dataDir: string;
}

/**
 * Caminhos da desinstalação nativa no Windows.
 * https://code.claude.com/docs/en/setup — Remove-Item de `.local\bin\claude.exe` e `.local\share\claude`.
 */
export function claudeNativePaths(home: string): ClaudeNativePaths {
  const root = path.resolve(home);
  const executable = path.resolve(root, '.local', 'bin', 'claude.exe');
  const dataDir = path.resolve(root, '.local', 'share', 'claude');
  const inside = (target: string) => {
    const rel = path.relative(root, target);
    return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
  };
  if (!inside(executable) || !inside(dataDir)) throw new Error('Caminho de desinstalação do Claude Code fora do diretório do usuário.');
  return { executable, dataDir };
}

function removeInstallPath(target: string, recursive: boolean): boolean {
  let info;
  try {
    info = lstatSync(target);
  } catch {
    return false;
  }
  if (info.isSymbolicLink()) {
    unlinkSync(target);
    return true;
  }
  rmSync(target, { recursive, force: true });
  return true;
}

/** Apaga só os arquivos da instalação nativa documentada. Não mexe em `~/.claude`. */
export function removeClaudeNativeFiles(home: string): string[] {
  const { executable, dataDir } = claudeNativePaths(home);
  const removed: string[] = [];
  if (removeInstallPath(executable, false)) removed.push(executable);
  if (removeInstallPath(dataDir, true)) removed.push(dataDir);
  return removed;
}

/**
 * Instala o Claude Code pelo comando do quickstart, ou remove a instalação nativa documentada.
 * Não faz login.
 */
export async function manageClaudeNative(
  action: 'install' | 'remove',
  supervisor: ProcessSupervisor,
  opts: { env?: NodeJS.ProcessEnv; cwd?: string; home?: string } = {},
): Promise<{ ok: boolean; message: string; executablePath: string | null }> {
  if (process.platform !== 'win32') {
    return { ok: false, message: 'A instalação automática do Claude Code está disponível no Windows, pelo comando do quickstart.', executablePath: null };
  }
  const home = opts.home ?? os.homedir();
  if (action === 'remove') {
    try {
      removeClaudeNativeFiles(home);
    } catch (err) {
      return { ok: false, message: err instanceof Error ? err.message : String(err), executablePath: null };
    }
    return { ok: true, message: 'Claude Code removido.', executablePath: null };
  }
  const args = claudeNativeInstallArgs();
  const lines: string[] = [];
  let cwd = opts.cwd;
  if (!cwd) {
    try {
      cwd = home;
    } catch {
      cwd = os.tmpdir();
    }
  }
  const result = await supervisor.run(
    {
      executable: 'powershell',
      args,
      cwd,
      env: buildChildEnv(opts.env ?? process.env),
      timeoutMs: 5 * 60 * 1000,
      maxOutputBytes: 1024 * 1024,
      label: 'powershell claude-install',
    },
    {
      onLine: (_stream, line) => {
        lines.push(line);
        if (lines.length > 30) lines.shift();
      },
    },
  );
  if (result.state === 'exited' && result.exitCode === 0) {
    let executablePath: string | null = null;
    try {
      executablePath = claudeNativePaths(home).executable;
    } catch {
      executablePath = null;
    }
    const pathError = executablePath ? await ensureClaudeOnUserPath(home, supervisor, opts.env) : null;
    const message = pathError
      ? `Claude Code instalado, mas a pasta não entrou no PATH. ${pathError}`
      : 'Claude Code instalado. Abra um terminal novo para usar o comando claude.';
    return { ok: true, message, executablePath };
  }
  if (result.state === 'failed_to_start' && /não encontrado/i.test(result.error ?? '')) {
    return { ok: false, message: 'PowerShell não encontrado no PATH.', executablePath: null };
  }
  const detail = lines
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(-4)
    .join(' ');
  const why = detail || result.error || result.reason || `A instalação terminou com código ${result.exitCode ?? 'desconhecido'}.`;
  const message = /Get-FileHash/i.test(why)
    ? `O PowerShell não carregou Get-FileHash, exigido pelo instalador do Claude. ${why}`
    : why;
  return { ok: false, message: message.slice(0, 400), executablePath: null };
}

/**
 * Inicia o login documentado da CLI (`codex login`, `claude auth login`).
 * Não envia senha nem token. A confirmação fica na ferramenta.
 */
export async function loginWithCli(
  adapter: AgentAdapter,
  executable: string,
  supervisor: ProcessSupervisor,
  opts: { env?: NodeJS.ProcessEnv; cwd?: string; signal?: AbortSignal; onLine?(line: string): void } = {},
): Promise<{ ok: boolean; cancelled: boolean; message: string }> {
  if (!adapter.loginArgs || adapter.loginArgs.length === 0) {
    return { ok: false, cancelled: false, message: `A autenticação automática de ${adapter.displayName} ainda não está disponível.` };
  }
  const args = [...adapter.loginArgs];
  const lines: string[] = [];
  let cwd = opts.cwd;
  if (!cwd) {
    try {
      cwd = os.homedir();
    } catch {
      cwd = os.tmpdir();
    }
  }
  let result;
  try {
    result = await supervisor.run(
      {
        executable,
        args,
        cwd,
        env: buildChildEnv(opts.env ?? process.env),
        stdin: null,
        timeoutMs: 5 * 60 * 1000,
        maxOutputBytes: 256 * 1024,
        label: `${executable} ${args.join(' ')}`,
      },
      {
        signal: opts.signal,
        onLine: (_stream, line) => {
          const text = line.trim().slice(0, 2000);
          if (!text) return;
          lines.push(text);
          if (lines.length > 30) lines.shift();
          opts.onLine?.(text);
        },
      },
    );
  } catch (err) {
    if (opts.signal?.aborted) return { ok: false, cancelled: true, message: '' };
    throw err;
  }
  if (opts.signal?.aborted) return { ok: false, cancelled: true, message: '' };
  if (result.state === 'exited' && result.exitCode === 0) {
    return { ok: true, cancelled: false, message: 'Autenticação concluída.' };
  }
  if (result.state === 'failed_to_start' && /não encontrado/i.test(result.error ?? '')) {
    return { ok: false, cancelled: false, message: `${adapter.displayName} não encontrado no PATH.` };
  }
  if (result.state === 'timed_out') {
    return { ok: false, cancelled: false, message: 'O tempo para autenticar acabou. Tente de novo.' };
  }
  const detail = lines.slice(-4).join(' ');
  const why = detail || result.error || result.reason || `O login terminou com código ${result.exitCode ?? 'desconhecido'}.`;
  return { ok: false, cancelled: false, message: why.slice(0, 400) };
}
