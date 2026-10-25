import { useState } from 'react';
import type { AdapterStatus, IntegrationConnection, TaskProviderInfo } from '@agent-studio/contracts';
import { call } from '../api';
import { useAction, useAsync } from '../hooks';
import { Badge, Button, Empty, ErrorBanner, Field, InfoBanner, Loading, PageHeader, confirmAction, formatDate } from '../ui';

const CAPABILITY_LABEL: Record<keyof AdapterStatus['capabilities'], string> = {
  structuredOutput: 'Saída estruturada',
  streaming: 'Streaming',
  modelSelection: 'Seleção de modelo',
  stdinInput: 'Entrada interativa durante a execução',
  approvalRequests: 'Pedidos de aprovação',
  resume: 'Retomar sessão',
  cancel: 'Cancelamento',
  sandboxModes: 'Modos de sandbox',
};

export function IntegrationsPage() {
  const adapters = useAsync(() => call('adapters.status', {}), []);
  const action = useAction();
  const refresh = () =>
    action.run(async () => {
      adapters.setData(await call('adapters.status', { refresh: true }));
    });

  return (
    <div className="page">
      <PageHeader title="Integrações" subtitle="CLIs de agentes detectadas neste computador e conexões com plataformas de tarefas." />
      <section className="stack">
        <div className="row between">
          <h2>CLIs de agentes</h2>
          <Button onClick={() => void refresh()} disabled={action.busy}>
            {action.busy ? 'Verificando…' : 'Verificar novamente'}
          </Button>
        </div>
        <InfoBanner>
          O Agent Studio não instala CLIs nem faz login por você. Ele apenas detecta o executável, a versão e o estado de autenticação usando os comandos documentados por
          cada ferramenta.
        </InfoBanner>
        <ErrorBanner message={adapters.error ?? action.error} onClose={action.clear} />
        {adapters.loading && !adapters.data ? <Loading /> : null}
        <div className="grid cols-2">
          {adapters.data?.map((a) => (
            <AdapterCard key={a.adapterId} status={a} />
          ))}
        </div>
      </section>
      <TaskPlatforms />
    </div>
  );
}

