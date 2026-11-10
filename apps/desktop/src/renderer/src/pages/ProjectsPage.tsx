import { useEffect, useState, type ReactNode } from 'react';
import type { PermissionMode, Project, ProjectSettings } from '@agent-studio/contracts';
import { call } from '../api';
import { useApp } from '../app-context';
import { useAction, useAsync } from '../hooks';
import { Badge, Button, Empty, EmptySelectOption, ErrorBanner, Field, InfoBanner, Loading, PageHeader, Tabs, confirmAction, formatDate } from '../ui';
import { DiffView } from '../components/DiffView';
import { AgentsPage } from './AgentsPage';
import { McpPage } from './McpPage';
import { RunsPage } from './RunsPage';
import { SkillsPage } from './SkillsPage';
import { WorkflowsPage } from './WorkflowsPage';
import { ProjectIntegrationsSection } from './IntegrationsPage';

type ProjectSettingsSection = 'agents' | 'runs' | 'general' | 'integrations' | 'mcp' | 'skills' | 'workflows';

const PROJECT_SECTIONS: { id: ProjectSettingsSection; label: string; icon: ReactNode }[] = [
  { id: 'agents', label: 'Agentes', icon: <AgentsIcon /> },
  { id: 'runs', label: 'Execuções', icon: <RunsIcon /> },
  { id: 'general', label: 'Geral', icon: <GeneralIcon /> },
  { id: 'integrations', label: 'Integrações', icon: <IntegrationsIcon /> },
  { id: 'mcp', label: 'MCP', icon: <McpIcon /> },
  { id: 'skills', label: 'Skills', icon: <SkillsIcon /> },
  { id: 'workflows', label: 'Workflows', icon: <WorkflowsIcon /> },
].sort((a, b) => a.label.localeCompare(b.label, 'pt-BR'));

function sectionOf(page: string): ProjectSettingsSection {
  if (page === 'agents' || page === 'skills' || page === 'mcp' || page === 'workflows' || page === 'runs' || page === 'integrations') return page;
  return 'general';
}

export function ProjectsPage() {
  const { projects, currentProject, navigate, target, pendingApprovals } = useApp();
  const selectedId = target.page === 'projects' ? (target.id ?? currentProject?.id ?? null) : (currentProject?.id ?? null);
  const selected = projects.find((p) => p.id === selectedId) ?? null;
  const section = sectionOf(target.page);

  const openSection = (id: ProjectSettingsSection) => {
    const projectId = selected?.id;
    if (id === 'general') {
      navigate(projectId ? { page: 'projects', id: projectId } : { page: 'projects' });
      return;
    }
    navigate({ page: id });
  };

  return (
    <div className="settings-page">
      <aside className="settings-side">
        <div className="settings-group">
          <p className="settings-kicker" data-testid="project-settings-kicker">
            Projeto
          </p>
          <nav className="settings-nav" aria-label="Projeto">
            {PROJECT_SECTIONS.map((item) => (
              <button
                key={item.id}
                type="button"
                className={`settings-nav-item ${section === item.id ? 'active' : ''}`}
                data-testid="project-settings-nav"
                data-section={item.id}
                aria-current={section === item.id ? 'page' : undefined}
                onClick={() => openSection(item.id)}
              >
                <span className="settings-nav-icon">{item.icon}</span>
                <span className="ellipsis">{item.label}</span>
                {item.id === 'runs' && pendingApprovals > 0 ? (
                  <span className="nav-count" title="Aprovações pendentes">
                    {pendingApprovals}
                  </span>
                ) : null}
              </button>
            ))}
          </nav>
        </div>
      </aside>
      <div className="settings-main" data-testid="project-settings-panel" data-section={section}>
        {section === 'general' ? (
          <>
            <PageHeader
              title="Configurações"
              subtitle={selected ? <span data-testid="project-settings">{selected.name}</span> : 'Abra pelo menu do projeto na árvore.'}
            />
            {selected ? (
              <ProjectDetail key={selected.id} project={selected} onDeleted={() => navigate({ page: 'dashboard' })} />
            ) : (
              <Empty title="Nenhum projeto selecionado">Use Configurações no menu do projeto na árvore.</Empty>
            )}
          </>
        ) : null}
        {section === 'agents' ? <AgentsPage embedded /> : null}
        {section === 'skills' ? <SkillsPage embedded /> : null}
        {section === 'mcp' ? <McpPage embedded /> : null}
        {section === 'workflows' ? <WorkflowsPage embedded /> : null}
        {section === 'runs' ? <RunsPage embedded /> : null}
        {section === 'integrations' ? (
          selected ? (
            <ProjectIntegrationsSection projectId={selected.id} />
          ) : (
            <Empty title="Nenhum projeto selecionado">Use Configurações no menu do projeto na árvore.</Empty>
          )
        ) : null}
      </div>
    </div>
  );
}

function IntegrationsIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path d="M5.2 3.2h5.6v3.1H5.2zM3 9.7h4.2v3.1H3zM8.8 9.7H13v3.1H8.8z" fill="none" stroke="currentColor" strokeWidth="1.3" />
      <path d="M8 6.3v3.4M5.1 9.7V8h5.8" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
    </svg>
  );
}

function GeneralIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <rect x="2.4" y="2.4" width="11.2" height="11.2" rx="1.6" fill="none" stroke="currentColor" strokeWidth="1.3" />
      <path d="M5 5.6h6M5 8h6M5 10.4h3.6" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
    </svg>
  );
}

function AgentsIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="8" cy="5.2" r="2.2" fill="none" stroke="currentColor" strokeWidth="1.3" />
      <path d="M3.4 12.6c.8-2.1 2.4-3.1 4.6-3.1s3.8 1 4.6 3.1" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
    </svg>
  );
}

function RunsIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="8" cy="8" r="5.2" fill="none" stroke="currentColor" strokeWidth="1.3" />
      <path d="M6.8 5.6v4.8L11 8z" fill="currentColor" />
    </svg>
  );
}

function McpIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path d="M5.2 2.4v2.2M10.8 2.4v2.2" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
      <path d="M3.6 4.6h8.8v2.6a4.4 4.4 0 0 1-8.8 0V4.6z" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
      <path d="M8 11.6v2" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
    </svg>
  );
}

function SkillsIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path d="M4.2 2.4h5.2L12.6 5.6v8H4.2z" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
      <path d="M9.2 2.6v3.1h3.2M6 8.2h4.2M6 10.6h4.2" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function WorkflowsIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="4" cy="4" r="1.6" fill="none" stroke="currentColor" strokeWidth="1.3" />
      <circle cx="12" cy="8" r="1.6" fill="none" stroke="currentColor" strokeWidth="1.3" />
      <circle cx="4" cy="12" r="1.6" fill="none" stroke="currentColor" strokeWidth="1.3" />
      <path d="M5.5 4.6 10.4 7.4M5.5 11.4 10.4 8.6" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
    </svg>
  );
}

