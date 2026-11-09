import { useState } from 'react';
import type { IntegrationConnection, TaskProviderInfo } from '@agent-studio/contracts';
import { call } from '../api';
import { useAction, useAsync } from '../hooks';
import { Badge, Button, Empty, EmptySelectOption, ErrorBanner, Field, InfoBanner, PageHeader, confirmAction, formatDate } from '../ui';

export function IntegrationsPage() {
  return (
    <div className="page">
      <PageHeader title="Integrações" subtitle="Azure DevOps, Linear e Jira." />
      <TaskPlatforms />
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
      <InfoBanner>
        Nesta fase as integrações são <strong>somente leitura</strong>: testar conexão, listar projetos e importar tarefas. Tokens são cifrados pelo armazenamento seguro do
        sistema operacional e nunca gravados em texto simples. As integrações ainda não foram validadas contra as APIs reais (sem credenciais neste ambiente).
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
    <form
      className="card stack"
      onSubmit={(event) => {
        event.preventDefault();
        if (action.busy || !name.trim() || missing.length > 0 || needsSecret) return;
        void save();
      }}
    >
      <h3>
        {connection ? 'Editar' : 'Nova'} conexão — {provider.displayName}
      </h3>
      <Field label="Nome da conexão" required>
        <input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} />
      </Field>
      {provider.configFields.map((f) => (
        <Field key={f.key} label={f.required ? f.label : `${f.label} (opcional)`} required={f.required}>
          <input value={config[f.key] ?? ''} placeholder={f.placeholder} onChange={(e) => setConfig({ ...config, [f.key]: e.target.value })} />
        </Field>
      ))}
      <Field label={provider.secretLabel} required={!connection?.hasSecret} hint={connection?.hasSecret ? 'Já existe uma credencial salva. Preencha apenas para substituí-la.' : 'Será cifrada pelo sistema operacional.'}>
        <input type="password" autoComplete="off" value={secret} onChange={(e) => setSecret(e.target.value)} />
      </Field>
      <a className="small" href={provider.docsUrl} target="_blank" rel="noreferrer">
        Como gerar a credencial (documentação oficial)
      </a>
      <ErrorBanner message={action.error} onClose={action.clear} />
      <div className="row gap">
        <Button onClick={onDone}>Cancelar</Button>
        <Button variant="primary" type="submit" disabled={action.busy || !name.trim() || missing.length > 0 || needsSecret}>
          Salvar
        </Button>
      </div>
    </form>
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
    void (async () => {
      const ok = await confirmAction(`A conexão “${c.name}” será removida. A credencial cifrada também será apagada. Tarefas já importadas permanecem.`, {
        title: 'Excluir conexão',
      });
      if (!ok) return;
      await action.run(async () => {
        await call('integrations.delete', { id: c.id });
        onChanged();
      });
    })();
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
            {c.status === 'connected' ? 'Conectado' : c.status === 'error' ? 'Erro' : 'Não testado'}
          </Badge>
          <Badge>{c.hasSecret ? 'Credencial salva' : 'Sem credencial'}</Badge>
          <Badge>Somente leitura</Badge>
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
            <EmptySelectOption empty={projects.length === 0} />
            {projects.length > 0 ? <option value="">Todos os projetos</option> : null}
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
