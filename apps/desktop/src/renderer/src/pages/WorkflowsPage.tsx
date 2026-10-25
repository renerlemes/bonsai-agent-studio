import { useState } from 'react';
import { WorkflowExportSchema, type WorkflowDefinition } from '@agent-studio/contracts';
import { call } from '../api';
import { useApp } from '../app-context';
import { useAction, useAsync } from '../hooks';
import { Badge, Button, Empty, ErrorBanner, Loading, PageHeader, formatDate, pickTextFile } from '../ui';
import { TemplatesMenu } from '../components/TemplatesMenu';
import { starterGraph } from '../workflow/graph';
import { WorkflowEditor } from '../workflow/WorkflowEditor';

const NEW_ID = '__new__';

export function WorkflowsPage() {
  const { target } = useApp();
  const workflows = useAsync(() => call('workflows.list', {}), []);
  const action = useAction();
  const [openId, setOpenId] = useState<string | null>(target.id ?? null);
  const [draft, setDraft] = useState<WorkflowDefinition | null>(null);
  const current = openId === NEW_ID ? draft : (workflows.data?.find((w) => w.id === openId) ?? null);

  const createNew = () => {
    const now = new Date().toISOString();
    setDraft({ id: NEW_ID, name: 'Novo workflow', description: '', projectId: null, currentVersion: 1, graph: starterGraph(), createdAt: now, updatedAt: now });
    setOpenId(NEW_ID);
  };

  const importFile = () =>
    action.run(async () => {
      const text = await pickTextFile();
      if (!text) return;
      const data = WorkflowExportSchema.parse(JSON.parse(text));
      const def = await call('workflows.import', { data, projectId: null });
      workflows.reload();
      setOpenId(def.id);
    });

  if (current) {
    return (
      <div className="page page-full">
        <div className="row gap">
          <Button variant="ghost" onClick={() => setOpenId(null)}>
            ← Workflows
          </Button>
        </div>
        <WorkflowEditor
          key={`${current.id}`}
          workflow={current}
          isNew={current.id === NEW_ID}
          onSaved={(def) => {
            workflows.reload();
            if (current.id === NEW_ID) setOpenId(def.id);
          }}
          onDeleted={() => {
            workflows.reload();
            setOpenId(null);
          }}
        />
      </div>
    );
  }

  return (
    <div className="page">
      <PageHeader
        title="Workflows"
        subtitle="Grafos de execução com agentes, comandos, condições e aprovações. Cada alteração salva gera uma versão."
        actions={
          <>
            <TemplatesMenu
              kind="workflow"
              onInstalled={(id) => {
                workflows.reload();
                setOpenId(id);
              }}
            />
            <Button onClick={() => void importFile()}>Importar JSON</Button>
            <Button variant="primary" onClick={createNew}>
              Novo workflow
            </Button>
          </>
        }
      />
      <ErrorBanner message={workflows.error ?? action.error} onClose={action.clear} />
      {workflows.loading && !workflows.data ? <Loading /> : null}
      {workflows.data?.length === 0 ? <Empty title="Nenhum workflow">Crie um workflow do zero ou instale o template “Implementar → revisar → aprovar”.</Empty> : null}
      <div className="grid cols-3">
        {workflows.data?.map((w) => (
          <button key={w.id} type="button" className="card card-button" onClick={() => setOpenId(w.id)}>
            <div className="row between">
              <strong>{w.name}</strong>
              <Badge tone="info">v{w.currentVersion}</Badge>
            </div>
            <p className="muted small">{w.description || 'Sem descrição'}</p>
            <div className="muted small">
              {w.graph.nodes.length} nós · {w.graph.edges.length} conexões · atualizado em {formatDate(w.updatedAt)}
            </div>
          </button>
        ))}
      </div>
    </div>
  );
}
