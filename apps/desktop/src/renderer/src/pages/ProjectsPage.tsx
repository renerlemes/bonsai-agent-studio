import { useState } from 'react';
import type { Project } from '@bonsai-agent-studio/contracts';
import { call } from '../api';
import { useApp } from '../app-context';
import { useAction, useAsync } from '../hooks';
import { Badge, Button, Empty, ErrorBanner, InfoBanner, Loading, MenuSelect, PageHeader, confirmAction, formatDate } from '../ui';
import { DiffView } from '../components/DiffView';
import { RunsPage } from './RunsPage';

type ProjectSettingsSection = 'runs' | 'general';

function sectionOf(page: string): ProjectSettingsSection {
  if (page === 'runs') return page;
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
          <PageHeader title="Configurações" />
          {selected ? (
            <div className="settings-sections">
              <ProjectDetail key={selected.id} project={selected} />
            </div>
          ) : (
            <Empty title="Nenhum projeto selecionado">Clique em um projeto na árvore para ver as configurações dele.</Empty>
          )}
        </div>
      ) : (
        <div className={`settings-main${section === 'runs' ? ' settings-centered' : ''}`} data-testid="project-settings-panel" data-section={section}>
          {section === 'runs' ? <RunsPage embedded /> : null}
        </div>
      )}
    </div>
  );
}

function ProjectDetail({ project }: { project: Project }) {
  const { reloadProjects, groups, selectProject, navigate } = useApp();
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
    if (next.groupId !== undefined && !next.groupId) return;
    const resolvedGroup = next.groupId === undefined ? groupId || null : next.groupId;
    if (resolvedName === project.name && resolvedDescription === project.description && resolvedGroup === project.groupId) return;
    void action.run(async () => {
      await call('projects.update', {
        id: project.id,
        name: resolvedName,
        description: resolvedDescription,
        ...(resolvedGroup ? { groupId: resolvedGroup } : {}),
      });
      await reloadProjects();
    });
  };

  const deleteProject = () => {
    void (async () => {
      const ok = await confirmAction(`O projeto “${project.name}” será removido do grupo de projetos, mas permanecerá no disco e não será apagado.`, {
        title: 'Excluir projeto',
        confirmLabel: 'Excluir',
      });
      if (!ok) return;
      await action.run(async () => {
        await call('projects.delete', { id: project.id });
        await selectProject(null);
        await reloadProjects();
        navigate({ page: 'board' });
      });
    })();
  };

  return (
    <>
      <ErrorBanner message={action.error} onClose={action.clear} />
      <div className="about-groups">
        <section className="about-group">
          <h2>Informações</h2>
          <div className="settings-sheet">
            <div className="settings-row about-key-row">
              <span className="settings-row-label">
                Nome
                <span className="field-required" title="Obrigatório">
                  *<span className="field-required-text"> obrigatório</span>
                </span>
              </span>
              <input value={name} maxLength={200} aria-label="Nome" aria-required="true" data-testid="project-settings" onChange={(e) => setName(e.target.value)} onBlur={() => save({ name })} />
            </div>
            <div className="settings-row about-key-row">
              <span className="settings-row-label">Descrição</span>
              <textarea value={description} rows={3} maxLength={4000} aria-label="Descrição" onChange={(e) => setDescription(e.target.value)} onBlur={() => save({ description })} />
            </div>
            <div className="settings-row">
              <div>
                <span className="settings-row-label">
                  Grupo
                  <span className="field-required" title="Obrigatório">
                    *<span className="field-required-text"> obrigatório</span>
                  </span>
                </span>
                <p className="about-note">Define o grupo de projetos que este projeto pertence</p>
              </div>
              <MenuSelect
                label="Grupo"
                value={groupId}
                clearable={false}
                options={groups.map((group) => ({ id: group.id, label: group.name }))}
                onChange={(next) => {
                  if (!next) return;
                  setGroupId(next);
                  save({ groupId: next });
                }}
              />
            </div>
            <div className="settings-row">
              <div>
                <span className="settings-row-label">Excluir projeto</span>
                <p className="about-note">Remove o projeto, as tarefas e o histórico. A pasta no disco não é apagada</p>
              </div>
              <button type="button" className="about-action danger" disabled={action.busy} onClick={deleteProject}>
                Excluir
              </button>
            </div>
          </div>
        </section>
        <section className="about-group">
          <h2>Agentes</h2>
          <div className="settings-sheet">
            <WorkspaceLockSetting projectId={project.id} />
          </div>
        </section>
        <section className="about-group">
          <h2>Chat</h2>
          <div className="settings-sheet">
            <ChatColumnSetting projectId={project.id} />
          </div>
        </section>
      </div>
    </>
  );
}