function ProjectDetail({ project, onDeleted }: { project: Project; onDeleted(): void }) {
  const { currentProject, selectProject, reloadProjects, groups } = useApp();
  const [tab, setTab] = useState<'overview' | 'review' | 'security'>('overview');
  const [name, setName] = useState(project.name);
  const [description, setDescription] = useState(project.description);
  const [groupId, setGroupId] = useState(project.groupId ?? '');
  const action = useAction();

  const save = () =>
    action.run(async () => {
      await call('projects.update', { id: project.id, name, description, groupId: groupId || null });
      await reloadProjects();
    });

  const remove = () => {
    void (async () => {
      const ok = await confirmAction(`O projeto “${project.name}” será removido do Agent Studio. A pasta no disco não será apagada.`, {
        title: 'Excluir projeto',
      });
      if (!ok) return;
      await action.run(async () => {
        await call('projects.delete', { id: project.id });
        if (currentProject?.id === project.id) await selectProject(null);
        await reloadProjects();
        onDeleted();
      });
    })();
  };

  return (
    <div className="card">
      <div className="row between">
        <div>
          <h2>{project.name}</h2>
          <div className="muted small mono">{project.path}</div>
          <div className="muted small">Criado em {formatDate(project.createdAt)} · último acesso {formatDate(project.lastOpenedAt)}</div>
        </div>
        <div className="row gap">
          {currentProject?.id !== project.id ? (
            <Button variant="primary" onClick={() => void selectProject(project.id)}>
              Selecionar como atual
            </Button>
          ) : null}
          <Button variant="danger" onClick={remove} disabled={action.busy}>
            Remover
          </Button>
        </div>
      </div>
      <ErrorBanner message={action.error} onClose={action.clear} />
      <Tabs
        value={tab}
        onChange={setTab}
        options={[
          { id: 'overview', label: 'Visão geral' },
          { id: 'review', label: 'Revisão de alterações' },
          { id: 'security', label: 'Segurança do projeto' },
        ]}
      />
      {tab === 'overview' ? (
        <form
          className="stack"
          onSubmit={(event) => {
            event.preventDefault();
            if (action.busy || !name.trim()) return;
            void save();
          }}
        >
          <Field label="Nome" required>
            <input value={name} onChange={(e) => setName(e.target.value)} maxLength={200} />
          </Field>
          <Field label="Descrição">
            <textarea value={description} onChange={(e) => setDescription(e.target.value)} rows={3} maxLength={4000} />
          </Field>
          <Field label="Grupo" hint="Reúne este projeto com os outros do mesmo produto na árvore.">
            <select value={groupId} onChange={(e) => setGroupId(e.target.value)} aria-label="Grupo">
              <EmptySelectOption empty={groups.length === 0} />
              {groups.length > 0 ? <option value="">— sem grupo —</option> : null}
              {groups.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.name}
                </option>
              ))}
            </select>
          </Field>
          <div className="row gap">
            <Button
              type="button"
              disabled={action.busy}
              onClick={() => {
                setName(project.name);
                setDescription(project.description);
                setGroupId(project.groupId ?? '');
              }}
            >
              Cancelar
            </Button>
            <Button variant="primary" type="submit" disabled={action.busy || !name.trim()}>
              Salvar
            </Button>
          </div>
          <Repositories projectId={project.id} />
        </form>
      ) : null}
      {tab === 'review' ? <ChangesReview projectId={project.id} /> : null}
      {tab === 'security' ? <ProjectSecurity projectId={project.id} /> : null}
    </div>
  );
}

