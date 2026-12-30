import { useEffect, useMemo, useState } from 'react';
import { SaveAgentInputSchema, type AgentDefinition, type PermissionMode, type SaveAgentInput, type SkillDefinition } from '@bonsai-agent-studio/contracts';
import { call } from '../api';
import { accountChoices, adapterModelChoices, AUTO_MODEL_ID } from '../model-options';
import { notifySkillsChanged } from './SkillsPage';
import { useApp } from '../app-context';
import { useAction, useAsync } from '../hooks';
import { Badge, Button, ErrorBanner, ExportIcon, Field, ImportIcon, InfoBanner, Loading, MenuSelect, PageHeader, PencilIcon, TableEmpty, TrashIcon, AddCapsule, confirmAction, downloadJson, exportFileName, pickTextFile, projectNames } from '../ui';

const PERMISSION_LABEL: Record<PermissionMode, string> = {
  read_only: 'Somente leitura',
  workspace_write: 'Leitura e escrita',
  full_access: 'Acesso total (sem sandbox)',
};

const newAgent = (adapterId: string, projectId: string | null): SaveAgentInput => ({
  name: '',
  role: '',
  instructions: '',
  model: '',
  adapterId,
  accountId: null,
  skillIds: [],
  limits: { timeoutMs: 15 * 60 * 1000, maxRetries: 0, maxOutputBytes: 20 * 1024 * 1024 },
  permissions: { mode: 'read_only', requireApprovalForSensitive: true },
  projectId,
});

const toInput = (a: AgentDefinition): SaveAgentInput => {
  const { createdAt: _c, updatedAt: _u, ...rest } = a;
  return rest;
};

async function ensureProjectSkill(skill: SkillDefinition, projectId: string, known: SkillDefinition[]): Promise<string> {
  if (skill.projectId === projectId) return skill.id;
  const found = known.find((item) => item.projectId === projectId && item.name === skill.name);
  if (found) return found.id;
  const saved = await call('skills.save', {
    name: skill.name,
    description: skill.description,
    contentMd: skill.contentMd,
    scope: 'project',
    projectId,
  });
  known.push(saved);
  return saved.id;
}

type AgentFileSkill = { name: string; description: string; contentMd: string };
type AgentFileAgent = { input: SaveAgentInput; skillNames: string[] };

function exportAgent(agent: AgentDefinition, catalog: readonly SkillDefinition[]) {
  const linked = agent.skillIds.flatMap((id) => {
    const skill = catalog.find((item) => item.id === id);
    return skill ? [skill] : [];
  });
  const { id: _id, skillIds: _skills, createdAt: _c, updatedAt: _u, projectId: _project, ...rest } = agent;
  downloadJson(exportFileName('Agente', agent.name), {
    kind: 'bonsai-agent-studio/agent',
    schemaVersion: 2,
    agents: [{ ...rest, skillNames: linked.map((skill) => skill.name) }],
    skills: linked.map(({ name, description, contentMd }) => ({ name, description, contentMd })),
  });
}

const INVALID_AGENT_JSON = 'O JSON não é válido.';

function skillNamesOf(value: object, fallback: string[]): string[] {
  if (!('skillNames' in value)) return fallback;
  const names = (value as { skillNames?: unknown }).skillNames;
  if (!Array.isArray(names)) return fallback;
  return names.filter((name): name is string => typeof name === 'string' && name.trim() !== '');
}

function parseSkill(value: unknown): AgentFileSkill {
  if (!value || typeof value !== 'object') throw new Error(INVALID_AGENT_JSON);
  const record = value as { name?: unknown; description?: unknown; contentMd?: unknown };
  const name = typeof record.name === 'string' ? record.name.trim() : '';
  if (!name) throw new Error(INVALID_AGENT_JSON);
  return {
    name,
    description: typeof record.description === 'string' ? record.description : '',
    contentMd: typeof record.contentMd === 'string' ? record.contentMd : '',
  };
}

function parseAgentFile(text: string, projectId: string | null): { agents: AgentFileAgent[]; skills: AgentFileSkill[] } {
  try {
    const parsed: unknown = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object') throw new Error(INVALID_AGENT_JSON);
    const record = parsed as { kind?: unknown; agent?: unknown; agents?: unknown; skills?: unknown };
    const skills = Array.isArray(record.skills) ? record.skills.map(parseSkill) : [];
    const fallbackNames = skills.map((skill) => skill.name);
    const rawAgents = Array.isArray(record.agents) ? record.agents : record.agent && typeof record.agent === 'object' ? [record.agent] : [parsed];
    if (rawAgents.length === 0) throw new Error(INVALID_AGENT_JSON);
    return {
      skills,
      agents: rawAgents.map((raw) => {
        if (!raw || typeof raw !== 'object') throw new Error(INVALID_AGENT_JSON);
        return {
          skillNames: skillNamesOf(raw, fallbackNames),
          input: SaveAgentInputSchema.parse({ ...raw, id: undefined, skillIds: [], projectId }),
        };
      }),
    };
  } catch (err) {
    if (err instanceof Error && err.message === INVALID_AGENT_JSON) throw err;
    throw new Error(INVALID_AGENT_JSON);
  }
}

