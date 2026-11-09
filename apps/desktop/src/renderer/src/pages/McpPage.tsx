import { useEffect, useRef, useState } from 'react';
import { MCP_OAUTH_REDIRECT_URI, SaveMcpInputSchema, type McpAuth, type McpServer, type McpTestResult, type McpTransport, type SaveMcpInput } from '@agent-studio/contracts';
import { call } from '../api';
import { useApp } from '../app-context';
import { useAction, useAsync } from '../hooks';
import { Button, Empty, EmptySelectOption, ErrorBanner, Field, Loading, PageHeader, confirmAction, downloadJson, pickTextFile, safeFileName } from '../ui';

const INVALID_MCP_JSON = 'O JSON não é válido.';
const ENV_KEY = /^[A-Za-z_][A-Za-z0-9_]*$/;
const HEADER_KEY = /^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/;

interface McpDraft {
  id?: string;
  name: string;
  description: string;
  transport: McpTransport | null;
  command: string;
  argsText: string;
  envText: string;
  url: string;
  headersText: string;
  auth: McpAuth;
  bearerToken: string;
  oauthClientId: string;
  oauthGrantId: string | null;
  oauthConnected: boolean;
}

const blankDraft = (): McpDraft => ({
  name: '',
  description: '',
  transport: null,
  command: '',
  argsText: '',
  envText: '',
  url: '',
  headersText: '',
  auth: 'none',
  bearerToken: '',
  oauthClientId: '',
  oauthGrantId: null,
  oauthConnected: false,
});

function pairsText(map: Record<string, string>): string {
  return Object.entries(map)
    .map(([key, value]) => `${key}=${value}`)
    .join('\n');
}

function draftFrom(server: McpServer): McpDraft {
  return {
    id: server.id,
    name: server.name,
    description: server.description,
    transport: server.transport,
    command: server.command,
    argsText: server.args.join('\n'),
    envText: pairsText(server.env),
    url: server.url,
    headersText: pairsText(server.headers),
    auth: server.transport === 'stdio' ? 'none' : server.auth,
    bearerToken: server.bearerToken,
    oauthClientId: server.oauthClientId,
    oauthGrantId: null,
    oauthConnected: server.oauthConnected,
  };
}

function parsePairs(text: string, label: string, keyPattern: RegExp): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) throw new Error(`Cada ${label} deve estar no formato NOME=valor.`);
    const key = trimmed.slice(0, eq).trim();
    if (!keyPattern.test(key)) throw new Error(`Nome inválido: ${key}`);
    out[key] = trimmed.slice(eq + 1);
  }
  return out;
}

