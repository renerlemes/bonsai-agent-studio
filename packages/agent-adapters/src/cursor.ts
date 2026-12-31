import type { PermissionMode } from '@bonsai-agent-studio/contracts';
import { cliModel, defaultInterpret, obj, rejectUnsupportedMcp, safeJson, str, type AgentAdapter, type AgentEvent } from './types';

/**
 * Cursor CLI — modo print (`cursor-agent -p`; `agent` é o mesmo programa).
 * Referências: https://cursor.com/docs/cli/headless, https://cursor.com/docs/cli/reference/parameters
 * e https://cursor.com/docs/cli/reference/output-format
 * - `-p/--print` roda sem interação. Sem `--force` as alterações só são propostas, não gravadas.
 * - `--output-format stream-json`: JSONL com `system` (init com `session_id` e `model`), `user`, `assistant`,
 *   `tool_call` (`started`/`completed`, com um objeto `<nome>ToolCall` dentro de `tool_call`) e `result`.
 * - `--mode ask` explora o código sem editar; `--force` libera comandos e gravação; `--sandbox enabled|disabled`.
 * - `--trust` confia na pasta sem perguntar (só no modo print); `--resume <chatId>` retoma a conversa.
 * - `cursor-agent login`, `status` e `logout`; `CURSOR_API_KEY` autentica sem navegador.
 * O prompt vai como argumento (a documentação não descreve leitura de stdin); o processo roda sem shell.
 * Ainda não foi executado com a CLI real: os campos de `result` e `tool_call` seguem a documentação e,
 * quando não reconhecidos, aparecem como log bruto.
 */
const PERMISSION_ARGS: Record<PermissionMode, string[]> = {
  read_only: ['--mode', 'ask'],
  // `--force` também libera comandos; o sandbox é o que limita o alcance deles.
  workspace_write: ['--force', '--sandbox', 'enabled'],
  full_access: ['--force', '--sandbox', 'disabled'],
};

/**
 * A sandbox da CLI só existe no macOS e no Linux. No Windows a CLI recusa `--sandbox enabled` e até o padrão dela
 * (“Sandbox mode is enabled but not available”), então o modo vai desligado. Aqui `--force` roda comandos sem
 * a sandbox: a pasta do projeto não limita o que eles alcançam. Leitura continua em `--mode ask`.
 */
function permissionArgs(permission: PermissionMode, platform: NodeJS.Platform = process.platform): string[] {
  if (platform === 'win32') {
    return permission === 'read_only' ? ['--mode', 'ask', '--sandbox', 'disabled'] : ['--force', '--sandbox', 'disabled'];
  }
  return PERMISSION_ARGS[permission];
}

/**
 * Saída de `cursor-agent models`: linhas `<id> - <nome>` entre o título e a dica final. O `auto` fica de fora
 * porque o app já oferece Auto por conta própria. Há caracteres invisíveis no fim de algumas linhas.
 */
