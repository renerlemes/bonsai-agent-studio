import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Background,
  Controls,
  MiniMap,
  ReactFlow,
  ReactFlowProvider,
  useEdgesState,
  useNodesState,
  useReactFlow,
  useStoreApi,
  type Connection,
  type Edge,
  type NodeChange,
  type NodeTypes,
} from '@xyflow/react';
import { TERMINAL_RUN_STATUSES, type NodeType, type ValidationIssue, type WorkflowDefinition, type WorkflowGraph } from '@agent-studio/contracts';
import { call, subscribe } from '../api';
import { useApp } from '../app-context';
import { useAction, useAsync } from '../hooks';
import { Badge, Button, EmptySelectOption, ErrorBanner, Field, InfoBanner, confirmAction } from '../ui';
import { NodeProperties } from './NodeProperties';
import { DeleteNodeContext, StudioNodeView } from './StudioNodeView';
import { NODE_META, NODE_TYPES_ORDER, connectionProblem, createNode, edgeIdFor, fromFlow, toFlow, toFlowEdge, type StudioEdge, type StudioNode } from './graph';

const nodeTypes: NodeTypes = { studio: StudioNodeView };
const ACTIVE_NODE_STATUSES = new Set(['STARTING', 'RUNNING', 'WAITING_INPUT', 'WAITING_APPROVAL']);

function isActiveNode(status: string): boolean {
  return ACTIVE_NODE_STATUSES.has(status);
}

function isTerminalRun(status: string): boolean {
  return (TERMINAL_RUN_STATUSES as readonly string[]).includes(status);
}

interface Props {
  workflow: WorkflowDefinition;
  isNew: boolean;
  onCancel(): void;
  onSaved(def: WorkflowDefinition): void;
}

export function WorkflowEditor(props: Props) {
  return (
    <ReactFlowProvider>
      <EditorInner {...props} />
    </ReactFlowProvider>
  );
}