async function ensureImportedSkill(skill: AgentFileSkill, projectId: string | null, known: SkillDefinition[]): Promise<string> {
  const found = known.find((item) => item.projectId === projectId && item.name === skill.name);
  if (found) return found.id;
  const saved = await call('skills.save', {
    name: skill.name,
    description: skill.description,
    contentMd: skill.contentMd,
    scope: projectId ? 'project' : 'global',
    projectId,
  });
  known.push(saved);
  return saved.id;
}

export function AgentsPage({ globalOnly = false, embedded = false }: { globalOnly?: boolean; embedded?: boolean }) {
  const { currentProject, projects } = useApp();
  const agents = useAsync(() => call('agents.list', {}), []);
  const assistants = useAsync(() => call('adapters.status', {}), []);
  const action = useAction();
  const [draft, setDraft] = useState<SaveAgentInput | null>(null);
  const projectId = globalOnly ? null : (currentProject?.id ?? null);
  const list = globalOnly
    ? agents.data?.filter((agent) => agent.projectId === null)
    : projectId
      ? agents.data?.filter((agent) => agent.projectId === projectId)
      : [];
  const ordered = [...(list ?? [])].sort((a, b) => a.name.localeCompare(b.name, 'pt-BR') || a.id.localeCompare(b.id));
  const globalAgents = [...(agents.data ?? []).filter((agent) => agent.projectId === null)].sort((a, b) => a.name.localeCompare(b.name, 'pt-BR') || a.id.localeCompare(b.id));

  useEffect(() => {
    if (!globalOnly) setDraft(null);
  }, [globalOnly, projectId]);

  const importFile = async () => {
    if (!globalOnly && !projectId) return;
    const text = await pickTextFile();
    if (!text) return;
    await action.run(async () => {
      const file = parseAgentFile(text, projectId);
      const catalog = await call('skills.list', {});
      const idsByName = new Map<string, string>();
      for (const skill of file.skills) idsByName.set(skill.name, await ensureImportedSkill(skill, projectId, catalog));
      for (const agent of file.agents) {
        const skillIds = agent.skillNames.flatMap((name) => {
          const id = idsByName.get(name);
          return id ? [id] : [];
        });
        await call('agents.save', { ...agent.input, skillIds, projectId });
      }
      agents.reload();
    });
  };

  const projectsUsing = async (agent: AgentDefinition): Promise<string[]> => {
    const ids = new Set<string>();
    for (const item of agents.data ?? []) {
      if (item.projectId && item.name === agent.name) ids.add(item.projectId);
    }
    const [workflows, tasks] = await Promise.all([call('workflows.list', {}), call('tasks.list', {})]);
    for (const workflow of workflows) {
      if (!workflow.projectId) continue;
      const used = workflow.graph.nodes.some((node) => node.type === 'agent' && node.config.agentId === agent.id);
      if (used) ids.add(workflow.projectId);
    }
    for (const task of tasks) {
      if (task.projectId && task.agentId === agent.id) ids.add(task.projectId);
    }
    return projects.filter((project) => ids.has(project.id)).map((project) => project.name);
  };

  const removeAgent = (agent: AgentDefinition) => {
    void (async () => {
      let used: string[] = [];
      if (agent.projectId === null) {
        try {
          used = projectNames(await projectsUsing(agent));
        } catch {
          used = [];
        }
      }
      const ok = await confirmAction(
        agent.projectId
          ? `O agente “${agent.name}” será excluído deste projeto.`
          : used.length > 0
            ? `O agente “${agent.name}” será excluído das configurações do aplicativo e também dos projetos onde ele é utilizado:`
            : `O agente “${agent.name}” será excluído das configurações do aplicativo.`,
        { title: 'Excluir agente', items: used },
      );
      if (!ok) return;
      await action.run(async () => {
        await call('agents.delete', { id: agent.id });
        if (draft?.id === agent.id) setDraft(null);
        agents.reload();
      });
    })();
  };

  const installGlobal = (sourceId: string) =>
    action.run(async () => {
      if (!projectId) return;
      const source = globalAgents.find((agent) => agent.id === sourceId);
      if (!source) return;
      const catalog = await call('skills.list', {});
      const skillIds: string[] = [];
      for (const skillId of source.skillIds) {
        const skill = catalog.find((item) => item.id === skillId);
        if (!skill) continue;
        skillIds.push(await ensureProjectSkill(skill, projectId, catalog));
      }
      if (skillIds.length > 0) notifySkillsChanged();
      const existing = (agents.data ?? []).find((agent) => agent.projectId === projectId && agent.name === source.name);
      if (existing) {
        const reboundSkills = existing.skillIds.map((id) => {
          const skill = catalog.find((item) => item.id === id);
          if (!skill || skill.projectId === projectId) return id;
          return catalog.find((item) => item.projectId === projectId && item.name === skill.name)?.id ?? id;
        });
        const nextSkills = [...new Set([...reboundSkills, ...skillIds])];
        const sameSkills = nextSkills.length === existing.skillIds.length && nextSkills.every((id, index) => id === existing.skillIds[index]);
        if (!sameSkills) await call('agents.save', { ...toInput(existing), skillIds: nextSkills, projectId });
      } else {
        const { id: _id, ...rest } = toInput(source);
        await call('agents.save', { ...rest, skillIds, projectId });
      }
      agents.reload();
    });

  const startNew = () => {
    if (!globalOnly && !projectId) return;
    setDraft(newAgent('', projectId));
  };
  const assistantName = (id: string) => assistants.data?.find((item) => item.adapterId === id)?.displayName ?? id;

  return (
    <div className={globalOnly || embedded ? 'settings-embed' : 'page'}>
      <PageHeader
        title="Agentes"
        count={embedded && list ? ordered.length : undefined}
        subtitle={embedded ? undefined : globalOnly ? 'Agentes globais, disponíveis em todos os projetos' : 'Agentes deste projeto'}
        actions={
          <>
            {globalOnly ? (
              <Button onClick={() => void importFile()}>
                <ImportIcon />
                Importar
              </Button>
            ) : null}
            <AddCapsule
              onClick={startNew}
              label="Adicionar Agente"
              disabled={action.busy || (!globalOnly && !projectId)}
              importItems={globalOnly ? undefined : globalAgents.map((agent) => ({ id: agent.id, label: agent.name }))}
              importLabel="Importar Agente global"
              onImport={(id) => void installGlobal(id)}
            />
          </>
        }
      />
      <ErrorBanner message={agents.error ?? action.error} onClose={action.clear} />
      {draft ? (
        <AgentEditor
          key={draft.id ?? 'new'}
          globalOnly={globalOnly}
          initial={draft}
          onCancel={() => setDraft(null)}
          onSaved={() => {
            agents.reload();
            setDraft(null);
          }}
        />
      ) : null}
      {agents.loading && !agents.data ? <Loading /> : null}
      {list?.length === 0 ? (
        globalOnly ? (
          <TableEmpty>Nenhum agente global. Crie um agente ou importe um JSON.</TableEmpty>
        ) : (
          <TableEmpty>Nenhum agente neste projeto</TableEmpty>
        )
      ) : null}
      {ordered.length > 0 ? (
        <div className="task-table agent-table">
          <div className="task-table-head">
            <span>Nome</span>
            <span>Descrição</span>
            <span>Assistente</span>
            <span>Permissão</span>
            <span />
          </div>
          {ordered.map((agent) => (
            <div key={agent.id} className="task-row">
              <span className="ellipsis">{agent.name}</span>
              <span className="ellipsis">{agent.role || <span className="muted">—</span>}</span>
              <span className="ellipsis">{assistantName(agent.adapterId)}</span>
              <span>
                <Badge tone={agent.permissions.mode === 'read_only' ? 'neutral' : agent.permissions.mode === 'full_access' ? 'danger' : 'warn'}>
                  {PERMISSION_LABEL[agent.permissions.mode]}
                </Badge>
              </span>
              <div className="task-actions">
                {globalOnly ? (
                  <button type="button" className="task-icon" aria-label={`Exportar ${agent.name}`} title="Exportar" onClick={() => void action.run(async () => exportAgent(agent, await call('skills.list', {})))}>
                    <ExportIcon />
                  </button>
                ) : null}
                <button type="button" className="task-icon" aria-label={`Editar ${agent.name}`} title="Editar" onClick={() => setDraft(toInput(agent))}>
                  <PencilIcon />
                </button>
                <button type="button" className="task-icon danger" aria-label={`Excluir ${agent.name}`} title="Excluir" onClick={() => removeAgent(agent)}>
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

function AgentEditor({
  initial,
  globalOnly = false,
  onCancel,
  onSaved,
}: {
  initial: SaveAgentInput;
  globalOnly?: boolean;
  onCancel?(): void;
  onSaved(a: AgentDefinition): void;
}) {
  const [form, setForm] = useState<SaveAgentInput>(initial);
  const adapters = useAsync(() => call('adapters.status', {}), []);
  const accounts = useAsync(() => call('accounts.list', {}), []);
  const skills = useAsync(() => call('skills.list', {}), []);
  const settings = useAsync(() => call('settings.get', {}), []);
  const action = useAction();
  const limits = { timeoutMs: 15 * 60 * 1000, maxRetries: 0, maxOutputBytes: 20 * 1024 * 1024, ...form.limits };
  const perms = { mode: 'read_only' as PermissionMode, requireApprovalForSensitive: true, ...form.permissions };
  const skillIds = form.skillIds ?? [];
  const skillChoices = (skills.data ?? []).filter((skill) => (globalOnly ? skill.scope === 'global' : skill.scope === 'project' && skill.projectId === form.projectId));
  const accountOptions = useMemo(() => accountChoices(adapters.data, accounts.data), [accounts.data, adapters.data]);
  const selectedAccount = accounts.data?.find((item) => item.id === form.accountId);
  const modelOptions = useMemo(() => {
    const options = adapterModelChoices(adapters.data, selectedAccount?.adapterId);
    if (!form.model || !selectedAccount || options.some((option) => option.id === form.model)) return options;
    return [...options, { id: form.model, label: form.model }];
  }, [adapters.data, form.model, selectedAccount]);
  const listsReady = Boolean(adapters.data && accounts.data);
  const assistantReady = accountOptions.some((option) => option.id === form.accountId && !option.disabled) && modelOptions.some((option) => option.id === form.model && !option.disabled);

  useEffect(() => {
    if (!accounts.data || !adapters.data || !form.accountId) return;
    if (accountOptions.some((option) => option.id === form.accountId)) return;
    setForm((current) => (current.accountId === form.accountId ? { ...current, accountId: null } : current));
  }, [accountOptions, accounts.data, adapters.data, form.accountId]);

  useEffect(() => {
    if (!accounts.data || !adapters.data || form.accountId || !form.adapterId) return;
    const match = accountOptions.find((option) => !option.disabled && accounts.data?.some((account) => account.id === option.id && account.adapterId === form.adapterId));
    if (!match) return;
    setForm((current) => (current.accountId || current.adapterId !== form.adapterId ? current : { ...current, accountId: match.id }));
  }, [accountOptions, accounts.data, adapters.data, form.accountId, form.adapterId]);
  const maxPermission = settings.data?.security.maxAgentPermission;
  const rank: PermissionMode[] = ['read_only', 'workspace_write', 'full_access'];
  const exceedsGlobal = maxPermission ? rank.indexOf(perms.mode) > rank.indexOf(maxPermission) : false;
  const close = () => {
    if (!action.busy) onCancel?.();
  };

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || document.querySelector('[data-testid="confirm-dialog"]') || document.querySelector('.menu-select-menu')) return;
      close();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  });

  const save = () =>
    action.run(async () => {
      if (!globalOnly && !form.projectId) return;
      const saved = await call('agents.save', { ...form, limits, permissions: perms, projectId: globalOnly ? null : form.projectId });
      onSaved(saved);
    });

  const fields = (
    <>
      <ErrorBanner message={action.error} onClose={action.clear} />
      <div className="agent-form-columns">
      <div className="stack">
      <div className="agent-form-line">
        <Field label="Nome" required>
          <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} maxLength={120} />
        </Field>
        <Field label="Descrição">
          <input value={form.role ?? ''} onChange={(e) => setForm({ ...form, role: e.target.value })} maxLength={200} />
        </Field>
      </div>
      <div className="agent-form-line">
        <Field label="Conta" required>
          <MenuSelect
            clearable={false}
            label="Conta"
            placeholder="Conta"
            loading={!listsReady && (adapters.loading || accounts.loading)}
            value={form.accountId ?? ''}
            options={accountOptions}
            onChange={(next) => {
              const previous = accounts.data?.find((item) => item.id === form.accountId);
              const account = accounts.data?.find((item) => item.id === next);
              if (!account) return;
              const adapterId = previous?.adapterId || form.adapterId;
              const sameAssistant = Boolean(adapterId && account.adapterId === adapterId);
              setForm({ ...form, accountId: account.id, adapterId: account.adapterId, model: sameAssistant && form.model ? form.model : AUTO_MODEL_ID });
            }}
          />
        </Field>
        <Field label="Modelo" required>
          <MenuSelect
            clearable={false}
            label="Modelo"
            placeholder="Modelo"
            disabled={!selectedAccount}
            loading={!listsReady && (adapters.loading || accounts.loading)}
            value={form.model}
            options={modelOptions}
            onChange={(model) => setForm({ ...form, model })}
          />
        </Field>
      </div>
      <Field label="Instruções">
        <textarea rows={8} value={form.instructions ?? ''} onChange={(e) => setForm({ ...form, instructions: e.target.value })} />
      </Field>

      <h3>Permissões</h3>
      <div className="agent-form-permissions">
        <Field label="Modo de permissão">
          <MenuSelect
            label="Modo de permissão"
            value={perms.mode}
            options={(['read_only', 'workspace_write'] as const).map((mode) => ({ id: mode, label: PERMISSION_LABEL[mode] }))}
            onChange={(mode) => setForm({ ...form, permissions: { ...perms, mode: mode as PermissionMode } })}
          />
        </Field>
        <div className="field">
          <span className="field-label">Exigir aprovação para comandos sensíveis</span>
          <div className="theme-segment" role="radiogroup" aria-label="Exigir aprovação para comandos sensíveis">
            <button type="button" role="radio" aria-checked={perms.requireApprovalForSensitive} className={perms.requireApprovalForSensitive ? 'on' : ''} onClick={() => setForm({ ...form, permissions: { ...perms, requireApprovalForSensitive: true } })}>
              Sim
            </button>
            <button type="button" role="radio" aria-checked={!perms.requireApprovalForSensitive} className={perms.requireApprovalForSensitive ? '' : 'on'} onClick={() => setForm({ ...form, permissions: { ...perms, requireApprovalForSensitive: false } })}>
              Não
            </button>
          </div>
        </div>
      </div>
      {exceedsGlobal ? (
        <InfoBanner tone="warn">A política global limita agentes a “{PERMISSION_LABEL[maxPermission!]}”. Na execução, a permissão será reduzida automaticamente.</InfoBanner>
      ) : null}
      {perms.mode === 'full_access' ? <InfoBanner tone="warn">Acesso total desativa a sandbox do assistente. O agente pode alterar qualquer arquivo acessível ao seu usuário.</InfoBanner> : null}

      <h3>Limites</h3>
      <div className="agent-form-limits">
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
      </div>
      <aside className="agent-form-skills">
        <div className="stack">
          <h3>Skills</h3>
          {skills.data && skillChoices.length === 0 ? (
            <div className="empty">
              <span>{globalOnly ? 'Nenhuma skill global' : 'Nenhuma skill neste projeto'}</span>
            </div>
          ) : null}
          <div className="agent-skill-list">
            {skillChoices.map((s) => {
              const on = skillIds.includes(s.id);
              return (
                <div key={s.id} className="agent-skill-row">
                  <span className="ellipsis" title={s.description || undefined}>
                    {s.name}
                  </span>
                  <button
                    type="button"
                    role="switch"
                    className={on ? 'switch on' : 'switch'}
                    aria-checked={on}
                    aria-label={s.name}
                    onClick={() => setForm({ ...form, skillIds: on ? skillIds.filter((id) => id !== s.id) : [...skillIds, s.id] })}
                  >
                    <span />
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      </aside>
      </div>
    </>
  );

  return (
    <div className="confirm-backdrop" onMouseDown={close}>
      <form
        className="form-dialog agent-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="agent-form-title"
        data-testid="agent-form"
        onMouseDown={(event) => event.stopPropagation()}
        onSubmit={(event) => {
          event.preventDefault();
          if (action.busy || !form.name.trim() || !assistantReady) return;
          void save();
        }}
      >
        <div className="form-dialog-head">
          <h2 id="agent-form-title">{form.id ? 'Editar agente' : 'Novo Agente'}</h2>
          <button type="button" className="confirm-close" aria-label="Fechar" onClick={close}>
            <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
              <path d="M4.5 4.5 11.5 11.5M11.5 4.5 4.5 11.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
            </svg>
          </button>
        </div>
        <div className="form-dialog-body stack">{fields}</div>
        <div className="form-dialog-actions">
          <Button variant="primary" type="submit" disabled={action.busy || !form.name.trim() || !assistantReady}>
            Salvar
          </Button>
        </div>
      </form>
    </div>
  );
}

