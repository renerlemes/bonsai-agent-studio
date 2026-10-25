import { useCallback, useMemo, useRef, useState } from 'react';
import {
  Background,
  Controls,
  MiniMap,
  ReactFlow,
  ReactFlowProvider,
  useEdgesState,
  useNodesState,
  useReactFlow,
  type Connection,
  type Edge,
  type NodeTypes,
} from '@xyflow/react';
import type { NodeType, ValidationIssue, WorkflowDefinition, WorkflowGraph } from '@agent-studio/contracts';
import { call } from '../api';
import { useApp } from '../app-context';
import { useAction, useAsync } from '../hooks';
import { Badge, Button, ErrorBanner, Field, InfoBanner, confirmAction, downloadJson, formatDate, safeFileName } from '../ui';
import { NodeProperties } from './NodeProperties';
import { StudioNodeView } from './StudioNodeView';
import { NODE_META, NODE_TYPES_ORDER, connectionProblem, createNode, edgeIdFor, fromFlow, toFlow, toFlowEdge, type StudioEdge, type StudioNode } from './graph';

const nodeTypes: NodeTypes = { studio: StudioNodeView };

interface Props {
  workflow: WorkflowDefinition;
  isNew: boolean;
  onSaved(def: WorkflowDefinition): void;
  onDeleted(): void;
}

export function WorkflowEditor(props: Props) {
  return (
    <ReactFlowProvider>
      <EditorInner {...props} />
    </ReactFlowProvider>
  );
}

