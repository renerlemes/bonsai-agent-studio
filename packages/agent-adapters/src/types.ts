import type { AdapterCapabilities, AuthState, PermissionMode } from '@bonsai-agent-studio/contracts';

/** Servidor MCP já resolvido para uma execução. O token não entra nos argumentos da CLI. */
export interface AgentMcpServer {
  name: string;
  transport: 'stdio' | 'http' | 'sse';
  command: string;
  args: string[];
  env: Record<string, string>;
  url: string;
  headers: Record<string, string>;
  bearerToken: string;
}

export interface AgentInvocationRequest {
  /** Prompt final (instruções + skills + tarefa). */
  prompt: string;
  cwd: string;
  model: string | null;
  /** Permissão efetiva (já limitada pela política global/projeto). */
  permission: PermissionMode;
  isGitRepo: boolean;
  /** O Codex recebe `--skip-git-repo-check` mesmo quando a pasta tem `.git`. */
  skipGitRepoCheck?: boolean;
  /** MCPs do projeto em execução. Vazio quando o projeto não tem nenhum. */
  mcpServers?: AgentMcpServer[];
  /** Id da sessão desta CLI. Só é enviado quando o adapter declara `resume`. */
  resumeSessionId?: string | null;
}

/** O assistente ainda não tem como receber MCP. A execução deve falhar em vez de ignorar a configuração. */
export function rejectUnsupportedMcp(adapterName: string, servers: AgentMcpServer[] | undefined): void {
  if (servers && servers.length > 0) throw new Error(`${adapterName} ainda não recebe os servidores MCP do projeto.`);
}

export interface Invocation {
  args: string[];
  /** Conteúdo enviado ao stdin (o prompt, quando a CLI suporta). Evita prompt em linha de comando. */
  stdin: string | undefined;
  /** Variáveis adicionais para o processo. */
  env: Record<string, string>;
  /** Variáveis de ambiente com aparência de segredo que a CLI precisa receber (ex.: chave de API). */
  envAllow: string[];
}

/** Eventos normalizados emitidos pelos parsers dos adapters. */
export type AgentEvent =
  | { kind: 'session'; sessionId: string; model?: string }
  | { kind: 'message'; text: string }
  | { kind: 'reasoning'; text: string }
  | { kind: 'tool_started'; tool: string; callId: string | null; detail: Record<string, unknown> }
  | { kind: 'tool_completed'; tool: string; callId: string | null; ok: boolean | null; detail: Record<string, unknown> }
  | { kind: 'file_change'; path: string; change: string }
  | { kind: 'approval_requested'; message: string; detail: Record<string, unknown> }
  | { kind: 'input_requested'; message: string }
  | { kind: 'usage'; usage: Record<string, unknown> }
  | { kind: 'error'; message: string; fatal: boolean }
  | { kind: 'final'; text: string; ok: boolean }
  | { kind: 'log'; stream: 'stdout' | 'stderr'; text: string };

export interface OutputParser {
  parseLine(stream: 'stdout' | 'stderr', line: string): AgentEvent[];
}

export interface RunSummary {
  exitCode: number | null;
  finalText: string | null;
  finalOk: boolean | null;
  fatalErrors: string[];
}

export interface ResultInterpretation {
  ok: boolean;
  reason: string | null;
}

export interface AuthCheck {
  args: string[];
  interpret(exitCode: number | null, output: string): AuthState;
}

export interface AgentAdapter {
  id: string;
  displayName: string;
  /** Nome do executável procurado no PATH (pode ser sobrescrito nas configurações). */
  executable: string;
  docsUrl: string;
  /** Adapter verificado contra a CLI real? Falso = implementado a partir da documentação, não testado com a CLI instalada. */
  verifiedWithRealCli: boolean;
  capabilities: AdapterCapabilities;
  versionArgs: string[];
  authCheck: AuthCheck | null;
  installGuidance: string[];
  authGuidance: string[];
  /**
   * Pacote npm global já citado em `installGuidance`.
   * Null quando o comando oficial de instalação ainda não está registrado neste adapter.
   */
  npmPackage: string | null;
  /**
   * Instalador nativo documentado, quando não é um pacote npm.
   * `claude-code` usa o comando do quickstart no Windows: https://code.claude.com/docs/en/quickstart
   * `cursor-cli` usa o script oficial no Windows: https://cursor.com/docs/cli/overview
   * (não há desinstalador documentado; a remoção apaga só os launchers e `versions`).
   */
  nativeInstall: 'claude-code' | 'cursor-cli' | null;
  /**
   * Pacote publicado no registro npm que acompanha as versões da CLI. Só serve para saber qual é a versão mais nova
   * (`npm view <pacote> version`); não define como a CLI é instalada.
   */
  registryPackage?: string | null;
  /** Argumentos fixos de login já documentados. Null quando o aplicativo não inicia o login. */
  loginArgs: readonly string[] | null;
  /** Comando fixo que lista os modelos da conta e o leitor da saída dele. Sem isso, vale a lista fixa do app. */
  modelCatalog?: { args: readonly string[]; parse(output: string): { id: string; label: string; description?: string }[] };
  /** Modelos do catálogo ativos até o usuário mexer nos botões. Sem isso, todos começam ativos. */
  defaultModel?(model: { id: string; label: string }): boolean;
  buildInvocation(req: AgentInvocationRequest): Invocation;
  createParser(): OutputParser;
  interpretResult(summary: RunSummary): ResultInterpretation;
}

export function safeJson(line: string): Record<string, unknown> | null {
  const t = line.trim();
  if (!t.startsWith('{')) return null;
  try {
    const v: unknown = JSON.parse(t);
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export const str = (v: unknown): string => (typeof v === 'string' ? v : v === undefined || v === null ? '' : JSON.stringify(v));
export const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

/** Valor de `--model`. `auto` omite a flag para a CLI escolher. */
export function cliModel(model: string | null | undefined): string | null {
  const value = model?.trim() ?? '';
  if (!value || value === 'auto') return null;
  return value;
}

/** Interpretação padrão: sucesso exige código 0 e nenhum erro fatal reportado pela CLI. */
export function defaultInterpret(summary: RunSummary): ResultInterpretation {
  if (summary.exitCode !== 0) return { ok: false, reason: `Processo encerrou com código ${summary.exitCode ?? 'desconhecido'}` };
  if (summary.fatalErrors.length > 0) return { ok: false, reason: summary.fatalErrors.join('; ') };
  if (summary.finalOk === false) return { ok: false, reason: 'A CLI reportou falha no resultado final' };
  return { ok: true, reason: null };
}
