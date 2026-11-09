import { useState } from 'react';
import { WorkflowExportSchema, type WorkflowDefinition } from '@agent-studio/contracts';
import { call } from '../api';
import { useApp } from '../app-context';
import { useAction, useAsync } from '../hooks';
import { Button, Empty, ErrorBanner, Loading, PageHeader, confirmAction, downloadJson, formatDate, formatRelative, pickTextFile, safeFileName } from '../ui';
import { TemplatesMenu } from '../components/TemplatesMenu';
import { starterGraph } from '../workflow/graph';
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

  const importFile = () =>
    action.run(async () => {
      if (!projectId) return;
      const text = await pickTextFile();
      if (!text) return;
      const data = WorkflowExportSchema.parse(JSON.parse(text));
      const def = await call('workflows.import', { data, projectId });
      setDraft(def);
      setSession(def.id);
      setOpenId(def.id);
      workflows.reload();
    });

  const exportWorkflow = (workflow: WorkflowDefinition) =>
    action.run(async () => {
      const data = await call('workflows.export', { id: workflow.id });
      downloadJson(`${safeFileName(data.name)}.workflow.json`, data);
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
        subtitle="Workflows deste projeto."
        actions={
          <>
            <TemplatesMenu
              kind="workflow"
              projectId={projectId}
              onInstalled={(id) => {
                setDraft(null);
                setSession(id);
                setOpenId(id);
                workflows.reload();
              }}
            />
            <Button onClick={() => void importFile()} disabled={!projectId}>
              <UploadIcon />
              Importar
            </Button>
            <Button variant="primary" onClick={createNew} disabled={!projectId}>
              <PlusIcon />
              Novo Workflow
            </Button>
          </>
        }
      />
      <ErrorBanner message={workflows.error ?? action.error} onClose={action.clear} />
      {workflows.loading && !workflows.data ? <Loading /> : null}
      {workflows.data && visible.length === 0 ? (
        <Empty title="Nenhum workflow neste projeto">Crie um workflow do zero ou instale o template “Implementar → revisar → aprovar”.</Empty>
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
                <button type="button" className="task-icon" aria-label={`Exportar ${workflow.name}`} title="Exportar" onClick={() => void exportWorkflow(workflow)}>
                  <DownloadIcon />
                </button>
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

function DownloadIcon() {
  return (
    <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
      <path d="M8 2.6v6.8M5.2 6.6 8 9.4l2.8-2.8" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M3.2 11.2v1.1a.9.9 0 0 0 .9.9h7.8a.9.9 0 0 0 .9-.9v-1.1" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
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

function PlusIcon() {
  return (
    <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
      <path d="M8 3.2v9.6M3.2 8h9.6" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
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
