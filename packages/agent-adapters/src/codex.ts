import type { PermissionMode } from '@agent-studio/contracts';
import { defaultInterpret, obj, safeJson, str, type AgentAdapter, type AgentEvent } from './types';

/**
 * Codex CLI — modo não interativo (`codex exec`).
 * Referência: https://developers.openai.com/codex/noninteractive e https://developers.openai.com/codex/cli/reference
 * - `--json`: stdout vira JSONL (thread.started, turn.started, turn.completed, turn.failed, item.*, error)
 * - `-` como PROMPT: lê o prompt do stdin
 * - `--sandbox read-only|workspace-write|danger-full-access`, `--cd`, `--model`, `--skip-git-repo-check`
 * - `codex login status`: exit 0 quando autenticado
 */
const SANDBOX: Record<PermissionMode, string> = {
  read_only: 'read-only',
  workspace_write: 'workspace-write',
  full_access: 'danger-full-access',
};

export const codexAdapter: AgentAdapter = {
  id: 'codex-cli',
  displayName: 'Codex CLI',
  executable: 'codex',
  docsUrl: 'https://developers.openai.com/codex/noninteractive',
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
  authCheck: {
    args: ['login', 'status'],
    interpret: (exitCode) => (exitCode === 0 ? 'authenticated' : exitCode === null ? 'unknown' : 'unauthenticated'),
  },
  installGuidance: ['Instale o Codex CLI seguindo https://developers.openai.com/codex/cli (ex.: `npm install -g @openai/codex`).'],
  authGuidance: ['Execute `codex login` em um terminal para autenticar (ChatGPT ou chave de API). O Agent Studio não faz login por você.'],

  buildInvocation(req) {
    const args = ['exec', '--json', '--color', 'never', '--sandbox', SANDBOX[req.permission], '--cd', req.cwd];
    if (req.model) args.push('--model', req.model);
    if (!req.isGitRepo) args.push('--skip-git-repo-check');
    args.push('-');
    return { args, stdin: req.prompt, env: {}, envAllow: ['OPENAI_API_KEY', 'CODEX_API_KEY'] };
  },

  createParser() {
    return {
      parseLine(stream, line): AgentEvent[] {
        if (stream === 'stderr') return [{ kind: 'log', stream, text: line }];
        const ev = safeJson(line);
        if (!ev) return line.trim() ? [{ kind: 'log', stream, text: line }] : [];
        const type = str(ev.type);
        switch (type) {
          case 'thread.started':
            return [{ kind: 'session', sessionId: str(ev.thread_id) }];
          case 'turn.started':
            return [];
          case 'turn.completed':
            return [{ kind: 'usage', usage: obj(ev.usage) }];
          case 'turn.failed':
            return [{ kind: 'error', message: str(obj(ev.error).message) || 'Turno falhou', fatal: true }];
          case 'error':
            return [{ kind: 'error', message: str(ev.message) || 'Erro', fatal: true }];
          case 'item.started':
          case 'item.updated':
          case 'item.completed':
            return codexItem(type, obj(ev.item));
          default:
            return [{ kind: 'log', stream, text: line }];
        }
      },
    };
  },

  interpretResult: defaultInterpret,
};

function codexItem(type: string, item: Record<string, unknown>): AgentEvent[] {
  const itemType = str(item.type);
  const id = item.id ? str(item.id) : null;
  const completed = type === 'item.completed';
  switch (itemType) {
    case 'agent_message':
      return completed ? [{ kind: 'message', text: str(item.text) }] : [];
    case 'reasoning':
      return completed ? [{ kind: 'reasoning', text: str(item.text) }] : [];
    case 'command_execution':
      if (type === 'item.started') return [{ kind: 'tool_started', tool: 'shell', callId: id, detail: { command: item.command } }];
      if (completed) {
        const exit = typeof item.exit_code === 'number' ? item.exit_code : null;
        return [
          {
            kind: 'tool_completed',
            tool: 'shell',
            callId: id,
            ok: exit === null ? (item.status === 'failed' ? false : null) : exit === 0,
            detail: { command: item.command, exitCode: exit, status: item.status, output: truncate(str(item.aggregated_output)) },
          },
        ];
      }
      return [];
    case 'file_change': {
      if (!completed) return [];
      const changes = Array.isArray(item.changes) ? item.changes : [];
      return changes.map((c) => ({ kind: 'file_change' as const, path: str(obj(c).path), change: str(obj(c).kind) || 'update' }));
    }
    case 'mcp_tool_call':
    case 'web_search': {
      const tool = itemType === 'web_search' ? 'web_search' : `${str(item.server)}.${str(item.tool)}`;
      if (type === 'item.started') return [{ kind: 'tool_started', tool, callId: id, detail: item }];
      if (completed) return [{ kind: 'tool_completed', tool, callId: id, ok: item.status === 'failed' ? false : null, detail: item }];
      return [];
    }
    case 'error':
      return completed ? [{ kind: 'error', message: str(item.message), fatal: false }] : [];
    default:
      return completed ? [{ kind: 'log', stream: 'stdout', text: `[${itemType}] ${truncate(JSON.stringify(item), 500)}` }] : [];
  }
}

function truncate(s: string, max = 4000): string {
  return s.length > max ? `${s.slice(0, max)}… (${s.length - max} caracteres omitidos)` : s;
}
