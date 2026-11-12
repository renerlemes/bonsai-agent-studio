import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { SaveAgentInputSchema, type AdapterStatus, type AgentDefinition, type PermissionMode, type SaveAgentInput, type SkillDefinition } from '@agent-studio/contracts';
import { call } from '../api';
import { listedAssistants } from '../listed-assistants';
import { useApp } from '../app-context';
import { useAction, useAsync } from '../hooks';
import { Badge, Button, ErrorBanner, Field, InfoBanner, Loading, PageHeader, TableEmpty, AddCapsule, confirmAction, downloadJson, exportFileName, pickTextFile } from '../ui';

const PERMISSION_LABEL: Record<PermissionMode, string> = {
  read_only: 'Somente leitura',
  workspace_write: 'Escrita no workspace',
  full_access: 'Acesso total (sem sandbox)',
};

const newAgent = (adapterId: string, projectId: string | null): SaveAgentInput => ({
  name: '',
  role: '',
  instructions: '',
  provider: '',
  model: '',
  adapterId,
  skillIds: [],
  mcpIds: [],
  toolIds: ['fs.read'],
  limits: { timeoutMs: 15 * 60 * 1000, maxRetries: 0, maxOutputBytes: 20 * 1024 * 1024 },
  permissions: { mode: 'read_only', requireApprovalForSensitive: true, allowNetwork: false },
  projectId,
});

const assistantConfigured = (status: AdapterStatus): boolean => status.installed && (!status.canLogin || status.auth === 'authenticated');

