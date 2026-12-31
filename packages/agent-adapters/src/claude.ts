import type { PermissionMode } from '@bonsai-agent-studio/contracts';
import { cliModel, defaultInterpret, obj, rejectUnsupportedMcp, safeJson, str, type AgentAdapter, type AgentEvent } from './types';

/**
 * Claude Code — modo headless (`claude -p`).
 * Referência: https://code.claude.com/docs/en/headless
 * - Lê o prompt do stdin em modo não interativo.
 * - `--output-format stream-json --verbose`: JSONL com mensagens `system` (init, api_retry), `assistant`, `user`, `result`.
 * - `--permission-mode` (ex.: acceptEdits) e `--model`.
 * Login: `claude auth login`. Estado: `claude auth status` (código 0 autenticado, 1 sem conta).
 * https://code.claude.com/docs/en/cli-reference
 * - `claude -p --resume <id>` continua uma sessão já gravada pela CLI.
 */
const PERMISSION_MODE: Record<PermissionMode, string | null> = {
  // Sem modo explícito: no modo -p ações não pré-aprovadas são negadas (somente leitura na prática).
  read_only: null,
  workspace_write: 'acceptEdits',
  full_access: 'bypassPermissions',
};

/** Cada item de `permission_denials` traz `tool_name` e `tool_input` (https://code.claude.com/docs/en/headless). */
function describeDenials(denials: readonly unknown[]): string {
  const items = [
    ...new Set(
      denials.map(obj).map((denial) => {
        const name = str(denial.tool_name) || 'ferramenta';
        const input = obj(denial.tool_input);
        const target = str(input.command) || str(input.file_path) || str(input.path) || str(input.url) || str(input.pattern);
        return target ? `${name} (${target.length > 80 ? `${target.slice(0, 80)}…` : target})` : name;
      }),
    ),
  ];
  const shown = items.slice(0, 3).join(', ');
  const rest = items.length > 3 ? ` e mais ${items.length - 3}` : '';
  return `O Claude Code não executou ${denials.length === 1 ? '1 ação' : `${denials.length} ações`} sem permissão: ${shown}${rest}.`;
}

export const claudeAdapter: AgentAdapter = {
  id: 'claude-code',
  displayName: 'Claude Code',
  executable: 'claude',
  docsUrl: 'https://code.claude.com/docs/en/headless',
  verifiedWithRealCli: false,
  capabilities: {
    structuredOutput: true,
    streaming: true,
    modelSelection: true,
    stdinInput: false,
    approvalRequests: false,
    resume: true,
    cancel: true,
    sandboxModes: true,
  },
  versionArgs: ['--version'],
  authCheck: {
    args: ['auth', 'status'],
    interpret: (exitCode) => (exitCode === 0 ? 'authenticated' : exitCode === null ? 'unknown' : 'unauthenticated'),
  },
  installGuidance: [
    'No Windows, o quickstart recomenda `irm https://claude.ai/install.ps1 | iex` (https://code.claude.com/docs/en/quickstart). A remoção nativa está em https://code.claude.com/docs/en/setup.',
  ],
  authGuidance: ['Autenticar executa `claude auth login`. A confirmação da conta abre no navegador. O Bonsai Agent Studio não vê a senha nem grava o token.'],
  npmPackage: null,
  nativeInstall: 'claude-code',
  // O instalador nativo não publica a versão mais nova; o pacote npm oficial segue as mesmas versões.
  // https://code.claude.com/docs/en/setup
  registryPackage: '@anthropic-ai/claude-code',
  loginArgs: ['auth', 'login'],

  buildInvocation(req) {
    rejectUnsupportedMcp(this.displayName, req.mcpServers);
    const args = ['-p'];
    if (req.resumeSessionId) args.push('--resume', req.resumeSessionId);
    args.push('--output-format', 'stream-json', '--verbose');
    const mode = PERMISSION_MODE[req.permission];
    if (mode) args.push('--permission-mode', mode);
    const model = cliModel(req.model);
    if (model) args.push('--model', model);
    return { args, stdin: req.prompt, env: {}, envAllow: ['ANTHROPIC_API_KEY'] };
  },

  createParser() {
    return {
      parseLine(stream, line): AgentEvent[] {
        if (stream === 'stderr') return [{ kind: 'log', stream, text: line }];
        const ev = safeJson(line);
        if (!ev) return line.trim() ? [{ kind: 'log', stream, text: line }] : [];
        const type = str(ev.type);
        if (type === 'system') {
          const subtype = str(ev.subtype);
          if (subtype === 'init') return [{ kind: 'session', sessionId: str(ev.session_id), model: str(ev.model) }];
          if (subtype === 'api_retry') return [{ kind: 'log', stream, text: `Nova tentativa da API (${str(ev.attempt)}/${str(ev.max_retries)}): ${str(ev.error)}` }];
          return [{ kind: 'log', stream, text: `[system/${subtype}]` }];
        }
        if (type === 'assistant') {
          const content = Array.isArray(obj(ev.message).content) ? (obj(ev.message).content as unknown[]) : [];
          const out: AgentEvent[] = [];
          for (const block of content.map(obj)) {
            if (block.type === 'text') out.push({ kind: 'message', text: str(block.text) });
            else if (block.type === 'thinking') out.push({ kind: 'reasoning', text: str(block.thinking) });
            else if (block.type === 'tool_use') {
              out.push({ kind: 'tool_started', tool: str(block.name), callId: str(block.id) || null, detail: { input: block.input } });
              const input = obj(block.input);
              if ((block.name === 'Edit' || block.name === 'Write' || block.name === 'MultiEdit') && input.file_path) {
                out.push({ kind: 'file_change', path: str(input.file_path), change: block.name === 'Write' ? 'write' : 'update' });
              }
            }
          }
          return out;
        }
        if (type === 'user') {
          const content = Array.isArray(obj(ev.message).content) ? (obj(ev.message).content as unknown[]) : [];
          return content
            .map(obj)
            .filter((b) => b.type === 'tool_result')
            .map((b) => ({ kind: 'tool_completed' as const, tool: 'tool', callId: str(b.tool_use_id) || null, ok: b.is_error === true ? false : null, detail: {} }));
        }
        if (type === 'result') {
          const isError = ev.is_error === true || (str(ev.subtype) !== '' && str(ev.subtype) !== 'success');
          const out: AgentEvent[] = [{ kind: 'final', text: str(ev.result), ok: !isError }];
          if (ev.usage) out.push({ kind: 'usage', usage: { ...obj(ev.usage), total_cost_usd: ev.total_cost_usd } });
          if (Array.isArray(ev.permission_denials) && ev.permission_denials.length > 0) {
            out.push({ kind: 'error', message: describeDenials(ev.permission_denials), fatal: false });
          }
          return out;
        }
        return [{ kind: 'log', stream, text: line }];
      },
    };
  },

  interpretResult: defaultInterpret,
};
