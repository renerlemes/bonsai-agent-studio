import type { PermissionMode } from '@agent-studio/contracts';
import { cliModel, defaultInterpret, obj, rejectUnsupportedMcp, safeJson, str, type AgentAdapter, type AgentEvent } from './types';

/**
 * OpenCode — `opencode run`.
 * Referência: https://opencode.ai/docs/cli/
 * - `opencode run [message..] --format json` (eventos JSON brutos), `-m provider/model`, `--dir`.
 * - Permissões via variável `OPENCODE_PERMISSION` (JSON inline).
 * O formato dos eventos JSON não é especificado em detalhe na documentação; eventos não reconhecidos
 * são exibidos como log bruto (nada é deduzido).
 * O prompt é passado como argumento (a CLI não documenta leitura de stdin); spawn sem shell evita injeção.
 */
const PERMISSIONS: Record<PermissionMode, Record<string, string>> = {
  read_only: { edit: 'deny', bash: 'deny', webfetch: 'deny' },
  workspace_write: { edit: 'allow', bash: 'deny', webfetch: 'deny' },
  full_access: { edit: 'allow', bash: 'allow', webfetch: 'allow' },
};

export const opencodeAdapter: AgentAdapter = {
  id: 'opencode',
  displayName: 'OpenCode',
  executable: 'opencode',
  docsUrl: 'https://opencode.ai/docs/cli/',
  verifiedWithRealCli: false,
  capabilities: {
    structuredOutput: true,
    streaming: true,
    modelSelection: true,
    stdinInput: false,
    approvalRequests: false,
    resume: false,
    cancel: true,
    sandboxModes: false,
  },
  versionArgs: ['--version'],
  authCheck: {
    args: ['auth', 'list'],
    interpret: (exitCode, output) => (exitCode !== 0 ? 'unknown' : /\b0 credentials\b/i.test(output) ? 'unauthenticated' : 'authenticated'),
  },
  installGuidance: ['Instale o OpenCode seguindo https://opencode.ai/docs/ .'],
  npmPackage: null,
  nativeInstall: null,
  loginArgs: null,
  authGuidance: ['Execute `opencode auth login` em um terminal para configurar um provedor.'],

  buildInvocation(req) {
    rejectUnsupportedMcp(this.displayName, req.mcpServers);
    const args = ['run', '--format', 'json', '--dir', req.cwd];
    const model = cliModel(this.id, req.model);
    if (model) args.push('--model', model);
    args.push(req.prompt);
    return { args, stdin: undefined, env: { OPENCODE_PERMISSION: JSON.stringify(PERMISSIONS[req.permission]) }, envAllow: [] };
  },

  createParser() {
    return {
      parseLine(stream, line): AgentEvent[] {
        if (stream === 'stderr') return [{ kind: 'log', stream, text: line }];
        const ev = safeJson(line);
        if (!ev) return line.trim() ? [{ kind: 'log', stream, text: line }] : [];
        const type = str(ev.type);
        const part = obj(ev.part);
        if (type === 'text' && part.text) return [{ kind: 'message', text: str(part.text) }];
        if (type === 'tool_use' || part.type === 'tool') {
          const state = obj(part.state);
          const status = str(state.status);
          const tool = str(part.tool) || 'tool';
          if (status === 'completed' || status === 'error') {
            return [{ kind: 'tool_completed', tool, callId: str(part.callID) || null, ok: status === 'completed', detail: { title: state.title } }];
          }
          return [{ kind: 'tool_started', tool, callId: str(part.callID) || null, detail: { input: state.input } }];
        }
        if (type === 'error') return [{ kind: 'error', message: str(obj(ev.error).message) || str(ev.message) || 'Erro', fatal: true }];
        return [{ kind: 'log', stream, text: line }];
      },
    };
  },

  interpretResult: defaultInterpret,
};
