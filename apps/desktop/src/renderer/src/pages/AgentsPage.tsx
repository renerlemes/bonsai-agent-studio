import { useState } from 'react';
import { SaveAgentInputSchema, type AgentDefinition, type PermissionMode, type SaveAgentInput } from '@agent-studio/contracts';
import { TOOL_CATALOG } from '@agent-studio/tool-registry';
import { call } from '../api';
import { useApp } from '../app-context';
import { useAction, useAsync } from '../hooks';
import { Badge, Button, Empty, ErrorBanner, Field, InfoBanner, Loading, PageHeader, confirmAction, downloadJson, pickTextFile, safeFileName } from '../ui';
import { TemplatesMenu } from '../components/TemplatesMenu';

const PERMISSION_LABEL: Record<PermissionMode, string> = {
  read_only: 'Somente leitura',
  workspace_write: 'Escrita no workspace',
  full_access: 'Acesso total (sem sandbox)',
};

const newAgent = (adapterId: string, projectId: string | null): SaveAgentInput => ({
  name: 'Novo agente',
  role: '',
  instructions: '',
  provider: '',
  model: '',
  adapterId,
  skillIds: [],
  toolIds: ['fs.read'],
  limits: { timeoutMs: 15 * 60 * 1000, maxRetries: 0, maxOutputBytes: 20 * 1024 * 1024 },
  permissions: { mode: 'read_only', requireApprovalForSensitive: true, allowNetwork: false },
  projectId,
});

const toInput = (a: AgentDefinition): SaveAgentInput => {
  const { createdAt: _c, updatedAt: _u, ...rest } = a;
  return rest;
};