function EditorInner({ workflow, isNew, onCancel, onSaved }: Props) {
  const { currentProject, projects, groups } = useApp();
  const initial = useMemo(() => toFlow(workflow.graph), [workflow]);
  const [nodes, setNodes, onNodesChange] = useNodesState<StudioNode>(initial.nodes);
  const [edges, setEdges, onEdgesChange] = useEdgesState<StudioEdge>(initial.edges);
  const [settings, setSettings] = useState<WorkflowGraph['settings']>(workflow.graph.settings);
  const [name, setName] = useState(workflow.name);
  const [description, setDescription] = useState(workflow.description);
  const [issues, setIssues] = useState<ValidationIssue[] | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [savedSnapshot, setSavedSnapshot] = useState(() => (isNew ? '' : JSON.stringify({ g: workflow.graph, n: workflow.name, d: workflow.description })));
  const [runGroupId, setRunGroupId] = useState(currentProject?.groupId ?? '');
  const [runProjectId, setRunProjectId] = useState(currentProject?.groupId ? currentProject.id : '');
  const [runTaskId, setRunTaskId] = useState('');
  const [liveRunId, setLiveRunId] = useState<string | null>(null);
  const [runningNodeIds, setRunningNodeIds] = useState<ReadonlySet<string>>(() => new Set());
  const wrapper = useRef<HTMLDivElement>(null);
  const flow = useReactFlow<StudioNode, StudioEdge>();
  const store = useStoreApi();
  const editing = liveRunId === null;
  const action = useAction();
  const agents = useAsync(() => call('agents.list', currentProject ? { projectId: currentProject.id } : {}), [currentProject?.id]);
  const projectAgents = (agents.data ?? []).filter((agent) => currentProject !== null && agent.projectId === currentProject.id);
  const selectedGroupId = groups.some((group) => group.id === runGroupId) ? runGroupId : '';
  const groupProjects = projects.filter((project) => project.groupId === selectedGroupId);
  const selectedProjectId = groupProjects.some((project) => project.id === runProjectId) ? runProjectId : '';
  const tasks = useAsync(() => (selectedProjectId ? call('tasks.list', { projectId: selectedProjectId }) : Promise.resolve([])), [selectedProjectId]);
  const projectTasks = (tasks.data ?? []).filter((task) => task.projectId === selectedProjectId);
  const selectedTaskId = projectTasks.some((task) => task.id === runTaskId) ? runTaskId : '';

  useEffect(() => {
    if (!liveRunId) {
      setRunningNodeIds((current) => (current.size === 0 ? current : new Set()));
      return;
    }
    let alive = true;
    let request = 0;
    const refresh = () => {
      const current = ++request;
      void call('runs.get', { id: liveRunId })
        .then((details) => {
          if (!alive || current !== request) return;
          setRunningNodeIds(new Set(details.nodes.filter((node) => isActiveNode(node.status)).map((node) => node.nodeId)));
          if (isTerminalRun(details.run.status)) setLiveRunId(null);
        })
        .catch(() => undefined);
    };
    refresh();
    const offEvent = subscribe('run.event', (event) => {
      if (event.runId !== liveRunId || event.type !== 'node.status_changed') return;
      refresh();
    });
    const offUpdate = subscribe('run.updated', (update) => {
      if (update.runId !== liveRunId) return;
      if (isTerminalRun(update.status)) {
        setLiveRunId(null);
        return;
      }
      refresh();
    });
    return () => {
      alive = false;
      offEvent();
      offUpdate();
    };
  }, [liveRunId]);

  useEffect(() => {
    setNodes((current) => {
      let changed = false;
      const next = current.map((node) => {
        const running = runningNodeIds.has(node.id);
        const selected = liveRunId ? false : node.selected;
        if (Boolean(node.data.running) === running && node.selected === selected) return node;
        changed = true;
        return { ...node, selected, data: { ...node.data, running } };
      });
      return changed ? next : current;
    });
    if (!liveRunId) return;
    setEdges((current) => (current.some((edge) => edge.selected) ? current.map((edge) => ({ ...edge, selected: false })) : current));
  }, [runningNodeIds, liveRunId, setNodes, setEdges]);

  const graph = useMemo(() => fromFlow(nodes, edges, settings), [nodes, edges, settings]);
  const dirty = JSON.stringify({ g: graph, n: name, d: description }) !== savedSnapshot;
  const selectedNode = nodes.find((n) => n.selected) ?? null;
  const selectedEdge = edges.find((e) => e.selected) ?? null;

  useEffect(() => {
    if (selectedNode?.data.nodeType === 'agent') agents.reload();
  }, [selectedNode?.id, selectedNode?.data.nodeType, agents.reload]);

  const applyIssues = useCallback(
    (list: ValidationIssue[]) => {
      setIssues(list);
      setNodes((ns) => ns.map((n) => ({ ...n, data: { ...n.data, issues: list.filter((i) => i.nodeId === n.id) } })));
    },
    [setNodes],
  );

  const onConnect = useCallback(
    (conn: Connection) => {
      if (!editing) return;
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
    [editing, nodes, setEdges],
  );

  const isValidConnection = useCallback((c: Connection | Edge) => connectionProblem(c, nodes, edges) === null, [nodes, edges]);

  const addNode = (type: NodeType) => {
    if (!editing) return;
    const rect = wrapper.current?.getBoundingClientRect();
    const center = rect ? flow.screenToFlowPosition({ x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }) : { x: 0, y: 0 };
    const jitter = (nodes.length % 5) * 24;
    const node = createNode(type, new Set(nodes.map((n) => n.id)), { x: center.x - 90 + jitter, y: center.y - 30 + jitter });
    setNodes((ns) => [...ns.map((n) => ({ ...n, selected: false })), { ...node, selected: true }]);
  };

  const updateNode = (id: string, patch: { label?: string; config?: Record<string, unknown> }) =>
    setNodes((ns) => ns.map((n) => (n.id === id ? { ...n, data: { ...n.data, ...(patch.label !== undefined ? { label: patch.label } : {}), ...(patch.config ? { config: patch.config } : {}) } } : n)));

  const deleteNode = (id: string) => {
    if (!editing) return;
    const node = nodes.find((item) => item.id === id);
    const label = node?.data.label || id;
    void (async () => {
      const ok = await confirmAction(`O nó “${label}” será excluído.`, { title: 'Excluir nó' });
      if (!ok) return;
      setNodes((ns) => ns.filter((item) => item.id !== id));
      setEdges((es) => es.filter((edge) => edge.source !== id && edge.target !== id));
    })();
  };

  const handleNodesChange = (changes: NodeChange<StudioNode>[]) => {
    const removeIds = changes.flatMap((change) => (change.type === 'remove' ? [change.id] : []));
    const rest = changes.filter((change) => change.type !== 'remove');
    if (rest.length > 0) onNodesChange(rest);
    for (const id of removeIds) deleteNode(id);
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
      const result = await call('workflows.validate', { graph: saved.graph });
      applyIssues(result.issues);
      setMessage(result.valid ? 'Salvo. Workflow válido.' : 'Salvo com problemas de validação — corrija antes de executar.');
      onSaved(saved);
    });

  const run = () =>
    action.run(async () => {
      const result = await call('workflows.validate', { graph });
      applyIssues(result.issues);
      if (!result.valid) throw new Error('O workflow possui erros de validação.');
      if (!selectedGroupId || !selectedProjectId || !selectedTaskId) throw new Error('Selecione o grupo, o projeto e a tarefa.');
      const started = await call('runs.start', { workflowId: workflow.id, projectId: selectedProjectId, taskId: selectedTaskId });
      store.setState({ nodesDraggable: false, nodesConnectable: false, elementsSelectable: false });
      setLiveRunId(started.id);
    });

  const errors = issues?.filter((i) => i.severity === 'error') ?? [];
  const warnings = issues?.filter((i) => i.severity === 'warning') ?? [];
  const close = () => {
    if (!action.busy) onCancel();
  };

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || document.querySelector('[data-testid="confirm-dialog"]')) return;
      close();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  });

  return (
    <div className="confirm-backdrop" onMouseDown={close}>
      <form
        className="form-dialog workflow-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="workflow-form-title"
        data-testid="workflow-form"
        onMouseDown={(event) => event.stopPropagation()}
        onSubmit={(event) => {
          event.preventDefault();
          if (action.busy || !editing || !name.trim()) return;
          void save();
        }}
      >
        <div className="form-dialog-head">
          <h2 id="workflow-form-title">{isNew ? 'Novo workflow' : 'Editar workflow'}</h2>
          {dirty ? <Badge tone="warn">Alterações não salvas</Badge> : null}
          <button type="button" className="confirm-close" aria-label="Fechar" onClick={close}>
            <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
              <path d="M4.5 4.5 11.5 11.5M11.5 4.5 4.5 11.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
            </svg>
          </button>
        </div>
        <div className="form-dialog-body">
      <ErrorBanner message={action.error} onClose={action.clear} />
      {message ? <InfoBanner>{message}</InfoBanner> : null}

      <div className="wf-body">
        <aside className="wf-palette">
          <div className="field-label">Adicionar nó</div>
          {NODE_TYPES_ORDER.map((t) => (
            <button key={t} type="button" className={`wf-palette-item wf-${t}`} onClick={() => addNode(t)} title={NODE_META[t].description} disabled={!editing}>
              <span className="wf-icon">{NODE_META[t].icon}</span> {NODE_META[t].label}
            </button>
          ))}
          <p className="muted small">Arraste das bolinhas laterais para conectar. Selecione e pressione Delete para remover.</p>
        </aside>
        <div className="wf-canvas" ref={wrapper}>
          <DeleteNodeContext.Provider value={{ editing, deleteNode }}>
          <ReactFlow
            nodes={nodes}
            edges={edges}
            nodeTypes={nodeTypes}
            nodesDraggable={editing}
            nodesConnectable={editing}
            elementsSelectable={editing}
            onNodesChange={handleNodesChange}
            onEdgesChange={onEdgesChange}
            onConnect={onConnect}
            isValidConnection={isValidConnection}
            deleteKeyCode={editing ? ['Delete', 'Backspace'] : null}
            colorMode={document.documentElement.dataset.theme === 'light' ? 'light' : 'dark'}
            fitView
            fitViewOptions={{ padding: 0.2, maxZoom: 1 }}
            proOptions={{ hideAttribution: false }}
          >
            <Background gap={20} />
            <Controls
              onInteractiveChange={(next) => {
                if (editing || !next) return;
                store.setState({ nodesDraggable: false, nodesConnectable: false, elementsSelectable: false });
              }}
            />
            <MiniMap pannable zoomable />
          </ReactFlow>
          </DeleteNodeContext.Provider>
        </div>
        <aside className="wf-side">
          {selectedNode && editing ? (
            <NodeProperties
              key={selectedNode.id}
              node={selectedNode}
              agents={projectAgents}
              onChange={(patch) => updateNode(selectedNode.id, patch)}
            />
          ) : selectedEdge && editing ? (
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
              <Field label="Nome" required>
                <input value={name} onChange={(e) => setName(e.target.value)} maxLength={200} aria-label="Nome do workflow" disabled={!editing} />
              </Field>
              <Field label="Descrição">
                <textarea rows={3} value={description} onChange={(e) => setDescription(e.target.value)} maxLength={4000} disabled={!editing} />
              </Field>
              <Field label="Nós em paralelo (máximo)">
                <input type="number" min={1} max={32} value={settings.maxParallel} onChange={(e) => setSettings({ maxParallel: Math.min(32, Math.max(1, Number(e.target.value) || 1)) })} disabled={!editing} />
              </Field>
              {issues ? (
                <div>
                  <h3>
                    Validação {errors.length === 0 ? <Badge tone="success">Válido</Badge> : <Badge tone="danger">{errors.length} erro(s)</Badge>}
                    {warnings.length ? <Badge tone="warn">{warnings.length} aviso(s)</Badge> : null}
                  </h3>
                  <ul className="problems">
                    {issues.map((i, idx) => (
                      <li key={idx} className={i.severity}>
                        {i.nodeId ? (
                          <button type="button" className="link" disabled={!editing} onClick={() => setNodes((ns) => ns.map((n) => ({ ...n, selected: n.id === i.nodeId })))}>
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
                  <Field label="Grupo" required>
                    <select
                      value={selectedGroupId}
                      aria-required="true"
                      disabled={!editing}
                      onChange={(e) => {
                        setRunGroupId(e.target.value);
                        setRunProjectId('');
                        setRunTaskId('');
                      }}
                    >
                      <EmptySelectOption empty={groups.length === 0} />
                      {groups.length > 0 ? <option value="">— selecione —</option> : null}
                      {groups.map((group) => (
                        <option key={group.id} value={group.id}>
                          {group.name}
                        </option>
                      ))}
                    </select>
                  </Field>
                  <Field label="Projeto" required>
                    <select
                      value={selectedProjectId}
                      disabled={!editing || !selectedGroupId}
                      aria-required="true"
                      onChange={(e) => {
                        setRunProjectId(e.target.value);
                        setRunTaskId('');
                      }}
                    >
                      <EmptySelectOption empty={groupProjects.length === 0} />
                      {groupProjects.length > 0 ? <option value="">— selecione —</option> : null}
                      {groupProjects.map((project) => (
                        <option key={project.id} value={project.id}>
                          {project.name}
                        </option>
                      ))}
                    </select>
                  </Field>
                  <Field label="Tarefa" required>
                    <select value={selectedTaskId} disabled={!editing || !selectedProjectId} aria-required="true" onChange={(e) => setRunTaskId(e.target.value)}>
                      <EmptySelectOption empty={projectTasks.length === 0} />
                      {projectTasks.length > 0 ? <option value="">— selecione —</option> : null}
                      {projectTasks.map((task) => (
                        <option key={task.id} value={task.id}>
                          {task.externalKey ? `${task.externalKey} · ` : ''}
                          {task.title}
                        </option>
                      ))}
                    </select>
                  </Field>
                  <Button
                    variant="primary"
                    onClick={() => void run()}
                    disabled={action.busy || dirty || !editing || !selectedGroupId || !selectedProjectId || !selectedTaskId}
                    title={dirty ? 'Salve o workflow antes de executar' : undefined}
                  >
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
        <div className="form-dialog-actions">
          <span className="form-dialog-actions-end">
            <Button onClick={() => void validate()} disabled={action.busy || !editing}>
              Validar
            </Button>
            <Button onClick={close} disabled={action.busy}>
              Cancelar
            </Button>
            <Button variant="primary" type="submit" disabled={action.busy || !editing || !name.trim()}>
              Salvar
            </Button>
          </span>
        </div>
      </form>
    </div>
  );
}