function AdapterCard({ status: a }: { status: AdapterStatus }) {
  return (
    <div className="card stack">
      <div className="row between">
        <h3>{a.displayName}</h3>
        <span className="row gap">
          {a.installed ? <Badge tone="success">instalado</Badge> : <Badge>não encontrado</Badge>}
          {a.installed ? (
            <Badge tone={a.auth === 'authenticated' ? 'success' : a.auth === 'unauthenticated' ? 'danger' : 'warn'}>
              {a.auth === 'authenticated' ? 'autenticado' : a.auth === 'unauthenticated' ? 'sem login' : 'login não verificado'}
            </Badge>
          ) : null}
        </span>
      </div>
      <dl className="kv">
        <dt>Executável</dt>
        <dd className="mono small">{a.executablePath ?? '—'}</dd>
        <dt>Versão</dt>
        <dd className="mono small">{a.version ?? '—'}</dd>
        <dt>Verificado em</dt>
        <dd className="small">{formatDate(a.checkedAt)}</dd>
      </dl>
      {a.problems.length > 0 ? (
        <ul className="problems">
          {a.problems.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      ) : null}
      {a.guidance.length > 0 ? (
        <ul className="guidance muted small">
          {a.guidance.map((g) => (
            <li key={g}>{g}</li>
          ))}
        </ul>
      ) : null}
      <div className="row gap wrap">
        {Object.entries(a.capabilities).map(([k, v]) => (
          <Badge key={k} tone={v ? 'info' : 'neutral'}>
            {v ? '✓' : '✗'} {CAPABILITY_LABEL[k as keyof AdapterStatus['capabilities']]}
          </Badge>
        ))}
      </div>
      <a className="small" href={a.docsUrl} target="_blank" rel="noreferrer">
        Documentação oficial
      </a>
    </div>
  );
}

function TaskPlatforms() {
  const providers = useAsync(() => call('integrations.providers', {}), []);
  const connections = useAsync(() => call('integrations.list', {}), []);
  const info = useAsync(() => call('app.info', {}), []);
  const [editing, setEditing] = useState<{ provider: TaskProviderInfo; connection: IntegrationConnection | null } | null>(null);

  return (
    <section className="stack">
      <h2>Plataformas de tarefas</h2>
      <InfoBanner>
        Nesta fase as integrações são <strong>somente leitura</strong>: testar conexão, listar projetos e importar tarefas. Tokens são cifrados pelo armazenamento seguro do
        sistema operacional e nunca gravados em texto simples. Os adapters ainda não foram validados contra as APIs reais (sem credenciais neste ambiente).
      </InfoBanner>
      {info.data && !info.data.secureStorageAvailable ? (
        <InfoBanner tone="warn">Armazenamento seguro do sistema indisponível: não é possível salvar credenciais.</InfoBanner>
      ) : null}
      <ErrorBanner message={providers.error ?? connections.error} />
      <div className="row gap">
        {providers.data?.map((p) => (
          <Button key={p.id} onClick={() => setEditing({ provider: p, connection: null })}>
            Conectar {p.displayName}
          </Button>
        ))}
      </div>
      {editing ? (
        <ConnectionForm
          key={editing.connection?.id ?? editing.provider.id}
          provider={editing.provider}
          connection={editing.connection}
          onDone={() => {
            setEditing(null);
            connections.reload();
          }}
        />
      ) : null}
      {connections.data?.length === 0 ? <Empty title="Nenhuma conexão configurada" /> : null}
      {connections.data?.map((c) => {
        const provider = providers.data?.find((p) => p.id === c.provider);
        return provider ? <ConnectionCard key={c.id} connection={c} provider={provider} onEdit={() => setEditing({ provider, connection: c })} onChanged={connections.reload} /> : null;
      })}
    </section>
  );
}

function ConnectionForm({ provider, connection, onDone }: { provider: TaskProviderInfo; connection: IntegrationConnection | null; onDone(): void }) {
  const [name, setName] = useState(connection?.name ?? provider.displayName);
  const [config, setConfig] = useState<Record<string, string>>(connection?.config ?? {});
  const [secret, setSecret] = useState('');
  const action = useAction();
  const missing = provider.configFields.filter((f) => f.required && !config[f.key]?.trim());
  const needsSecret = !connection?.hasSecret && !secret;

  const save = () =>
    action.run(async () => {
      await call('integrations.save', {
        id: connection?.id,
        provider: provider.id,
        name,
        config,
        secret: secret || undefined,
        allowWrite: false,
      });
      setSecret('');
      onDone();
    });

  return (
    <div className="card stack">
      <h3>
        {connection ? 'Editar' : 'Nova'} conexão — {provider.displayName}
      </h3>
      <Field label="Nome da conexão">
        <input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} />
      </Field>
      {provider.configFields.map((f) => (
        <Field key={f.key} label={`${f.label}${f.required ? '' : ' (opcional)'}`}>
          <input value={config[f.key] ?? ''} placeholder={f.placeholder} onChange={(e) => setConfig({ ...config, [f.key]: e.target.value })} />
        </Field>
      ))}
      <Field label={provider.secretLabel} hint={connection?.hasSecret ? 'Já existe uma credencial salva. Preencha apenas para substituí-la.' : 'Será cifrada pelo sistema operacional.'}>
        <input type="password" autoComplete="off" value={secret} onChange={(e) => setSecret(e.target.value)} />
      </Field>
      <a className="small" href={provider.docsUrl} target="_blank" rel="noreferrer">
        Como gerar a credencial (documentação oficial)
      </a>
      <ErrorBanner message={action.error} onClose={action.clear} />
      <div className="row gap">
        <Button variant="primary" onClick={() => void save()} disabled={action.busy || !name.trim() || missing.length > 0 || needsSecret}>
          Salvar
        </Button>
        <Button onClick={onDone}>Cancelar</Button>
      </div>
    </div>
  );
}