function AssistantSelect({
  value,
  options,
  onChange,
}: {
  value: string;
  options: { id: string; label: string; disabled: boolean }[];
  onChange(id: string): void;
}) {
  const [open, setOpen] = useState(false);
  const [box, setBox] = useState<{ top: number; left: number; width: number } | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLUListElement>(null);
  const current = options.find((option) => option.id === value);

  const openMenu = () => {
    const rect = rootRef.current?.getBoundingClientRect();
    if (!rect) return;
    setBox({ top: rect.bottom + 4, left: rect.left, width: rect.width });
    setOpen(true);
  };

  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent) => {
      const target = event.target as Node;
      if (rootRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', close, true);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', close, true);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <div className="menu-select" ref={rootRef}>
      <button type="button" className="menu-select-button" aria-haspopup="listbox" aria-expanded={open} onClick={() => (open ? setOpen(false) : openMenu())}>
        <span>{current?.label || (options.length === 0 ? 'Nenhum registro...' : '')}</span>
        <svg viewBox="0 0 16 16" aria-hidden="true">
          <path d="M4.2 6.2 8 10l3.8-3.8" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      {open && box
        ? createPortal(
            <ul ref={menuRef} className="workspace-corner-menu menu-select-menu" role="listbox" style={{ top: box.top, left: box.left, width: box.width }}>
              {options.length === 0 ? (
                <li>
                  <button type="button" disabled>
                    <span>Nenhum registro...</span>
                  </button>
                </li>
              ) : (
                options.map((option) => (
                  <li key={option.id}>
                    <button
                      type="button"
                      role="option"
                      aria-selected={option.id === value}
                      disabled={option.disabled}
                      onClick={() => {
                        if (option.disabled) return;
                        onChange(option.id);
                        setOpen(false);
                      }}
                    >
                      <span>{option.label}</span>
                    </button>
                  </li>
                ))
              )}
            </ul>,
            document.body,
          )
        : null}
    </div>
  );
}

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
  const { id: _id, skillIds: _skills, mcpIds: _mcps, createdAt: _c, updatedAt: _u, projectId: _project, ...rest } = agent;
  downloadJson(exportFileName('Agente', agent.name), {
    kind: 'agent-studio/agent',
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
          input: SaveAgentInputSchema.parse({ ...raw, id: undefined, skillIds: [], mcpIds: [], projectId }),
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
  const { currentProject } = useApp();
  const agents = useAsync(() => call('agents.list', {}), []);
  const assistants = useAsync(() => call('adapters.status', {}), []);
  const settings = useAsync(() => call('settings.get', {}), []);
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

  const importFile = () =>
    action.run(async () => {
      if (!globalOnly && !projectId) return;
      const text = await pickTextFile();
      if (!text) return;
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

  const removeAgent = (agent: AgentDefinition) => {
    void (async () => {
      const ok = await confirmAction(`O agente “${agent.name}” será excluído. Workflows que o usam ficarão inválidos.`, { title: 'Excluir agente' });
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
      const existing = (agents.data ?? []).find((agent) => agent.projectId === projectId && agent.name === source.name);
      if (existing) {
        const reboundSkills = existing.skillIds.map((id) => {
          const skill = catalog.find((item) => item.id === id);
          if (!skill || skill.projectId === projectId) return id;
          return catalog.find((item) => item.projectId === projectId && item.name === skill.name)?.id ?? id;
        });
        const nextSkills = [...new Set([...reboundSkills, ...skillIds])];
        const sameSkills = nextSkills.length === existing.skillIds.length && nextSkills.every((id, index) => id === existing.skillIds[index]);
        if (!sameSkills || (existing.mcpIds ?? []).length > 0) await call('agents.save', { ...toInput(existing), skillIds: nextSkills, mcpIds: [], projectId });
      } else {
        const { id: _id, ...rest } = toInput(source);
        await call('agents.save', { ...rest, skillIds, mcpIds: [], projectId });
      }
      agents.reload();
    });

  const startNew = () => {
    if (!globalOnly && !projectId) return;
    setDraft(newAgent(settings.data?.defaultAdapterId ?? 'codex-cli', projectId));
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
                <UploadIcon />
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
                    <DownloadIcon />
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
  const skills = useAsync(() => call('skills.list', {}), []);
  const settings = useAsync(() => call('settings.get', {}), []);
  const action = useAction();
  const limits = { timeoutMs: 15 * 60 * 1000, maxRetries: 0, maxOutputBytes: 20 * 1024 * 1024, ...form.limits };
  const perms = { mode: 'read_only' as PermissionMode, requireApprovalForSensitive: true, allowNetwork: false, ...form.permissions };
  const skillIds = form.skillIds ?? [];
  const skillChoices = (skills.data ?? []).filter((skill) => (globalOnly ? skill.scope === 'global' : skill.scope === 'project' && skill.projectId === form.projectId));
  const visibleAssistants = listedAssistants(adapters.data);
  const assistantOptions = [
    ...visibleAssistants.map((item) => ({ id: item.adapterId, label: item.displayName, disabled: !assistantConfigured(item) })),
    ...(!visibleAssistants.some((item) => item.adapterId === form.adapterId) && form.adapterId
      ? [{ id: form.adapterId, label: adapters.data?.find((item) => item.adapterId === form.adapterId)?.displayName ?? form.adapterId, disabled: true }]
      : []),
  ];
  const maxPermission = settings.data?.security.maxAgentPermission;
  const order: PermissionMode[] = ['read_only', 'workspace_write', 'full_access'];
  const exceedsGlobal = maxPermission ? order.indexOf(perms.mode) > order.indexOf(maxPermission) : false;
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
      const saved = await call('agents.save', { ...form, limits, permissions: perms, mcpIds: [], projectId: globalOnly ? null : form.projectId });
      onSaved(saved);
    });

  const fields = (
    <>
      <ErrorBanner message={action.error} onClose={action.clear} />
      <div className="agent-form-columns">
      <div className="stack">
      <div className="grid cols-2">
        <Field label="Nome" required>
          <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} maxLength={120} />
        </Field>
        <Field label="Descrição">
          <input value={form.role ?? ''} onChange={(e) => setForm({ ...form, role: e.target.value })} maxLength={200} />
        </Field>
        <Field label="Assistente" required>
          <AssistantSelect
            value={form.adapterId}
            options={assistantOptions}
            onChange={(adapterId) => setForm({ ...form, adapterId })}
          />
        </Field>
        <Field label="Modelo" hint="Vazio = padrão do assistente. Passado com a opção de modelo dele.">
          <input value={form.model ?? ''} onChange={(e) => setForm({ ...form, model: e.target.value })} maxLength={120} />
        </Field>
      </div>
      <Field label="Instruções" hint="Somadas às skills e ao prompt do nó do workflow.">
        <textarea rows={8} value={form.instructions ?? ''} onChange={(e) => setForm({ ...form, instructions: e.target.value })} className="mono" />
      </Field>

      <h3>Permissões</h3>
      <Field label="Modo de permissão" hint="Mapeado para o modo de sandbox/aprovação do assistente.">
        <select value={perms.mode} onChange={(e) => setForm({ ...form, permissions: { ...perms, mode: e.target.value as PermissionMode } })}>
          {order.map((m) => (
            <option key={m} value={m}>
              {PERMISSION_LABEL[m]}
            </option>
          ))}
        </select>
      </Field>
      <div className="cm-toggle-row">
        <strong>Exigir aprovação para comandos sensíveis</strong>
        <button
          type="button"
          role="switch"
          className={perms.requireApprovalForSensitive ? 'switch on' : 'switch'}
          aria-checked={perms.requireApprovalForSensitive}
          aria-label="Exigir aprovação para comandos sensíveis"
          onClick={() => setForm({ ...form, permissions: { ...perms, requireApprovalForSensitive: !perms.requireApprovalForSensitive } })}
        >
          <span />
        </button>
      </div>
      {exceedsGlobal ? (
        <InfoBanner tone="warn">A política global limita agentes a “{PERMISSION_LABEL[maxPermission!]}”. Na execução, a permissão será reduzida automaticamente.</InfoBanner>
      ) : null}
      {perms.mode === 'full_access' ? <InfoBanner tone="warn">Acesso total desativa a sandbox do assistente. O agente pode alterar qualquer arquivo acessível ao seu usuário.</InfoBanner> : null}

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
          if (action.busy || !form.name.trim() || !form.adapterId.trim()) return;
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
          <Button onClick={close} disabled={action.busy}>
            Cancelar
          </Button>
          <Button variant="primary" type="submit" disabled={action.busy || !form.name.trim() || !form.adapterId.trim()}>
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
      <path d="M8 2.4v7.1M5.1 6.7 8 9.6l2.9-2.9" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M3.2 11.4v1.1a.9.9 0 0 0 .9.9h7.8a.9.9 0 0 0 .9-.9v-1.1" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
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