function Repositories({ projectId }: { projectId: string }) {
  const repos = useAsync(() => call('projects.repositories', { id: projectId }), [projectId]);
  return (
    <div>
      <div className="row between">
        <h3>Repositórios Git</h3>
        <Button variant="ghost" onClick={repos.reload}>
          Atualizar
        </Button>
      </div>
      <ErrorBanner message={repos.error} />
      {repos.loading ? <Loading /> : null}
      {repos.data && repos.data.length === 0 ? <Empty title="Nenhum repositório Git encontrado">Procurado na raiz e até 2 níveis de subpastas.</Empty> : null}
      {repos.data && repos.data.length > 0 ? (
        <table className="table">
          <thead>
            <tr>
              <th>Repositório</th>
              <th>Caminho</th>
              <th>Branch</th>
            </tr>
          </thead>
          <tbody>
            {repos.data.map((r) => (
              <tr key={r.path}>
                <td>
                  {r.name} {r.isRoot ? <Badge>Raiz</Badge> : null}
                </td>
                <td className="mono small">{r.relativePath || '.'}</td>
                <td className="mono small">{r.branch ?? '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
    </div>
  );
}

export function ChangesReview({ projectId }: { projectId: string }) {
  const changes = useAsync(() => call('projects.changedFiles', { id: projectId }), [projectId]);
  const audit = useAsync(() => call('projects.audit', { id: projectId, limit: 20 }), [projectId]);
  const [file, setFile] = useState<string | null>(null);
  const diff = useAsync(async () => (file ? call('projects.fileDiff', { id: projectId, path: file }) : null), [projectId, file]);
  const action = useAction();
  const selected = changes.data?.files.find((f) => f.path === file) ?? null;

  const afterChange = () => {
    changes.reload();
    audit.reload();
    diff.reload();
  };
  const accept = (path: string) =>
    void action.run(async () => {
      await call('projects.acceptFile', { id: projectId, path });
      afterChange();
    });
  const reject = (path: string, untracked: boolean) => {
    const detail = untracked
      ? 'O arquivo é novo (não rastreado) e será APAGADO do disco.'
      : 'O conteúdo voltará à versão do último commit (HEAD); alterações não salvas em commit serão perdidas.';
    void (async () => {
      const ok = await confirmAction(`As alterações em “${path}” serão rejeitadas. ${detail}`, { title: 'Rejeitar alterações', confirmLabel: 'Rejeitar' });
      if (!ok) return;
      await action.run(async () => {
        await call('projects.rejectFile', { id: projectId, path });
        setFile(null);
        afterChange();
      });
    })();
  };

  return (
    <div className="stack">
      <div className="row between">
        <span className="muted small">
          Arquivos alterados segundo <code>git status</code>. Aceitar adiciona ao índice do Git (<code>git add</code>); rejeitar descarta a alteração.
        </span>
        <Button variant="ghost" onClick={afterChange}>
          Atualizar
        </Button>
      </div>
      <ErrorBanner message={action.error ?? changes.error ?? diff.error} onClose={action.clear} />
      {changes.data && !changes.data.isGitRepo ? <InfoBanner tone="warn">Esta pasta não é um repositório Git; não há diff disponível.</InfoBanner> : null}
      {changes.data?.isGitRepo && changes.data.files.length === 0 ? <Empty title="Nenhuma alteração pendente" /> : null}
      {changes.data && changes.data.files.length > 0 ? (
        <div className="review">
          <ul className="select-list review-files">
            {changes.data.files.map((f) => (
              <li key={f.path}>
                <button type="button" className={`select-item ${f.path === file ? 'active' : ''}`} onClick={() => setFile(f.path)}>
                  <span className="mono small">
                    <Badge>{f.status}</Badge> {f.fromPath ? `${f.fromPath} → ` : ''}
                    {f.path} {f.staged ? <Badge tone="success">Aceito</Badge> : null}
                  </span>
                </button>
              </li>
            ))}
          </ul>
          <div className="review-diff stack">
            {selected ? (
              <div className="row gap" data-testid="review-actions">
                <Button variant="primary" onClick={() => accept(selected.path)} disabled={action.busy || selected.staged}>
                  {selected.staged ? 'Aceito' : 'Aceitar'}
                </Button>
                <Button variant="danger" onClick={() => reject(selected.path, selected.status === '??')} disabled={action.busy}>
                  Rejeitar…
                </Button>
              </div>
            ) : null}
            {file ? diff.data ? <DiffView diff={diff.data.diff} truncated={diff.data.truncated} /> : <Loading /> : <Empty title="Selecione um arquivo" />}
          </div>
        </div>
      ) : null}
      {audit.data && audit.data.length > 0 ? (
        <details>
          <summary className="muted small">Histórico de revisão ({audit.data.length})</summary>
          <table className="table small">
            <tbody>
              {audit.data.map((e) => (
                <tr key={e.id}>
                  <td>{formatDate(e.createdAt)}</td>
                  <td>{e.action === 'review.accept' ? 'Aceito' : e.action === 'review.reject' ? 'Rejeitado' : e.action}</td>
                  <td className="mono">{e.target}</td>
                  <td>
                    <Badge tone={e.outcome === 'ok' ? 'success' : 'danger'}>{e.outcome === 'ok' ? 'Ok' : 'Erro'}</Badge>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      ) : null}
    </div>
  );
}

const PERMISSIONS: { id: PermissionMode; label: string }[] = [
  { id: 'read_only', label: 'Somente leitura' },
  { id: 'workspace_write', label: 'Escrita no workspace' },
  { id: 'full_access', label: 'Acesso total' },
];

function ProjectSecurity({ projectId }: { projectId: string }) {
  const settings = useAsync(() => call('projects.getSettings', { id: projectId }), [projectId]);
  const action = useAction();
  const [draft, setDraft] = useState<ProjectSettings | null>(null);
  const [baseline, setBaseline] = useState<ProjectSettings | null>(null);
  const [execs, setExecs] = useState('');
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    if (settings.data) {
      setDraft(settings.data);
      setBaseline(settings.data);
      setExecs(settings.data.security.allowedExecutables?.join(', ') ?? '');
    }
  }, [settings.data]);

  if (!draft) return settings.error ? <ErrorBanner message={settings.error} /> : <Loading />;
  const sec = draft.security;
  const setSec = (patch: Partial<ProjectSettings['security']>) => {
    setSaved(false);
    setDraft({ ...draft, security: { ...sec, ...patch } });
  };

  const save = () =>
    action.run(async () => {
      const list = execs
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const next: ProjectSettings = { ...draft, security: { ...sec, allowedExecutables: list.length ? list : undefined } };
      const result = await call('projects.saveSettings', { id: projectId, settings: next });
      setDraft(result);
      setBaseline(result);
      setSaved(true);
    });

  const cancel = () => {
    if (!baseline) return;
    setDraft(baseline);
    setExecs(baseline.security.allowedExecutables?.join(', ') ?? '');
    setSaved(false);
    action.clear();
  };

  return (
    <form
      className="stack"
      onSubmit={(event) => {
        event.preventDefault();
        if (action.busy) return;
        void save();
      }}
    >
      <InfoBanner>
        Estas opções só podem <strong>restringir</strong> a política global (Configurações). Executáveis são intersectados; o modo de permissão e a concorrência usam o
        menor valor. O arquivo <span className="mono">.agent-studio/config.json</span> no repositório também é aplicado com a mesma regra.
      </InfoBanner>
      <Field label="Executáveis permitidos (restringe a lista global)" hint="Separados por vírgula. Vazio = usar a lista global.">
        <input value={execs} onChange={(e) => (setSaved(false), setExecs(e.target.value))} placeholder="ex.: git, pnpm" />
      </Field>
      <Field label="Permissão máxima de agentes neste projeto">
        <select value={sec.maxAgentPermission ?? ''} onChange={(e) => setSec({ maxAgentPermission: (e.target.value || undefined) as PermissionMode | undefined })}>
          <option value="">Herdar da configuração global</option>
          {PERMISSIONS.map((p) => (
            <option key={p.id} value={p.id}>
              {p.label}
            </option>
          ))}
        </select>
      </Field>
      <label className="check">
        <input type="checkbox" checked={sec.allowCommandNodes === false} onChange={(e) => setSec({ allowCommandNodes: e.target.checked ? false : undefined })} />
        Desabilitar nós de comando neste projeto
      </label>
      <div className="row gap">
        <Button type="button" onClick={cancel} disabled={action.busy || !baseline}>
          Cancelar
        </Button>
        <Button variant="primary" type="submit" disabled={action.busy}>
          Salvar
        </Button>
        {saved ? <Badge tone="success">Salvo</Badge> : null}
      </div>
      <ErrorBanner message={action.error} onClose={action.clear} />
    </form>
  );
}