function ConnectionCard({ connection: c, provider, onEdit, onChanged }: { connection: IntegrationConnection; provider: TaskProviderInfo; onEdit(): void; onChanged(): void }) {
  const action = useAction();
  const [projects, setProjects] = useState<{ externalId: string; name: string; key: string | null }[] | null>(null);
  const [projectId, setProjectId] = useState('');
  const [limit, setLimit] = useState(50);
  const [message, setMessage] = useState<string | null>(null);

  const test = () =>
    action.run(async () => {
      const r = await call('integrations.test', { id: c.id });
      setMessage(r.ok ? `Conexão OK: ${r.message}` : `Falha: ${r.message}`);
      onChanged();
    });
  const loadProjects = () =>
    action.run(async () => {
      setProjects(await call('integrations.projects', { id: c.id }));
    });
  const importTasks = () =>
    action.run(async () => {
      const r = await call('integrations.import', { connectionId: c.id, externalProjectId: projectId || undefined, limit });
      setMessage(`Importação: ${r.imported} nova(s), ${r.updated} atualizada(s)${r.errors.length ? `, ${r.errors.length} erro(s): ${r.errors.slice(0, 3).join('; ')}` : ''}.`);
    });
  const remove = () => {
    if (!confirmAction(`Remover a conexão “${c.name}”? A credencial cifrada também será apagada. Tarefas já importadas permanecem.`)) return;
    void action.run(async () => {
      await call('integrations.delete', { id: c.id });
      onChanged();
    });
  };

  return (
    <div className="card stack">
      <div className="row between">
        <div>
          <h3>{c.name}</h3>
          <div className="muted small">
            {provider.displayName} · {c.lastTestedAt ? `testado em ${formatDate(c.lastTestedAt)}` : 'nunca testado'}
          </div>
        </div>
        <span className="row gap">
          <Badge tone={c.status === 'connected' ? 'success' : c.status === 'error' ? 'danger' : 'neutral'}>
            {c.status === 'connected' ? 'conectado' : c.status === 'error' ? 'erro' : 'não testado'}
          </Badge>
          <Badge>{c.hasSecret ? 'credencial salva' : 'sem credencial'}</Badge>
          <Badge>somente leitura</Badge>
        </span>
      </div>
      {c.lastTestMessage ? <div className="muted small">Último teste: {c.lastTestMessage}</div> : null}
      <div className="row gap wrap">
        <Button onClick={() => void test()} disabled={action.busy}>
          Testar conexão
        </Button>
        <Button onClick={() => void loadProjects()} disabled={action.busy}>
          Listar projetos
        </Button>
        <Button onClick={onEdit}>Editar</Button>
        <Button variant="danger" onClick={remove} disabled={action.busy}>
          Remover
        </Button>
      </div>
      {projects ? (
        <div className="row gap wrap">
          <select value={projectId} onChange={(e) => setProjectId(e.target.value)} aria-label="Projeto externo">
            <option value="">Todos os projetos</option>
            {projects.map((p) => (
              <option key={p.externalId} value={p.externalId}>
                {p.key ? `${p.key} — ` : ''}
                {p.name}
              </option>
            ))}
          </select>
          <label className="row gap small">
            Limite
            <input type="number" min={1} max={250} value={limit} onChange={(e) => setLimit(Math.min(250, Math.max(1, Number(e.target.value) || 1)))} style={{ width: 80 }} />
          </label>
          <Button variant="primary" onClick={() => void importTasks()} disabled={action.busy}>
            Importar tarefas
          </Button>
        </div>
      ) : null}
      {message ? <InfoBanner>{message}</InfoBanner> : null}
      <ErrorBanner message={action.error} onClose={action.clear} />
    </div>
  );
}
