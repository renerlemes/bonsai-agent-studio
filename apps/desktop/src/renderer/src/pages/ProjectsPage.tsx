import { useEffect, useState } from 'react';
import type { PermissionMode, Project, ProjectSettings } from '@agent-studio/contracts';
import { call } from '../api';
import { useApp } from '../app-context';
import { useAction, useAsync } from '../hooks';
import { Badge, Button, Empty, ErrorBanner, Field, InfoBanner, Loading, PageHeader, Tabs, confirmAction, formatDate } from '../ui';
import { DiffView } from '../components/DiffView';

const baseName = (p: string): string => p.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? p;

export function ProjectsPage() {
  const { projects, currentProject, selectProject, reloadProjects, target } = useApp();
  const action = useAction();
  const [selectedId, setSelectedId] = useState<string | null>(target.id ?? currentProject?.id ?? null);
  const selected = projects.find((p) => p.id === selectedId) ?? null;

  const addProject = () =>
    action.run(async () => {
      const folder = await call('dialog.pickFolder', {});
      if (!folder) return;
      const project = await call('projects.create', { name: baseName(folder), path: folder });
      await reloadProjects();
      await selectProject(project.id);
      setSelectedId(project.id);
    });

  return (
    <div className="page">
      <PageHeader
        title="Projetos"
        subtitle="Pastas locais onde os agentes trabalham. O projeto selecionado vira o contexto padrão."
        actions={
          <Button variant="primary" onClick={() => void addProject()} disabled={action.busy}>
            Adicionar pasta…
          </Button>
        }
      />
      <ErrorBanner message={action.error} onClose={action.clear} />
      <div className="split">
        <section className="card list-pane">
          {projects.length === 0 ? (
            <Empty title="Nenhum projeto cadastrado">Clique em “Adicionar pasta…” para registrar um diretório local.</Empty>
          ) : (
            <ul className="select-list">
              {projects.map((p) => (
                <li key={p.id}>
                  <button type="button" data-testid="project-row" className={`select-item ${p.id === selectedId ? 'active' : ''}`} onClick={() => setSelectedId(p.id)}>
                    <span className="row between">
                      <strong>{p.name}</strong>
                      {p.id === currentProject?.id ? <Badge tone="info">atual</Badge> : null}
                    </span>
                    <span className="muted small mono ellipsis">{p.path}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
        <section className="detail-pane">{selected ? <ProjectDetail key={selected.id} project={selected} onDeleted={() => setSelectedId(null)} /> : <Empty title="Selecione um projeto" />}</section>
      </div>
    </div>
  );
}

function ProjectDetail({ project, onDeleted }: { project: Project; onDeleted(): void }) {
  const { currentProject, selectProject, reloadProjects } = useApp();
  const [tab, setTab] = useState<'overview' | 'review' | 'security'>('overview');
  const [name, setName] = useState(project.name);
  const [description, setDescription] = useState(project.description);
  const action = useAction();

  const save = () =>
    action.run(async () => {
      await call('projects.update', { id: project.id, name, description });
      await reloadProjects();
    });

  const remove = () => {
    if (!confirmAction(`Remover o projeto “${project.name}” do Agent Studio?\n\nA pasta e os arquivos NÃO serão apagados, mas o histórico de execuções deste projeto será removido do banco local.`)) return;
    void action.run(async () => {
      await call('projects.delete', { id: project.id });
      if (currentProject?.id === project.id) await selectProject(null);
      await reloadProjects();
      onDeleted();
    });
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
        <div className="stack">
          <Field label="Nome">
            <input value={name} onChange={(e) => setName(e.target.value)} maxLength={200} />
          </Field>
          <Field label="Descrição">
            <textarea value={description} onChange={(e) => setDescription(e.target.value)} rows={3} maxLength={4000} />
          </Field>
          <div>
            <Button variant="primary" onClick={() => void save()} disabled={action.busy || !name.trim()}>
              Salvar
            </Button>
          </div>
          <Repositories projectId={project.id} />
        </div>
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
                  {r.name} {r.isRoot ? <Badge>raiz</Badge> : null}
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
    if (!confirmAction(`Rejeitar as alterações em “${path}”?\n\n${detail}\n\nEsta ação não pode ser desfeita pelo Agent Studio.`)) return;
    void action.run(async () => {
      await call('projects.rejectFile', { id: projectId, path });
      setFile(null);
      afterChange();
    });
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
                    {f.path} {f.staged ? <Badge tone="success">aceito</Badge> : null}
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
                    <Badge tone={e.outcome === 'ok' ? 'success' : 'danger'}>{e.outcome === 'ok' ? 'ok' : 'erro'}</Badge>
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
  const [execs, setExecs] = useState('');
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    if (settings.data) {
      setDraft(settings.data);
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
      setSaved(true);
    });

  return (
    <div className="stack">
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
        <Button variant="primary" onClick={() => void save()} disabled={action.busy}>
          Salvar política do projeto
        </Button>
        {saved ? <Badge tone="success">salvo</Badge> : null}
      </div>
      <ErrorBanner message={action.error} onClose={action.clear} />
    </div>
  );
}