function toInput(draft: McpDraft, locked: Pick<SaveMcpInput, 'scope' | 'projectId'>): SaveMcpInput {
  if (!draft.transport) throw new Error('Informe o tipo.');
  const stdio = draft.transport === 'stdio';
  const auth = stdio ? 'none' : draft.auth;
  return {
    id: draft.id,
    name: draft.name.trim(),
    description: draft.description,
    transport: draft.transport,
    command: stdio ? draft.command.trim() : '',
    args: stdio ? draft.argsText.split(/\r?\n/).map((line) => line.trim()).filter(Boolean) : [],
    env: stdio ? parsePairs(draft.envText, 'variável', ENV_KEY) : {},
    url: stdio ? '' : draft.url.trim(),
    headers: stdio ? {} : parsePairs(draft.headersText, 'cabeçalho', HEADER_KEY),
    auth,
    bearerToken: auth === 'bearer' ? draft.bearerToken.trim() : '',
    oauthClientId: auth === 'oauth' ? draft.oauthClientId.trim() : '',
    oauthGrantId: auth === 'oauth' && draft.oauthGrantId ? draft.oauthGrantId : undefined,
    ...locked,
  };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function stringMap(value: unknown): Record<string, string> {
  const record = asRecord(value);
  if (!record) return {};
  const out: Record<string, string> = {};
  for (const [key, item] of Object.entries(record)) {
    if (typeof item === 'string') out[key] = item;
  }
  return out;
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

function oneServer(raw: unknown, fallbackName?: string): SaveMcpInput {
  const data = asRecord(raw);
  if (!data) throw new Error(INVALID_MCP_JSON);
  const command = typeof data.command === 'string' ? data.command : '';
  const url = typeof data.url === 'string' ? data.url : '';
  const transport = data.transport === 'http' || data.transport === 'sse' || data.transport === 'stdio' ? data.transport : url && !command ? 'http' : 'stdio';
  const auth = transport !== 'stdio' && (data.auth === 'bearer' || data.auth === 'oauth') ? data.auth : 'none';
  const name = typeof data.name === 'string' && data.name.trim() ? data.name : (fallbackName ?? '');
  return {
    name,
    description: typeof data.description === 'string' ? data.description : '',
    transport,
    command,
    args: stringList(data.args),
    env: stringMap(data.env),
    url,
    headers: stringMap(data.headers),
    auth,
    bearerToken: auth === 'bearer' && typeof data.bearerToken === 'string' ? data.bearerToken : '',
    oauthClientId: auth === 'oauth' && typeof data.oauthClientId === 'string' ? data.oauthClientId : '',
    scope: 'global',
    projectId: null,
  };
}

function serversInFile(text: string) {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(INVALID_MCP_JSON);
  }
  const root = asRecord(parsed);
  if (!root) throw new Error(INVALID_MCP_JSON);
  try {
    const wrapped = root.kind === 'agent-studio/mcp' ? [oneServer(root.server)] : null;
    const map = asRecord(root.mcpServers);
    const found = wrapped ?? (map ? Object.entries(map).map(([name, config]) => oneServer(config, name)) : [oneServer(root)]);
    return found.map((server) => SaveMcpInputSchema.parse(server));
  } catch (err) {
    if (err instanceof Error && err.message === INVALID_MCP_JSON) throw err;
    throw new Error(INVALID_MCP_JSON);
  }
}

function exportServer(server: McpServer) {
  const { id: _id, projectId: _projectId, createdAt: _createdAt, updatedAt: _updatedAt, oauthConnected: _oauthConnected, ...data } = server;
  downloadJson(`${safeFileName(server.name)}.mcp.json`, { kind: 'agent-studio/mcp', schemaVersion: 1, server: data });
}

function transportLabel(transport: McpTransport): string {
  if (transport === 'http') return 'HTTP';
  if (transport === 'sse') return 'SSE';
  return 'STDIO';
}

function authLabel(auth: McpAuth): string {
  if (auth === 'bearer') return 'Bearer';
  if (auth === 'oauth') return 'OAuth';
  return 'Nenhuma';
}

function destination(server: McpServer): string {
  if (server.transport === 'stdio') return [server.command, ...server.args].filter(Boolean).join(' ');
  return server.url;
}

export function McpPage({ globalOnly = false, embedded = false }: { globalOnly?: boolean; embedded?: boolean }) {
  const { currentProject } = useApp();
  const servers = useAsync(() => call('mcps.list', globalOnly || !currentProject ? {} : { projectId: currentProject.id }), [globalOnly, currentProject?.id]);
  const action = useAction();
  const [draft, setDraft] = useState<McpDraft | null>(null);
  const [globalChoice, setGlobalChoice] = useState('');
  const list = servers.data?.filter((server) => (globalOnly ? server.scope === 'global' : server.scope === 'project' && server.projectId === currentProject?.id));
  const globalServers = [...(servers.data ?? []).filter((server) => server.scope === 'global')].sort((a, b) => a.name.localeCompare(b.name, 'pt-BR') || a.id.localeCompare(b.id));
  const ordered = [...(list ?? [])].sort((a, b) => a.name.localeCompare(b.name, 'pt-BR') || a.id.localeCompare(b.id));
  const scope = (): Pick<SaveMcpInput, 'scope' | 'projectId'> =>
    globalOnly ? { scope: 'global', projectId: null } : { scope: 'project', projectId: currentProject?.id ?? null };

  const importFile = () =>
    action.run(async () => {
      const text = await pickTextFile('.json,application/json');
      if (!text) return;
      const found = serversInFile(text);
      for (const server of found) await call('mcps.save', { ...server, id: undefined, ...scope() });
      servers.reload();
    });

  const removeServer = (server: McpServer) => {
    void (async () => {
      const ok = await confirmAction(`O servidor MCP “${server.name}” será excluído.`, { title: 'Excluir MCP' });
      if (!ok) return;
      await action.run(async () => {
        await call('mcps.delete', { id: server.id });
        if (draft?.id === server.id) setDraft(null);
        servers.reload();
      });
    })();
  };

  const installGlobal = () =>
    action.run(async () => {
      if (!currentProject || !globalChoice) return;
      const source = globalServers.find((server) => server.id === globalChoice);
      if (!source) return;
      const already = (servers.data ?? []).some((server) => server.projectId === currentProject.id && server.name === source.name);
      if (!already) {
        const { id: _id, createdAt: _createdAt, updatedAt: _updatedAt, ...rest } = source;
        await call('mcps.save', { ...rest, scope: 'project', projectId: currentProject.id });
      }
      setGlobalChoice('');
      servers.reload();
    });

  return (
    <div className={globalOnly || embedded ? 'settings-embed' : 'page'}>
      <PageHeader
        title="MCP"
        subtitle={
          globalOnly
            ? 'Servidores MCP globais. Dá para instalá-los em cada projeto.'
            : 'Servidores MCP deste projeto. Qualquer agente da execução pode usá-los.'
        }
        actions={
          <>
            {globalOnly ? null : (
              <span className="row gap">
                <select value={globalChoice} onChange={(e) => setGlobalChoice(e.target.value)} aria-label="MCP global">
                  <EmptySelectOption empty={globalServers.length === 0} />
                  {globalServers.length > 0 ? <option value="">MCP globais…</option> : null}
                  {globalServers.map((server) => (
                    <option key={server.id} value={server.id} title={server.description}>
                      {server.name}
                    </option>
                  ))}
                </select>
                <Button onClick={() => void installGlobal()} disabled={!globalChoice || action.busy || !currentProject}>
                  Instalar
                </Button>
              </span>
            )}
            <Button onClick={() => void importFile()} disabled={!globalOnly && !currentProject}>
              <UploadIcon />
              Importar
            </Button>
            <Button variant="primary" onClick={() => setDraft(blankDraft())} disabled={!globalOnly && !currentProject}>
              <PlusIcon />
              Novo MCP
            </Button>
          </>
        }
      />
      <ErrorBanner message={servers.error ?? action.error} onClose={action.clear} />
      {draft ? (
        <McpEditor
          key={draft.id ?? 'new'}
          initial={draft}
          locked={scope()}
          onCancel={() => setDraft(null)}
          onSaved={() => {
            servers.reload();
            setDraft(null);
          }}
        />
      ) : null}
      {servers.loading && !servers.data ? <Loading /> : null}
      {list?.length === 0 ? (
        <Empty title={globalOnly ? 'Nenhum MCP global' : 'Nenhum MCP deste projeto'}>Crie um servidor ou importe um JSON.</Empty>
      ) : null}
      {ordered.length > 0 ? (
        <div className="task-table mcp-table">
          <div className="task-table-head">
            <span>Nome</span>
            <span>Tipo</span>
            <span>Destino</span>
            <span />
          </div>
          {ordered.map((server) => (
            <div key={server.id} className="task-row">
              <strong className="ellipsis" title={server.description}>
                {server.name}
              </strong>
              <span>{transportLabel(server.transport)}</span>
              <span className="ellipsis" title={destination(server)}>
                {destination(server) || <span className="muted">—</span>}
              </span>
              <div className="task-actions">
                <button type="button" className="task-icon" aria-label={`Exportar ${server.name}`} title="Exportar" onClick={() => exportServer(server)}>
                  <DownloadIcon />
                </button>
                <button type="button" className="task-icon" aria-label={`Editar ${server.name}`} title="Editar" onClick={() => setDraft(draftFrom(server))}>
                  <PencilIcon />
                </button>
                <button type="button" className="task-icon danger" aria-label={`Excluir ${server.name}`} title="Excluir" onClick={() => removeServer(server)}>
                  <TrashIcon />
                </button>
              </div>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function McpEditor({
  initial,
  locked,
  onCancel,
  onSaved,
}: {
  initial: McpDraft;
  locked: Pick<SaveMcpInput, 'scope' | 'projectId'>;
  onCancel(): void;
  onSaved(server: McpServer): void;
}) {
  const [form, setForm] = useState(initial);
  const action = useAction();
  const authAction = useAction();
  const probe = useAction();
  const [result, setResult] = useState<McpTestResult | null>(null);
  const connectionKey = [form.transport, form.command, form.argsText, form.envText, form.url, form.headersText, form.auth, form.bearerToken, form.oauthClientId, form.oauthGrantId ?? '', form.oauthConnected ? '1' : '0'].join('\u0000');
  const keyRef = useRef(connectionKey);
  keyRef.current = connectionKey;
  const close = () => {
    if (!action.busy && !authAction.busy) onCancel();
  };
  const remote = form.transport === 'http' || form.transport === 'sse';
  const bearerReady = form.auth !== 'bearer' || form.bearerToken.trim() !== '';
  const oauthReady = form.auth !== 'oauth' || form.oauthConnected;
  const ready = form.name.trim() !== '' && form.transport !== null && (remote ? form.url.trim() !== '' : form.command.trim() !== '') && bearerReady;
  const canTest = form.transport !== null && (remote ? form.url.trim() !== '' : form.command.trim() !== '') && bearerReady && oauthReady;

  useEffect(() => {
    setResult(null);
  }, [connectionKey]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || document.querySelector('[data-testid="confirm-dialog"]')) return;
      close();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  });

  const save = () =>
    action.run(async () => {
      onSaved(await call('mcps.save', toInput(form, locked)));
    });

  const test = () => {
    const key = connectionKey;
    void probe.run(async () => {
      const draft = toInput(form, locked);
      const found = await call('mcps.test', {
        transport: draft.transport,
        command: draft.command,
        args: draft.args,
        env: draft.env,
        url: draft.url,
        headers: draft.headers,
        auth: draft.auth,
        bearerToken: draft.bearerToken,
        serverId: draft.id,
        oauthGrantId: draft.oauthGrantId,
      });
      if (keyRef.current !== key) return;
      setResult(found);
    });
  };

  const authorize = () => {
    const url = form.url.trim();
    void authAction.run(async () => {
      const granted = await call('mcps.authorize', { url, clientId: form.oauthClientId.trim() });
      setForm((current) => (current.auth === 'oauth' ? { ...current, oauthClientId: granted.clientId, oauthGrantId: granted.grantId, oauthConnected: true } : current));
    });
  };

  return (
    <div className="confirm-backdrop" onMouseDown={close}>
      <form
        className="form-dialog mcp-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="mcp-form-title"
        data-testid="mcp-form"
        onMouseDown={(event) => event.stopPropagation()}
        onSubmit={(event) => {
          event.preventDefault();
          if (action.busy || authAction.busy || !ready) return;
          void save();
        }}
      >
        <div className="form-dialog-head">
          <h2 id="mcp-form-title">{form.id ? 'Editar MCP' : 'Novo MCP'}</h2>
          <button type="button" className="confirm-close" aria-label="Fechar" onClick={close}>
            <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
              <path d="M4.5 4.5 11.5 11.5M11.5 4.5 4.5 11.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
            </svg>
          </button>
        </div>
        <div className="form-dialog-body">
          <div className="mcp-form-columns">
          <div className="stack">
          <ErrorBanner message={authAction.error ?? action.error} onClose={() => { authAction.clear(); action.clear(); }} />
          <Field label="Nome" required>
            <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} maxLength={120} />
          </Field>
          <Field label="Descrição">
            <input value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} maxLength={2000} />
          </Field>
          <div className="field">
            <span className="field-label">
              Tipo
              <span className="field-required" title="Obrigatório">
                *<span className="field-required-text"> obrigatório</span>
              </span>
            </span>
            <div className="cm-trigger-bar" role="radiogroup" aria-label="Tipo" aria-required="true">
              {(['http', 'sse', 'stdio'] as const).map((id) => (
                <button
                  key={id}
                  type="button"
                  role="radio"
                  aria-checked={form.transport === id}
                  className={form.transport === id ? 'selected' : ''}
                  onClick={() => setForm({ ...form, transport: id, ...(id === 'stdio' ? { auth: 'none' as const, oauthGrantId: null, oauthConnected: false } : {}) })}
                >
                  {transportLabel(id)}
                </button>
              ))}
            </div>
          </div>
          {form.transport === 'stdio' ? (
            <>
              <Field label="Executável" required hint="Sem shell. Ex.: npx">
                <input className="mono" value={form.command} onChange={(e) => setForm({ ...form, command: e.target.value })} maxLength={2000} spellCheck={false} />
              </Field>
              <Field label="Argumentos" hint="Um por linha.">
                <textarea className="mono" rows={4} value={form.argsText} onChange={(e) => setForm({ ...form, argsText: e.target.value })} spellCheck={false} />
              </Field>
              <Field label="Variáveis de ambiente" hint="Uma por linha, no formato NOME=valor. O valor é cifrado pelo sistema operacional.">
                <textarea className="mono" rows={4} value={form.envText} onChange={(e) => setForm({ ...form, envText: e.target.value })} spellCheck={false} />
              </Field>
            </>
          ) : form.transport ? (
            <>
              <Field label="URL" required>
                <input className="mono" value={form.url} onChange={(e) => setForm({ ...form, url: e.target.value })} maxLength={2000} spellCheck={false} placeholder="https://" />
              </Field>
              <div className="field">
                <span className="field-label">Autenticação</span>
                <div className="cm-trigger-bar" role="radiogroup" aria-label="Autenticação">
                  {(['none', 'bearer', 'oauth'] as const).map((id) => (
                    <button
                      key={id}
                      type="button"
                      role="radio"
                      aria-checked={form.auth === id}
                      className={form.auth === id ? 'selected' : ''}
                      disabled={authAction.busy}
                      onClick={() => setForm({ ...form, auth: id })}
                    >
                      {authLabel(id)}
                    </button>
                  ))}
                </div>
              </div>
              {form.auth === 'bearer' ? (
                <Field label="Token" required hint="Enviado como Authorization: Bearer. O valor é cifrado pelo sistema operacional e substitui um cabeçalho Authorization.">
                  <input type="password" autoComplete="off" value={form.bearerToken} onChange={(e) => setForm({ ...form, bearerToken: e.target.value })} maxLength={16000} spellCheck={false} />
                </Field>
              ) : null}
              {form.auth === 'oauth' ? (
                <>
                  <Field label="Client ID" hint={`Opcional. Vazio usa o registro automático do servidor. Se informar um Client ID, cadastre o redirect ${MCP_OAUTH_REDIRECT_URI}.`}>
                    <input className="mono" value={form.oauthClientId} onChange={(e) => setForm({ ...form, oauthClientId: e.target.value, oauthGrantId: null, oauthConnected: false })} maxLength={2000} spellCheck={false} />
                  </Field>
                  <div className="mcp-auth-status">
                    <Button onClick={authorize} disabled={authAction.busy || action.busy || !/^https?:\/\//i.test(form.url.trim())}>
                      {authAction.busy ? 'Aguardando o navegador…' : form.oauthConnected ? 'Autenticar de novo' : 'Autenticar'}
                    </Button>
                    <span className={form.oauthConnected ? 'assistant-feedback ok' : 'muted'}>{form.oauthConnected ? 'Autenticado' : 'Não autenticado'}</span>
                  </div>
                </>
              ) : null}
              <Field label="Cabeçalhos" hint="Um por linha, no formato Nome=valor. O valor é cifrado pelo sistema operacional.">
                <textarea className="mono" rows={4} value={form.headersText} onChange={(e) => setForm({ ...form, headersText: e.target.value })} spellCheck={false} />
              </Field>
            </>
          ) : null}
          </div>
          <aside className="mcp-form-tools">
            <div className="row between">
              <h3>Tools</h3>
              <Button onClick={test} disabled={!canTest || probe.busy || action.busy || authAction.busy}>
                {probe.busy ? 'Testando…' : 'Testar conexão'}
              </Button>
            </div>
            <ErrorBanner message={probe.error} onClose={probe.clear} />
            {probe.busy ? <Loading /> : null}
            {!probe.busy && result?.ok === false ? <ErrorBanner message={result.message} /> : null}
            {!probe.busy && result?.ok ? <p className="assistant-feedback ok small">{result.message}</p> : null}
            {!probe.busy && !result && !probe.error ? <p className="muted small">Teste a conexão para ver as tools.</p> : null}
            {!probe.busy && result?.ok && result.tools.length === 0 ? <Empty title="Nenhuma tool" /> : null}
            {!probe.busy && result?.ok && result.tools.length > 0 ? (
              <ul className="mcp-tool-list">
                {result.tools.map((tool, index) => (
                  <li key={`${tool.name}-${index}`}>
                    <strong>{tool.name}</strong>
                    {tool.description ? <p>{tool.description}</p> : null}
                  </li>
                ))}
              </ul>
            ) : null}
          </aside>
          </div>
        </div>
        <div className="form-dialog-actions">
          <Button onClick={close} disabled={action.busy || authAction.busy}>
            Cancelar
          </Button>
          <Button variant="primary" type="submit" disabled={action.busy || authAction.busy || !ready}>
            Salvar
          </Button>
        </div>
      </form>
    </div>
  );
}

function DownloadIcon() {
  return (
    <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
      <path d="M8 2.6v6.8M5.2 6.6 8 9.4l2.8-2.8" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M3.2 11.2v1.1a.9.9 0 0 0 .9.9h7.8a.9.9 0 0 0 .9-.9v-1.1" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function UploadIcon() {
  return (
    <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
      <path d="M8 9.4V2.6M5.2 5.2 8 2.4l2.8 2.8" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M3.2 11.2v1.1a.9.9 0 0 0 .9.9h7.8a.9.9 0 0 0 .9-.9v-1.1" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function PlusIcon() {
  return (
    <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
      <path d="M8 3.2v9.6M3.2 8h9.6" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  );
}

function PencilIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path d="M9.2 3.3 12.7 6.8 6.1 13.4 2.4 13.6 2.6 9.9Z" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
      <path d="M8.2 4.3 11.7 7.8" fill="none" stroke="currentColor" strokeWidth="1.3" />
    </svg>
  );
}

function TrashIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path d="M3.2 4.2h9.6M6.2 4.2V2.8h3.6v1.4M4.2 4.2l.6 9h6.4l.6-9" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