function WorkspaceLockSetting({ projectId }: { projectId: string }) {
  const settings = useAsync(() => call('projects.getSettings', { id: projectId }), [projectId]);
  const action = useAction();
  const exclusive = settings.data?.exclusiveWorkspace === true;

  return (
    <>
      <ErrorBanner message={action.error ?? settings.error} onClose={action.clear} />
      <div className="settings-row">
        <div>
          <span className="settings-row-label">Aguardar outro agente</span>
          <p className="about-note">O chat e os workflows esperam a pasta ficar livre. Desligue para deixar vários agentes ao mesmo tempo</p>
        </div>
        <div className="theme-segment" role="radiogroup" aria-label="Aguardar outro agente">
          <button
            type="button"
            role="radio"
            aria-checked={exclusive}
            className={exclusive ? 'on' : ''}
            disabled={!settings.data || action.busy}
            onClick={() => {
              const current = settings.data;
              if (!current || current.exclusiveWorkspace) return;
              void action.run(async () => {
                await call('projects.saveSettings', { id: projectId, settings: { ...current, exclusiveWorkspace: true } });
                settings.reload();
              });
            }}>
            Aguardar
          </button>
          <button
            type="button"
            role="radio"
            aria-checked={!exclusive}
            className={exclusive ? '' : 'on'}
            disabled={!settings.data || action.busy}
            onClick={() => {
              const current = settings.data;
              if (!current || !current.exclusiveWorkspace) return;
              void action.run(async () => {
                await call('projects.saveSettings', { id: projectId, settings: { ...current, exclusiveWorkspace: false } });
                settings.reload();
              });
            }}>
            Não aguardar
          </button>
        </div>
      </div>
    </>
  );
}

function ChatColumnSetting({ projectId }: { projectId: string }) {
  const settings = useAsync(() => call('projects.getSettings', { id: projectId }), [projectId]);
  const columns = useAsync(() => call('columns.list', { projectId }), [projectId]);
  const action = useAction();
  const list = columns.data ?? [];
  const saved = settings.data?.chatColumnId ?? null;
  const value = list.some((column) => column.id === saved) ? (saved ?? '') : (list.find((column) => column.backlog)?.id ?? list[0]?.id ?? '');

  return (
    <>
      <ErrorBanner message={action.error ?? settings.error ?? columns.error} onClose={action.clear} />
      <div className="settings-row">
        <div>
          <span className="settings-row-label">Coluna dos novos chats</span>
          <p className="about-note">A tarefa criada a partir de um chat entra nesta coluna</p>
        </div>
        <MenuSelect
          label="Coluna"
          value={value}
          clearable={false}
          loading={columns.loading && !columns.data}
          options={list.map((column) => ({ id: column.id, label: column.name }))}
          onChange={(next) => {
            const current = settings.data;
            if (!next || !current || next === saved) return;
            void action.run(async () => {
              await call('projects.saveSettings', { id: projectId, settings: { ...current, chatColumnId: next } });
              settings.reload();
            });
          }}
        />
      </div>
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
