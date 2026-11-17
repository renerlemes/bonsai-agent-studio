import type { PermissionMode } from '@agent-studio/contracts';
import { cliModel, obj, rejectUnsupportedMcp, safeJson, str, type AgentAdapter, type AgentEvent, type RunSummary } from './types';

/**
 * Gemini CLI — modo headless.
 * Referências: https://github.com/google-gemini/gemini-cli/blob/main/docs/cli/headless.md e cli-reference.md
 * - Headless quando executado sem TTY (prompt via stdin) ou com `-p`.
 * - `--output-format stream-json`: eventos init, message, tool_use, tool_result, error, result.
 * - `--approval-mode default|auto_edit|yolo|plan`, `--model`.
 * - Códigos de saída: 0 sucesso, 1 erro geral/API, 42 entrada inválida, 53 limite de turnos.
 */
const APPROVAL_MODE: Record<PermissionMode, string> = {
  read_only: 'plan',
  workspace_write: 'auto_edit',
  full_access: 'yolo',
};

const EXIT_REASONS: Record<number, string> = {
  1: 'Erro geral ou falha da API',
  42: 'Entrada inválida (prompt ou argumentos)',
  53: 'Limite de turnos excedido',
};

export const geminiAdapter: AgentAdapter = {
  id: 'gemini-cli',
  displayName: 'Gemini CLI',
  executable: 'gemini',
  docsUrl: 'https://github.com/google-gemini/gemini-cli/blob/main/docs/cli/headless.md',
  verifiedWithRealCli: false,
  capabilities: {
    structuredOutput: true,
    streaming: true,
    modelSelection: true,
    stdinInput: false,
    approvalRequests: false,
    resume: false,
    cancel: true,
    sandboxModes: true,
  },
  versionArgs: ['--version'],
  authCheck: null,
  installGuidance: ['Instale o Gemini CLI seguindo https://github.com/google-gemini/gemini-cli (ex.: `npm install -g @google/gemini-cli`).'],
  authGuidance: ['Execute `gemini` em um terminal e conclua a autenticação (conta Google ou GEMINI_API_KEY).'],
  npmPackage: '@google/gemini-cli',
  nativeInstall: null,
  loginArgs: null,

  buildInvocation(req) {
    rejectUnsupportedMcp(this.displayName, req.mcpServers);
    const args = ['--output-format', 'stream-json', '--approval-mode', APPROVAL_MODE[req.permission]];
    const model = cliModel(this.id, req.model);
    if (model) args.push('--model', model);
    return { args, stdin: req.prompt, env: {}, envAllow: ['GEMINI_API_KEY', 'GOOGLE_API_KEY'] };
  },

  createParser() {
    return {
      parseLine(stream, line): AgentEvent[] {
        if (stream === 'stderr') return [{ kind: 'log', stream, text: line }];
        const ev = safeJson(line);
        if (!ev) return line.trim() ? [{ kind: 'log', stream, text: line }] : [];
        switch (str(ev.type)) {
          case 'init':
            return [{ kind: 'session', sessionId: str(ev.session_id), model: str(ev.model) }];
          case 'message':
            return ev.role === 'user' ? [] : [{ kind: 'message', text: str(ev.content) }];
          case 'tool_use':
            return [{ kind: 'tool_started', tool: str(ev.tool_name), callId: str(ev.tool_id) || null, detail: { parameters: ev.parameters } }];
          case 'tool_result':
            return [{ kind: 'tool_completed', tool: 'tool', callId: str(ev.tool_id) || null, ok: ev.status === 'error' ? false : ev.status === 'success' ? true : null, detail: {} }];
          case 'error':
            return [{ kind: 'error', message: str(ev.message) || str(obj(ev.error).message), fatal: false }];
          case 'result':
            return [
              { kind: 'final', text: str(ev.response), ok: ev.status !== 'error' && !ev.error },
              ...(ev.stats ? [{ kind: 'usage' as const, usage: obj(ev.stats) }] : []),
            ];
          default:
            return [{ kind: 'log', stream, text: line }];
        }
      },
    };
  },

  interpretResult(summary: RunSummary) {
    if (summary.exitCode !== 0) {
      return { ok: false, reason: EXIT_REASONS[summary.exitCode ?? -1] ?? `Processo encerrou com código ${summary.exitCode ?? 'desconhecido'}` };
    }
    if (summary.finalOk === false) return { ok: false, reason: 'A CLI reportou erro no resultado' };
    return { ok: true, reason: null };
  },
};
