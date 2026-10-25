import { buildChildEnv, findExecutable, type ProcessResult, type ProcessSupervisor } from '@agent-studio/agent-runtime';
import type { AdapterStatus, AuthState } from '@agent-studio/contracts';
import type { AgentAdapter, AgentEvent, AgentInvocationRequest, ResultInterpretation } from './types';

export interface AgentRunOptions {
  executable?: string | null;
  signal?: AbortSignal;
  timeoutMs?: number | null;
  maxOutputBytes?: number;
  baseEnv?: NodeJS.ProcessEnv;
  onEvent?(event: AgentEvent): void;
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
    opts.onEvent?.(e);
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
): Promise<{ exitCode: number | null; output: string; state: string; error: string | null }> {
  const lines: string[] = [];
  const r = await supervisor.run(
    { executable, args, cwd, env: buildChildEnv(baseEnv), timeoutMs, maxOutputBytes: 256 * 1024, label: `${executable} ${args.join(' ')}` },
    { onLine: (_s, l) => lines.push(l) },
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
    checkedAt: new Date().toISOString(),
  };
  const found = findExecutable(exe, env);
  if (!found) {
    return { ...base, problems: [`Executável "${exe}" não encontrado no PATH.`], guidance: adapter.installGuidance };
  }
  const status: AdapterStatus = { ...base, installed: true, executablePath: found };
  if (!adapter.verifiedWithRealCli) {
    status.problems.push('Adapter implementado a partir da documentação oficial; ainda não validado com esta versão instalada.');
  }
  const version = await capture(supervisor, exe, adapter.versionArgs, 15_000, cwd, env);
  if (version.state === 'exited' && version.exitCode === 0) {
    status.version = version.output.split('\n').find((l) => l.trim())?.trim() ?? null;
  } else {
    status.problems.push(`Não foi possível obter a versão (${version.error ?? `estado ${version.state}, código ${version.exitCode}`}).`);
  }
  if (adapter.authCheck) {
    const auth = await capture(supervisor, exe, adapter.authCheck.args, 20_000, cwd, env);
    const state: AuthState = auth.state === 'exited' ? adapter.authCheck.interpret(auth.exitCode, auth.output) : 'unknown';
    status.auth = state;
    if (state !== 'authenticated') status.guidance.push(...adapter.authGuidance);
  } else {
    status.guidance.push(...adapter.authGuidance);
  }
  return status;
}