export function AgentsPage() {
  const agents = useAsync(() => call('agents.list', {}), []);
  const settings = useAsync(() => call('settings.get', {}), []);
  const action = useAction();
  const [draft, setDraft] = useState<SaveAgentInput | null>(null);

  const importFile = () =>
    action.run(async () => {
      const text = await pickTextFile();
      if (!text) return;
      const parsed: unknown = JSON.parse(text);
      const data = parsed && typeof parsed === 'object' && 'kind' in parsed && parsed.kind === 'agent-studio/agent' && 'agent' in parsed ? parsed.agent : parsed;
      const input = SaveAgentInputSchema.parse({ ...(data as object), id: undefined, skillIds: [] });
      const saved = await call('agents.save', input);
      agents.reload();
      setDraft(toInput(saved));
    });

  return (
    <div className="page">
      <PageHeader
        title="Agentes"
        subtitle="Definições de agentes: papel, instruções, adapter de execução, skills, ferramentas, limites e permissões."
        actions={
          <>
            <TemplatesMenu kind="agent" onInstalled={agents.reload} />
            <Button onClick={() => void importFile()}>Importar JSON</Button>
            <Button variant="primary" onClick={() => setDraft(newAgent(settings.data?.defaultAdapterId ?? 'codex-cli', null))}>
              Novo agente
            </Button>
          </>
        }
      />
      <ErrorBanner message={agents.error ?? action.error} onClose={action.clear} />
      <div className="split">
        <section className="card list-pane">
          {agents.loading && !agents.data ? <Loading /> : null}
          {agents.data?.length === 0 ? <Empty title="Nenhum agente">Crie um agente ou instale um template.</Empty> : null}
          <ul className="select-list">
            {agents.data?.map((a) => (
              <li key={a.id}>
                <button type="button" className={`select-item ${draft?.id === a.id ? 'active' : ''}`} onClick={() => setDraft(toInput(a))}>
                  <span className="row between">
                    <strong>{a.name}</strong>
                    <Badge tone={a.permissions.mode === 'read_only' ? 'neutral' : a.permissions.mode === 'full_access' ? 'danger' : 'warn'}>{PERMISSION_LABEL[a.permissions.mode]}</Badge>
                  </span>
                  <span className="muted small">
                    {a.role || 'sem papel'} · {a.adapterId}
                    {a.model ? ` · ${a.model}` : ''}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </section>
        <section className="detail-pane">
          {draft ? (
            <AgentEditor
              key={draft.id ?? 'new'}
              initial={draft}
              onSaved={(a) => {
                agents.reload();
                setDraft(toInput(a));
              }}
              onDeleted={() => {
                agents.reload();
                setDraft(null);
              }}
            />
          ) : (
            <Empty title="Selecione ou crie um agente" />
          )}
        </section>
      </div>
    </div>
  );
}

function AgentEditor({ initial, onSaved, onDeleted }: { initial: SaveAgentInput; onSaved(a: AgentDefinition): void; onDeleted(): void }) {
  const { currentProject } = useApp();
  const [form, setForm] = useState<SaveAgentInput>(initial);
  const adapters = useAsync(() => call('adapters.status', {}), []);
  const skills = useAsync(() => call('skills.list', {}), []);
  const settings = useAsync(() => call('settings.get', {}), []);
  const action = useAction();
  const limits = { timeoutMs: 15 * 60 * 1000, maxRetries: 0, maxOutputBytes: 20 * 1024 * 1024, ...form.limits };
  const perms = { mode: 'read_only' as PermissionMode, requireApprovalForSensitive: true, allowNetwork: false, ...form.permissions };
  const skillIds = form.skillIds ?? [];
  const toolIds = form.toolIds ?? [];
  const maxPermission = settings.data?.security.maxAgentPermission;
  const order: PermissionMode[] = ['read_only', 'workspace_write', 'full_access'];
  const exceedsGlobal = maxPermission ? order.indexOf(perms.mode) > order.indexOf(maxPermission) : false;
  const adapter = adapters.data?.find((a) => a.adapterId === form.adapterId);

  const save = () =>
    action.run(async () => {
      const saved = await call('agents.save', { ...form, limits, permissions: perms });
      onSaved(saved);
    });
  const duplicate = () =>
    action.run(async () => {
      if (!form.id) return;
      onSaved(await call('agents.duplicate', { id: form.id }));
    });
  const remove = () => {
    if (!form.id || !confirmAction(`Excluir o agente “${form.name}”? Workflows que o usam ficarão inválidos.`)) return;
    void action.run(async () => {
      await call('agents.delete', { id: form.id! });
      onDeleted();
    });
  };
  const exportJson = () => {
    const { id: _id, skillIds: _s, ...agent } = { ...form, limits, permissions: perms };
    downloadJson(`${safeFileName(form.name)}.agent.json`, { kind: 'agent-studio/agent', schemaVersion: 1, agent });
  };

  return (
    <div className="card stack">
      <div className="row between">
        <h2>{form.id ? form.name : 'Novo agente'}</h2>
        <div className="row gap">
          {form.id ? (
            <>
              <Button onClick={exportJson}>Exportar</Button>
              <Button onClick={() => void duplicate()} disabled={action.busy}>
                Duplicar
              </Button>
              <Button variant="danger" onClick={remove} disabled={action.busy}>
                Excluir
              </Button>
            </>
          ) : null}
          <Button variant="primary" onClick={() => void save()} disabled={action.busy || !form.name.trim()}>
            Salvar
          </Button>
        </div>
      </div>
      <ErrorBanner message={action.error} onClose={action.clear} />
      <div className="grid cols-2">
        <Field label="Nome">
          <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} maxLength={120} />
        </Field>
        <Field label="Papel">
          <input value={form.role ?? ''} onChange={(e) => setForm({ ...form, role: e.target.value })} placeholder="ex.: Desenvolvedor, Revisor" maxLength={200} />
        </Field>
        <Field label="Adapter de execução" hint={adapter ? (adapter.installed ? `Encontrado: ${adapter.version ?? adapter.executablePath ?? ''}` : 'CLI não encontrada neste computador') : undefined}>
          <select value={form.adapterId} onChange={(e) => setForm({ ...form, adapterId: e.target.value })}>
            {adapters.data?.map((a) => (
              <option key={a.adapterId} value={a.adapterId}>
                {a.displayName}
              </option>
            ))}
            {!adapters.data?.some((a) => a.adapterId === form.adapterId) ? <option value={form.adapterId}>{form.adapterId}</option> : null}
          </select>
        </Field>
        <Field label="Modelo" hint="Vazio = padrão da CLI. Passado com a opção de modelo do adapter.">
          <input value={form.model ?? ''} onChange={(e) => setForm({ ...form, model: e.target.value })} maxLength={120} />
        </Field>
        <Field label="Provedor (informativo)">
          <input value={form.provider ?? ''} onChange={(e) => setForm({ ...form, provider: e.target.value })} placeholder="ex.: openai" maxLength={60} />
        </Field>
        <Field label="Escopo">
          <select value={form.projectId ?? ''} onChange={(e) => setForm({ ...form, projectId: e.target.value || null })}>
            <option value="">Global</option>
            {currentProject ? <option value={currentProject.id}>Projeto: {currentProject.name}</option> : null}
            {form.projectId && form.projectId !== currentProject?.id ? <option value={form.projectId}>Outro projeto</option> : null}
          </select>
        </Field>
      </div>
      <Field label="Instruções" hint="Somadas às skills e ao prompt do nó do workflow.">
        <textarea rows={8} value={form.instructions ?? ''} onChange={(e) => setForm({ ...form, instructions: e.target.value })} className="mono" />
      </Field>

      <h3>Permissões</h3>
      <div className="grid cols-2">
        <Field label="Modo de permissão" hint="Mapeado para o modo de sandbox/aprovação da CLI.">
          <select value={perms.mode} onChange={(e) => setForm({ ...form, permissions: { ...perms, mode: e.target.value as PermissionMode } })}>
            {order.map((m) => (
              <option key={m} value={m}>
                {PERMISSION_LABEL[m]}
              </option>
            ))}
          </select>
        </Field>
        <div className="stack">
          <label className="check">
            <input type="checkbox" checked={perms.allowNetwork} onChange={(e) => setForm({ ...form, permissions: { ...perms, allowNetwork: e.target.checked } })} />
            Permitir acesso à rede (quando a CLI suportar o controle)
          </label>
          <label className="check">
            <input
              type="checkbox"
              checked={perms.requireApprovalForSensitive}
              onChange={(e) => setForm({ ...form, permissions: { ...perms, requireApprovalForSensitive: e.target.checked } })}
            />
            Exigir aprovação para comandos sensíveis
          </label>
        </div>
      </div>
      {exceedsGlobal ? (
        <InfoBanner tone="warn">A política global limita agentes a “{PERMISSION_LABEL[maxPermission!]}”. Na execução, a permissão será reduzida automaticamente.</InfoBanner>
      ) : null}
      {perms.mode === 'full_access' ? <InfoBanner tone="warn">Acesso total desativa a sandbox da CLI. O agente pode alterar qualquer arquivo acessível ao seu usuário.</InfoBanner> : null}

      <h3>Limites</h3>
      <div className="grid cols-3">
        <Field label="Timeout (minutos)">
          <input
            type="number"
            min={1}
            max={1440}
            value={Math.round(limits.timeoutMs / 60000)}
            onChange={(e) => setForm({ ...form, limits: { ...limits, timeoutMs: Math.max(1, Number(e.target.value) || 1) * 60000 } })}
          />
        </Field>
        <Field label="Tentativas extras (padrão)">
          <input type="number" min={0} max={5} value={limits.maxRetries} onChange={(e) => setForm({ ...form, limits: { ...limits, maxRetries: Number(e.target.value) || 0 } })} />
        </Field>
        <Field label="Saída máxima (MB)">
          <input
            type="number"
            min={1}
            max={200}
            value={Math.round(limits.maxOutputBytes / (1024 * 1024))}
            onChange={(e) => setForm({ ...form, limits: { ...limits, maxOutputBytes: Math.max(1, Number(e.target.value) || 1) * 1024 * 1024 } })}
          />
        </Field>
      </div>

      <h3>Skills</h3>
      {skills.data?.length === 0 ? <Empty title="Nenhuma skill cadastrada" /> : null}
      <div className="checks">
        {skills.data?.map((s) => (
          <label key={s.id} className="check">
            <input
              type="checkbox"
              checked={skillIds.includes(s.id)}
              onChange={(e) => setForm({ ...form, skillIds: e.target.checked ? [...skillIds, s.id] : skillIds.filter((x) => x !== s.id) })}
            />
            {s.name} <span className="muted small">v{s.version}</span>
          </label>
        ))}
      </div>

      <h3>Ferramentas</h3>
      <p className="muted small">A aplicação real das ferramentas depende do modo de permissão da CLI; a lista documenta a intenção e é usada nas verificações do runtime.</p>
      <div className="checks">
        {TOOL_CATALOG.map((t) => (
          <label key={t.id} className="check" title={t.description}>
            <input
              type="checkbox"
              checked={toolIds.includes(t.id)}
              onChange={(e) => setForm({ ...form, toolIds: e.target.checked ? [...toolIds, t.id] : toolIds.filter((x) => x !== t.id) })}
            />
            {t.name} <Badge tone={t.risk === 'high' ? 'danger' : t.risk === 'medium' ? 'warn' : 'neutral'}>{t.risk}</Badge>
          </label>
        ))}
      </div>
    </div>
  );
}