function EditorInner({ workflow, isNew, onSaved, onDeleted }: Props) {
  const { currentProject, projects, navigate } = useApp();
  const initial = useMemo(() => toFlow(workflow.graph), [workflow]);
  const [nodes, setNodes, onNodesChange] = useNodesState<StudioNode>(initial.nodes);
  const [edges, setEdges, onEdgesChange] = useEdgesState<StudioEdge>(initial.edges);
  const [settings, setSettings] = useState<WorkflowGraph['settings']>(workflow.graph.settings);
  const [name, setName] = useState(workflow.name);
  const [description, setDescription] = useState(workflow.description);
  const [issues, setIssues] = useState<ValidationIssue[] | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [savedSnapshot, setSavedSnapshot] = useState(() => (isNew ? '' : JSON.stringify({ g: workflow.graph, n: workflow.name, d: workflow.description })));
  const [viewVersion, setViewVersion] = useState<number>(workflow.currentVersion);
  const [runProjectId, setRunProjectId] = useState(currentProject?.id ?? '');
  const [runTaskId, setRunTaskId] = useState('');
  const wrapper = useRef<HTMLDivElement>(null);
  const flow = useReactFlow<StudioNode, StudioEdge>();
  const action = useAction();
  const agents = useAsync(() => call('agents.list', {}), []);
  const versions = useAsync(async () => (isNew ? [] : call('workflows.versions', { id: workflow.id })), [workflow.id, workflow.currentVersion, isNew]);
  const tasks = useAsync(() => call('tasks.list', runProjectId ? { projectId: runProjectId } : {}), [runProjectId]);

  const graph = useMemo(() => fromFlow(nodes, edges, settings), [nodes, edges, settings]);
  const dirty = JSON.stringify({ g: graph, n: name, d: description }) !== savedSnapshot;
  const selectedNode = nodes.find((n) => n.selected) ?? null;
  const selectedEdge = edges.find((e) => e.selected) ?? null;

  const applyIssues = useCallback(
    (list: ValidationIssue[]) => {
      setIssues(list);
      setNodes((ns) => ns.map((n) => ({ ...n, data: { ...n.data, issues: list.filter((i) => i.nodeId === n.id) } })));
    },
    [setNodes],
  );

  const onConnect = useCallback(
    (conn: Connection) => {
      setEdges((eds) => {
        const problem = connectionProblem(conn, nodes, eds);
        if (problem) {
          setMessage(problem);
          return eds;
        }
        setMessage(null);
        const handle = conn.sourceHandle === 'true' || conn.sourceHandle === 'false' ? conn.sourceHandle : null;
        return [...eds, toFlowEdge(edgeIdFor(conn, eds), conn.source, conn.target, handle)];
      });
    },
    [nodes, setEdges],
  );

  const isValidConnection = useCallback((c: Connection | Edge) => connectionProblem(c, nodes, edges) === null, [nodes, edges]);

  const addNode = (type: NodeType) => {
    const rect = wrapper.current?.getBoundingClientRect();
    const center = rect ? flow.screenToFlowPosition({ x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }) : { x: 0, y: 0 };
    const jitter = (nodes.length % 5) * 24;
    const node = createNode(type, new Set(nodes.map((n) => n.id)), { x: center.x - 90 + jitter, y: center.y - 30 + jitter });
    setNodes((ns) => [...ns.map((n) => ({ ...n, selected: false })), { ...node, selected: true }]);
  };

  const updateNode = (id: string, patch: { label?: string; config?: Record<string, unknown> }) =>
    setNodes((ns) => ns.map((n) => (n.id === id ? { ...n, data: { ...n.data, ...(patch.label !== undefined ? { label: patch.label } : {}), ...(patch.config ? { config: patch.config } : {}) } } : n)));

  const deleteNode = (id: string) => {
    setNodes((ns) => ns.filter((n) => n.id !== id));
    setEdges((es) => es.filter((e) => e.source !== id && e.target !== id));
  };

  const validate = () =>
    action.run(async () => {
      const result = await call('workflows.validate', { graph });
      applyIssues(result.issues);
      return result;
    });

  const save = () =>
    action.run(async () => {
      const saved = await call('workflows.save', { id: isNew ? undefined : workflow.id, name, description, projectId: workflow.projectId, graph });
      setSavedSnapshot(JSON.stringify({ g: saved.graph, n: saved.name, d: saved.description }));
      setViewVersion(saved.currentVersion);
      const result = await call('workflows.validate', { graph: saved.graph });
      applyIssues(result.issues);
      setMessage(result.valid ? `Salvo (versão ${saved.currentVersion}). Workflow válido.` : `Salvo (versão ${saved.currentVersion}) com problemas de validação — corrija antes de executar.`);
      onSaved(saved);
    });

  const loadVersion = (version: number) =>
    action.run(async () => {
      if (dirty && !confirmAction('Descartar as alterações não salvas e carregar outra versão?')) return;
      const def = await call('workflows.get', { id: workflow.id, version });
      const f = toFlow(def.graph);
      setNodes(f.nodes);
      setEdges(f.edges);
      setSettings(def.graph.settings);
      setIssues(null);
      setViewVersion(version);
      setMessage(version === workflow.currentVersion ? null : `Versão ${version} carregada. Salvar cria uma nova versão com este conteúdo.`);
      requestAnimationFrame(() => void flow.fitView({ padding: 0.2 }));
    });

  const exportJson = () =>
    action.run(async () => {
      const data = await call('workflows.export', { id: workflow.id });
      downloadJson(`${safeFileName(data.name)}.workflow.json`, data);
    });

  const remove = () => {
    if (!confirmAction(`Excluir o workflow “${workflow.name}” e todas as suas versões?`)) return;
    void action.run(async () => {
      await call('workflows.delete', { id: workflow.id });
      onDeleted();
    });
  };

  const run = () =>
    action.run(async () => {
      const result = await call('workflows.validate', { graph });
      applyIssues(result.issues);
      if (!result.valid) throw new Error('O workflow possui erros de validação.');
      const started = await call('runs.start', { workflowId: workflow.id, projectId: runProjectId, taskId: runTaskId || null });
      navigate({ page: 'runs', id: started.id });
    });

  const errors = issues?.filter((i) => i.severity === 'error') ?? [];
  const warnings = issues?.filter((i) => i.severity === 'warning') ?? [];

  return (
    <div className="wf-editor">
      <div className="wf-header">
        <input className="wf-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={200} aria-label="Nome do workflow" />
        <div className="row gap">
          {dirty ? <Badge tone="warn">alterações não salvas</Badge> : <Badge tone="success">salvo</Badge>}
          {!isNew && versions.data && versions.data.length > 0 ? (
            <select value={viewVersion} onChange={(e) => void loadVersion(Number(e.target.value))} aria-label="Versão">
              {versions.data.map((v) => (
                <option key={v.version} value={v.version}>
                  v{v.version} — {formatDate(v.createdAt)}
                  {v.version === workflow.currentVersion ? ' (atual)' : ''}
                </option>
              ))}
            </select>
          ) : null}
          <Button onClick={() => void validate()} disabled={action.busy}>
            Validar
          </Button>
          <Button variant="primary" onClick={() => void save()} disabled={action.busy || !name.trim()}>
            Salvar
          </Button>
          {!isNew ? (
            <>
              <Button onClick={() => void exportJson()} disabled={action.busy || dirty} title={dirty ? 'Salve antes de exportar' : undefined}>
                Exportar
              </Button>
              <Button variant="danger" onClick={remove} disabled={action.busy}>
                Excluir
              </Button>
            </>
          ) : null}
        </div>
      </div>
      <ErrorBanner message={action.error} onClose={action.clear} />
      {message ? <InfoBanner>{message}</InfoBanner> : null}

      <div className="wf-body">
        <aside className="wf-palette">
          <div className="field-label">Adicionar nó</div>
          {NODE_TYPES_ORDER.map((t) => (
            <button key={t} type="button" className={`wf-palette-item wf-${t}`} onClick={() => addNode(t)} title={NODE_META[t].description}>
              <span className="wf-icon">{NODE_META[t].icon}</span> {NODE_META[t].label}
            </button>
          ))}
          <p className="muted small">Arraste das bolinhas laterais para conectar. Selecione e pressione Delete para remover.</p>
        </aside>
        <div className="wf-canvas" ref={wrapper}>
          <ReactFlow
            nodes={nodes}
            edges={edges}
            nodeTypes={nodeTypes}
            onNodesChange={onNodesChange}
            onEdgesChange={onEdgesChange}
            onConnect={onConnect}
            isValidConnection={isValidConnection}
            deleteKeyCode={['Delete', 'Backspace']}
            colorMode={document.documentElement.dataset.theme === 'light' ? 'light' : 'dark'}
            fitView
            fitViewOptions={{ padding: 0.2, maxZoom: 1 }}
            proOptions={{ hideAttribution: false }}
          >
            <Background gap={20} />
            <Controls />
            <MiniMap pannable zoomable />
          </ReactFlow>
        </div>
        <aside className="wf-side">
          {selectedNode ? (
            <NodeProperties
              key={selectedNode.id}
              node={selectedNode}
              agents={agents.data ?? []}
              onChange={(patch) => updateNode(selectedNode.id, patch)}
              onDelete={() => deleteNode(selectedNode.id)}
            />
          ) : selectedEdge ? (
            <div className="stack">
              <h3>Conexão</h3>
              <p className="mono small">
                {selectedEdge.source} → {selectedEdge.target}
                {selectedEdge.sourceHandle ? ` (${selectedEdge.sourceHandle === 'true' ? 'sim' : 'não'})` : ''}
              </p>
              <Button variant="danger" onClick={() => setEdges((es) => es.filter((e) => e.id !== selectedEdge.id))}>
                Remover conexão
              </Button>
            </div>
          ) : (
            <div className="stack">
              <h3>Workflow</h3>
              <Field label="Descrição">
                <textarea rows={3} value={description} onChange={(e) => setDescription(e.target.value)} maxLength={4000} />
              </Field>
              <Field label="Nós em paralelo (máximo)">
                <input type="number" min={1} max={32} value={settings.maxParallel} onChange={(e) => setSettings({ maxParallel: Math.min(32, Math.max(1, Number(e.target.value) || 1)) })} />
              </Field>
              {issues ? (
                <div>
                  <h3>
                    Validação {errors.length === 0 ? <Badge tone="success">válido</Badge> : <Badge tone="danger">{errors.length} erro(s)</Badge>}
                    {warnings.length ? <Badge tone="warn">{warnings.length} aviso(s)</Badge> : null}
                  </h3>
                  <ul className="problems">
                    {issues.map((i, idx) => (
                      <li key={idx} className={i.severity}>
                        {i.nodeId ? (
                          <button type="button" className="link" onClick={() => setNodes((ns) => ns.map((n) => ({ ...n, selected: n.id === i.nodeId })))}>
                            {i.message}
                          </button>
                        ) : (
                          i.message
                        )}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : (
                <p className="muted small">Clique em “Validar” para verificar o grafo.</p>
              )}
              {!isNew ? (
                <div className="card inset stack">
                  <h3>Executar</h3>
                  <Field label="Projeto">
                    <select value={runProjectId} onChange={(e) => (setRunProjectId(e.target.value), setRunTaskId(''))}>
                      <option value="">— selecione —</option>
                      {projects.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </select>
                  </Field>
                  <Field label="Tarefa (opcional)">
                    <select value={runTaskId} onChange={(e) => setRunTaskId(e.target.value)}>
                      <option value="">— sem tarefa —</option>
                      {tasks.data?.map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.externalKey ? `${t.externalKey} · ` : ''}
                          {t.title}
                        </option>
                      ))}
                    </select>
                  </Field>
                  <Button variant="primary" onClick={() => void run()} disabled={action.busy || dirty || !runProjectId} title={dirty ? 'Salve o workflow antes de executar' : undefined}>
                    Iniciar execução
                  </Button>
                  {dirty ? <span className="muted small">Salve as alterações antes de executar.</span> : null}
                </div>
              ) : null}
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}
