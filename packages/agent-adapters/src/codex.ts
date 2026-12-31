import type { PermissionMode } from '@bonsai-agent-studio/contracts';
import { cliModel, defaultInterpret, obj, safeJson, str, type AgentAdapter, type AgentEvent, type AgentMcpServer } from './types';

/**
 * Codex CLI — modo não interativo (`codex exec`).
 * Referência: https://developers.openai.com/codex/noninteractive e https://developers.openai.com/codex/cli/reference
 * - `--json`: stdout vira JSONL (thread.started, turn.started, turn.completed, turn.failed, item.*, error)
 * - `-` como PROMPT: lê o prompt do stdin
 * - `--sandbox` desta versão (0.167) grava a sessão como `permission_profile` somente leitura.
 *   A escrita no workspace vai em `-c default_permissions=":workspace"` (https://learn.chatgpt.com/docs/permissions.md).
 * - `--approve-for-me` no `codex exec`: no modo não interativo, comandos que pedem aprovação são recusados sem isso (`codex exec --help`).
 * - sem `--skip-git-repo-check`, `codex exec` sai com código 1 se não achar `.git` a partir do diretório de trabalho
 * - `-c key=value` cobre `mcp_servers` só nesta execução: https://developers.openai.com/codex/config-reference
 * - `codex login status`: exit 0 quando autenticado
 * - `codex exec resume` não aceita `--color`, `--sandbox`, `--cd` nem `--approve-for-me` depois de `resume` (`codex exec resume --help`). O perfil de permissão fica preso na sessão, então o chat não retoma a sessão anterior.
 * - `codex debug models` lista só os modelos visíveis para a conta autenticada. Um modelo do catálogo embutido pode ser recusado com conta ChatGPT.
 */
/** Frase fixa do `codex exec` quando `get_git_repo_root` não acha um `.git`. */
export const CODEX_UNTRUSTED_DIRECTORY = 'Not inside a trusted directory and --skip-git-repo-check was not specified.';

export function codexRejectedUntrustedDirectory(lines: readonly string[]): boolean {
  return lines.some((line) => line.includes(CODEX_UNTRUSTED_DIRECTORY));
}

