import { useState } from 'react';
import type { WorkflowDefinition } from '@bonsai-agent-studio/contracts';
import { call } from '../api';
import { useApp } from '../app-context';
import { useAction, useAsync } from '../hooks';
import { AddCapsule, ErrorBanner, ExportIcon, Loading, PageHeader, PencilIcon, TableEmpty, TrashIcon, confirmAction, downloadJson, exportFileName, formatDate, formatRelative } from '../ui';
import { starterGraph } from '../workflow/Graph';
import { WorkflowEditor } from '../workflow/WorkflowEditor';

const NEW_ID = '__new__';

export function WorkflowsPage({ embedded = false }: { embedded?: boolean } = {}) {
  const { target, currentProject } = useApp();
  const projectId = currentProject?.id ?? null;
  const workflows = useAsync(() => call('workflows.list', {}), []);
  const action = useAction();
  const initialId = target.page === 'workflows' ? (target.id ?? null) : null;
  const [openId, setOpenId] = useState<string | null>(initialId);
  const [session, setSession] = useState<string | null>(initialId);
  const [draft, setDraft] = useState<WorkflowDefinition | null>(null);
  const [trackedProject, setTrackedProject] = useState(projectId);
  if (trackedProject !== projectId) {
    setTrackedProject(projectId);
    setOpenId(null);
    setSession(null);
    setDraft(null);
  }
  const visible = projectId ? (workflows.data ?? []).filter((workflow) => workflow.projectId === projectId) : [];
  const listed = openId && openId !== NEW_ID ? (visible.find((w) => w.id === openId) ?? null) : null;
  const current = openId === NEW_ID ? draft : (listed ?? (draft?.id === openId ? draft : null));
  const ordered = [...visible].sort((a, b) => a.name.localeCompare(b.name, 'pt-BR') || a.id.localeCompare(b.id));

  const createNew = () => {
    if (!projectId) return;
    const now = new Date().toISOString();
    setDraft({ id: NEW_ID, name: 'Novo workflow', description: '', projectId, graph: starterGraph(), createdAt: now, updatedAt: now });
    setSession(NEW_ID);
    setOpenId(NEW_ID);
  };

  const exportWorkflow = (workflow: WorkflowDefinition) =>
    action.run(async () => {
      const data = await call('workflows.export', { id: workflow.id });
      downloadJson(exportFileName('Workflow', data.name), data);
    });

  const removeWorkflow = (workflow: WorkflowDefinition) => {
    void (async () => {
      const ok = await confirmAction(`O workflow “${workflow.name}” será excluído.`, { title: 'Excluir workflow' });
      if (!ok) return;
      await action.run(async () => {
        await call('workflows.delete', { id: workflow.id });
        if (openId === workflow.id) {
          setOpenId(null);
          setSession(null);
          setDraft(null);
        }
        workflows.reload();
      });
    })();
  };

  const closeEditor = () => {
    setOpenId(null);
    setSession(null);
    setDraft(null);
  };

  return (
    <div className={embedded ? 'settings-embed' : 'page'}>
      <PageHeader
        title="Workflows"
        count={embedded && workflows.data ? ordered.length : undefined}
        subtitle={embedded ? undefined : 'Workflows deste projeto'}
        actions={
          <AddCapsule onClick={createNew} disabled={action.busy || !projectId} label="Adicionar Workflow" />
        }
      />
      <ErrorBanner message={workflows.error ?? action.error} onClose={action.clear} />
      {workflows.loading && !workflows.data ? <Loading /> : null}
      {workflows.data && visible.length === 0 ? (
        embedded ? (
          <TableEmpty>Nenhum workflow neste projeto</TableEmpty>
        ) : (
          <TableEmpty>Nenhum workflow neste projeto. Crie um workflow do zero ou instale o template “Implementar → revisar → aprovar”</TableEmpty>
        )
      ) : null}
      {ordered.length > 0 ? (
        <div className="task-table workflow-table">
          <div className="task-table-head">
            <span>Nome</span>
            <span>Descrição</span>
            <span>Atualizado</span>
            <span />
          </div>
          {ordered.map((workflow) => (
            <div key={workflow.id} className="task-row">
              <strong className="ellipsis" title={workflow.name}>
                {workflow.name}
              </strong>
              <span className="ellipsis">{workflow.description || <span className="muted">—</span>}</span>
              <span className="muted small" title={formatDate(workflow.updatedAt)}>
                {formatRelative(workflow.updatedAt)}
              </span>
              <div className="task-actions">
                {embedded ? null : (
                  <button type="button" className="task-icon" aria-label={`Exportar ${workflow.name}`} title="Exportar" onClick={() => void exportWorkflow(workflow)}>
                    <ExportIcon />
                  </button>
                )}
                <button
                  type="button"
                  className="task-icon"
                  aria-label={`Editar ${workflow.name}`}
                  title="Editar"
                  onClick={() => {
                    setDraft(null);
                    setSession(workflow.id);
                    setOpenId(workflow.id);
                  }}
                >
                  <PencilIcon />
                </button>
                <button type="button" className="task-icon danger" aria-label={`Excluir ${workflow.name}`} title="Excluir" onClick={() => removeWorkflow(workflow)}>
                  <TrashIcon />
                </button>
              </div>
            </div>
          ))}
        </div>
      ) : null}
      {current && session ? (
        <WorkflowEditor
          key={session}
          workflow={current}
          isNew={current.id === NEW_ID}
          onCancel={closeEditor}
          onSaved={(def) => {
            setDraft(def);
            setOpenId(def.id);
            workflows.reload();
          }}
        />
      ) : null}
    </div>
  );
}