export function listedCursorModels(output: string): { id: string; label: string }[] {
  const listed: { id: string; label: string }[] = [];
  const seen = new Set<string>();
  for (const raw of output.split(/\r?\n/)) {
    const line = raw.replace(/\u001b\[[0-9;]*m/g, '').replace(/[\u200b-\u200d\ufeff]/g, '').trim();
    const match = /^([A-Za-z0-9][\w.\-[\],=]*) - (.+)$/.exec(line);
    if (!match) continue;
    const id = match[1]!;
    if (id === 'auto' || seen.has(id)) continue;
    seen.add(id);
    listed.push({ id, label: match[2]!.trim() });
  }
  return listed;
}

/** `writeToolCall` vira `write`. */
function toolName(key: string): string {
  return key.replace(/ToolCall$/, '') || 'tool';
}

export const cursorAdapter: AgentAdapter = {
  id: 'cursor-agent',
  displayName: 'Cursor CLI',
  executable: 'cursor-agent',
  docsUrl: 'https://cursor.com/docs/cli/headless',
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
    args: ['status'],
    // A documentação não descreve a saída de `status` sem conta; sem sucesso e sem aviso de login, fica como autenticado.
    interpret: (exitCode, output) => {
      if (exitCode === null) return 'unknown';
      if (exitCode !== 0 || /not logged in|logged out|not authenticated|login required|please log ?in/i.test(output)) return 'unauthenticated';
      return 'authenticated';
    },
  },
  installGuidance: [
    "Instale o Cursor CLI pelo comando oficial. No Windows: `irm 'https://cursor.com/install?win32=true' | iex`. No macOS, Linux e WSL: `curl https://cursor.com/install -fsS | bash` (https://cursor.com/docs/cli/overview).",
  ],
  authGuidance: ['Autenticar executa `cursor-agent login`. A confirmação da conta abre no navegador. O Bonsai Agent Studio não vê a senha nem grava o token.'],
  npmPackage: null,
  nativeInstall: 'cursor-cli',
  loginArgs: ['login'],
  modelCatalog: { args: ['models'], parse: listedCursorModels },
  // O catálogo tem mais de 200 variações. Começam ativas só estas famílias; o resto o usuário liga.
  defaultModel: (model) => /^(Grok 4\.7|Grok 4\.6|GPT-6\.2 Sol)(\s|$)/.test(model.label),

  buildInvocation(req) {
    rejectUnsupportedMcp(this.displayName, req.mcpServers);
    const args = ['-p', '--output-format', 'stream-json', '--trust', ...permissionArgs(req.permission)];
    if (req.resumeSessionId) args.push('--resume', req.resumeSessionId);
    // `auto` é um id do próprio `cursor-agent models`. Mandar explícito evita cair no último modelo escolhido na CLI.
    const model = req.model?.trim() === 'auto' ? 'auto' : cliModel(req.model);
    if (model) args.push('--model', model);
    args.push('--', req.prompt);
    return { args, stdin: undefined, env: {}, envAllow: ['CURSOR_API_KEY'] };
  },

  createParser() {
    return {
      parseLine(stream, line): AgentEvent[] {
        if (stream === 'stderr') return [{ kind: 'log', stream, text: line }];
        const ev = safeJson(line);
        if (!ev) return line.trim() ? [{ kind: 'log', stream, text: line }] : [];
        const type = str(ev.type);
        const subtype = str(ev.subtype);
        if (type === 'system' && subtype === 'init') return [{ kind: 'session', sessionId: str(ev.session_id), model: str(ev.model) }];
        if (type === 'user') return [];
        if (type === 'assistant') {
          const content = Array.isArray(obj(ev.message).content) ? (obj(ev.message).content as unknown[]) : [];
          return content
            .map(obj)
            .filter((block) => block.type === 'text' && str(block.text))
            .map((block) => ({ kind: 'message' as const, text: str(block.text) }));
        }
        if (type === 'tool_call') {
          const call = obj(ev.tool_call);
          const key = Object.keys(call)[0];
          if (!key) return [{ kind: 'log', stream, text: line }];
          const body = obj(call[key]);
          const tool = toolName(key);
          const callId = str(ev.call_id) || null;
          if (subtype === 'started') {
            const out: AgentEvent[] = [{ kind: 'tool_started', tool, callId, detail: { args: body.args } }];
            const path = str(obj(body.args).path);
            if (key === 'writeToolCall' && path) out.push({ kind: 'file_change', path, change: 'write' });
            return out;
          }
          const result = obj(body.result);
          const ok = 'success' in result ? true : 'error' in result || 'failure' in result || 'rejected' in result ? false : null;
          return [{ kind: 'tool_completed', tool, callId, ok, detail: {} }];
        }
        if (type === 'result') {
          const isError = ev.is_error === true || (subtype !== '' && subtype !== 'success');
          return [{ kind: 'final', text: str(ev.result), ok: !isError }];
        }
        return [{ kind: 'log', stream, text: line }];
      },
    };
  },

  interpretResult: defaultInterpret,
};