const PERMISSION_PROFILE: Record<PermissionMode, string> = {
  read_only: ':read-only',
  workspace_write: ':workspace',
  full_access: ':danger-full-access',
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
    // O perfil de permissão fica preso na sessão. Retomar uma sessão somente leitura impediria gravar.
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
  authGuidance: ['Autenticar executa `codex login`. A confirmação da conta abre no navegador. O Bonsai Agent Studio não vê a senha nem grava o token.'],
  npmPackage: '@openai/codex',
  nativeInstall: null,
  registryPackage: '@openai/codex',
  loginArgs: ['login'],
  modelCatalog: { args: ['debug', 'models'], parse: listedCodexModels },

  buildInvocation(req) {
    const mcp = codexMcpOverrides(req.mcpServers ?? []);
    const args = ['exec'];
    if (req.permission === 'workspace_write') args.push('--approve-for-me');
    args.push('-c', `default_permissions=${tomlString(PERMISSION_PROFILE[req.permission])}`);
    if (req.resumeSessionId) {
      args.push('resume', req.resumeSessionId, '--json');
    } else {
      args.push('--json', '--color', 'never', '--cd', req.cwd);
    }
    const model = cliModel(req.model);
    if (model) args.push('--model', model);
    if (req.skipGitRepoCheck || !req.isGitRepo) args.push('--skip-git-repo-check');
    for (const override of mcp.args) args.push('-c', override);
    args.push('-');
    return { args, stdin: req.prompt, env: mcp.env, envAllow: ['OPENAI_API_KEY', 'CODEX_API_KEY'] };
  },

  createParser() {
    return {
      parseLine(stream, line): AgentEvent[] {
        if (stream === 'stderr') return codexModelSwitchNotice(line) ? [] : [{ kind: 'log', stream, text: line }];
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
          case 'error': {
            const message = str(ev.message) || 'Erro';
            if (codexModelSwitchNotice(message)) return [];
            return [{ kind: 'error', message, fatal: true }];
          }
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
    case 'error': {
      if (!completed) return [];
      const message = str(item.message);
      // A CLI manda isto como item de erro ao retomar com outro modelo. Não interrompe o turno.
      if (codexModelSwitchNotice(message)) return [];
      return [{ kind: 'error', message, fatal: false }];
    }
    default:
      return completed ? [{ kind: 'log', stream: 'stdout', text: `[${itemType}] ${truncate(JSON.stringify(item), 500)}` }] : [];
  }
}

/**
 * Traduz os MCPs do agente para `-c mcp_servers.*`.
 * O token fica numa variável de ambiente (`bearer_token_env_var` / `env_vars`), nunca no argumento.
 * https://developers.openai.com/codex/config-reference
 */
export function codexMcpOverrides(servers: AgentMcpServer[]): { args: string[]; env: Record<string, string> } {
  const args: string[] = [];
  const env: Record<string, string> = {};
  const used = new Set<string>();
  servers.forEach((server, index) => {
    const key = mcpConfigKey(server.name, used);
    // O `-c` faz merge com o config.toml. A chave `railway` de um stdio já
    // existente receberia `url` e o Codex recusa: "url is not supported for stdio".
    const prefix = `mcp_servers.bonsai_agent_studio_${key}`;
    args.push(`${prefix}.enabled=true`, `${prefix}.required=true`);
    if (server.transport === 'sse') throw new Error(`O Codex CLI não aceita o transporte SSE de “${server.name}”. Cadastre esse MCP como HTTP.`);
    if (server.transport === 'stdio') {
      if (!server.command.trim()) throw new Error(`Informe o executável do MCP “${server.name}”.`);
      args.push(`${prefix}.command=${tomlString(server.command.trim())}`);
      if (server.args.length > 0) args.push(`${prefix}.args=${tomlArray(server.args)}`);
      const names = Object.entries(server.env).map(([name, value], envIndex) => {
        const envName = `BONSAI_AGENT_STUDIO_MCP_${index}_ENV_${envIndex}`;
        env[envName] = value;
        return envName;
      });
      if (names.length > 0) args.push(`${prefix}.env_vars=${tomlArray(names)}`);
      return;
    }
    if (!/^https?:\/\//i.test(server.url.trim())) throw new Error(`Informe a URL do MCP “${server.name}”.`);
    args.push(`${prefix}.url=${tomlString(server.url.trim())}`);
    if (server.bearerToken) {
      const envName = `BONSAI_AGENT_STUDIO_MCP_${index}_BEARER`;
      env[envName] = server.bearerToken;
      args.push(`${prefix}.bearer_token_env_var=${tomlString(envName)}`);
    }
    const headers: Record<string, string> = {};
    for (const [header, value] of Object.entries(server.headers)) {
      if (server.bearerToken && header.toLowerCase() === 'authorization') continue;
      const envName = `BONSAI_AGENT_STUDIO_MCP_${index}_HDR_${Object.keys(headers).length}`;
      env[envName] = value;
      headers[header] = envName;
    }
    if (Object.keys(headers).length > 0) args.push(`${prefix}.env_http_headers=${tomlInlineTable(headers)}`);
  });
  return { args, env };
}

function mcpConfigKey(name: string, used: Set<string>): string {
  const base = name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'mcp';
  let key = base;
  let n = 2;
  while (used.has(key)) {
    key = `${base}-${n}`;
    n += 1;
  }
  used.add(key);
  return key;
}

function tomlString(value: string): string {
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

function tomlArray(values: string[]): string {
  return `[${values.map(tomlString).join(', ')}]`;
}

function tomlInlineTable(entries: Record<string, string>): string {
  return `{ ${Object.entries(entries).map(([key, value]) => `${tomlString(key)} = ${tomlString(value)}`).join(', ')} }`;
}

/** Modelos com `visibility: list` na saída de `codex debug models`. */
export function listedCodexModels(output: string): { id: string; label: string; description?: string }[] {
  const start = output.indexOf('{');
  if (start < 0) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(output.slice(start));
  } catch {
    return [];
  }
  const models = parsed && typeof parsed === 'object' && 'models' in parsed ? parsed.models : null;
  if (!Array.isArray(models)) return [];
  const listed: { id: string; label: string; description?: string }[] = [];
  for (const item of models) {
    if (!item || typeof item !== 'object') continue;
    const row = item as Record<string, unknown>;
    if (row.visibility !== 'list') continue;
    const id = typeof row.slug === 'string' ? row.slug.trim() : '';
    if (!id) continue;
    const label = typeof row.display_name === 'string' && row.display_name.trim() ? row.display_name.trim() : id;
    const description = typeof row.description === 'string' ? row.description.trim().slice(0, 300) : '';
    listed.push(description ? { id, label, description } : { id, label });
  }
  return listed;
}

function codexModelSwitchNotice(message: string): boolean {
  return /this session was recorded with model/i.test(message) && /resuming with/i.test(message);
}

function truncate(s: string, max = 4000): string {
  return s.length > max ? `${s.slice(0, max)}… (${s.length - max} caracteres omitidos)` : s;
}
