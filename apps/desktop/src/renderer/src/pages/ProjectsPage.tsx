import { useState } from 'react';
import type { Project } from '@agent-studio/contracts';
import { call } from '../api';
import { useApp } from '../app-context';
import { useAction, useAsync } from '../hooks';
import { Badge, Button, Empty, EmptySelectOption, ErrorBanner, InfoBanner, Loading, PageHeader, confirmAction, formatDate } from '../ui';
import { DiffView } from '../components/DiffView';
import { AgentsPage } from './AgentsPage';
import { McpPage } from './McpPage';
import { RunsPage } from './RunsPage';
import { SkillsPage } from './SkillsPage';
import { WorkflowsPage } from './WorkflowsPage';
import { ProjectIntegrationsSection } from './IntegrationsPage';

type ProjectSettingsSection = 'agents' | 'runs' | 'general' | 'integrations' | 'mcp' | 'skills' | 'workflows';

function sectionOf(page: string): ProjectSettingsSection {
  if (page === 'agents' || page === 'skills' || page === 'mcp' || page === 'workflows' || page === 'runs' || page === 'integrations') return page;
  return 'general';
}

export function ProjectsPage() {
  const { projects, currentProject, target } = useApp();
  const selectedId = target.page === 'projects' ? (target.id ?? currentProject?.id ?? null) : (currentProject?.id ?? null);
  const selected = projects.find((p) => p.id === selectedId) ?? null;
  const section = sectionOf(target.page);

  return (
    <div className="settings-page project-page">
      {section === 'general' ? (
        <div className={`settings-main${selected ? ' settings-centered' : ''}`} data-testid="project-settings-panel" data-section="general">
          <PageHeader title="Configurações" subtitle={selected ? <span data-testid="project-settings">{selected.name}</span> : 'Abra pelo menu do projeto na árvore.'} />
          {selected ? (
            <div className="settings-sections">
              <ProjectDetail key={selected.id} project={selected} />
            </div>
          ) : (
            <Empty title="Nenhum projeto selecionado">Use Configurações no menu do projeto na árvore.</Empty>
          )}
        </div>
      ) : (
        <div className="settings-main" data-testid="project-settings-panel" data-section={section}>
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
      )}
    </div>
  );
}

function ProjectDetail({ project }: { project: Project }) {
  const { reloadProjects, groups } = useApp();
  const [name, setName] = useState(project.name);
  const [description, setDescription] = useState(project.description);
  const [groupId, setGroupId] = useState(project.groupId ?? '');
  const action = useAction();

  const save = (next: { name?: string; description?: string; groupId?: string | null }) => {
    const resolvedName = (next.name ?? name).trim();
    if (!resolvedName) {
      setName(project.name);
      return;
    }
    const resolvedDescription = next.description ?? description;
    const resolvedGroup = next.groupId === undefined ? groupId || null : next.groupId;
    if (resolvedName === project.name && resolvedDescription === project.description && resolvedGroup === project.groupId) return;
    void action.run(async () => {
      await call('projects.update', { id: project.id, name: resolvedName, description: resolvedDescription, groupId: resolvedGroup });
      await reloadProjects();
    });
  };

  return (
    <>
      <ErrorBanner message={action.error} onClose={action.clear} />
      <section className="settings-sheet">
        <div className="settings-row about-key-row">
          <span className="settings-row-label">Nome</span>
          <input value={name} maxLength={200} aria-label="Nome" onChange={(e) => setName(e.target.value)} onBlur={() => save({ name })} />
        </div>
        <div className="settings-row about-key-row">
          <span className="settings-row-label">Descrição</span>
          <textarea value={description} rows={3} maxLength={4000} aria-label="Descrição" onChange={(e) => setDescription(e.target.value)} onBlur={() => save({ description })} />
        </div>
        <div className="settings-row">
          <div>
            <span className="settings-row-label">Grupo</span>
            <p className="about-note">Define o grupo de projetos que este projeto pertence</p>
          </div>
          <select
            value={groupId}
            aria-label="Grupo"
            onChange={(e) => {
              const next = e.target.value;
              setGroupId(next);
              save({ groupId: next || null });
            }}>
            <EmptySelectOption empty={groups.length === 0} />
            {groups.length > 0 ? <option value="">— sem grupo —</option> : null}
            {groups.map((g) => (
              <option key={g.id} value={g.id}>
                {g.name}
              </option>
            ))}
          </select>
        </div>
      </section>
    </>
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
    const detail = untracked ? 'O arquivo é novo (não rastreado) e será APAGADO do disco.' : 'O conteúdo voltará à versão do último commit (HEAD); alterações não salvas em commit serão perdidas.';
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
