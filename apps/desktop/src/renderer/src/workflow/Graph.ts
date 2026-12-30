import type { Edge, Node } from '@xyflow/react';
import { NODE_CONFIG_SCHEMAS, type NodeType, type ValidationIssue, type WorkflowGraph } from '@bonsai-agent-studio/contracts';

export interface StudioNodeData extends Record<string, unknown> {
  nodeType: NodeType;
  label: string;
  config: Record<string, unknown>;
  issues: ValidationIssue[];
  /** Nó em execução neste momento. Não entra no grafo salvo. */
  running?: boolean;
}
export type StudioNode = Node<StudioNodeData, 'studio'>;
export type StudioEdge = Edge;
export interface ConnectionLike {
  source: string;
  target: string;
  sourceHandle?: string | null;
}

export const NODE_META: Record<NodeType, { label: string; description: string; icon: string }> = {
  task_input: { label: 'Entrada da tarefa', description: 'Ponto de partida: dados da tarefa e do projeto.', icon: '⬇' },
  agent: { label: 'Agente', description: 'Executa um agente configurado com um assistente e um prompt.', icon: '◉' },
  command: { label: 'Comando', description: 'Executa um executável permitido, sem shell.', icon: '›_' },
  condition: { label: 'Condição', description: 'Desvia o fluxo para “sim” ou “não”.', icon: '◇' },
  approval: { label: 'Aprovação', description: 'Pausa até uma decisão humana.', icon: '✋' },
  output: { label: 'Saída', description: 'Fim do workflow; consolida os resultados.', icon: '⬆' },
};

export const NODE_TYPES_ORDER: NodeType[] = ['task_input', 'agent', 'command', 'condition', 'approval', 'output'];

export function defaultConfig(type: NodeType): Record<string, unknown> {
  return NODE_CONFIG_SCHEMAS[type].parse({}) as Record<string, unknown>;
}

export function nextNodeId(type: NodeType, existing: ReadonlySet<string>): string {
  for (let i = 1; ; i++) {
    const id = `${type}_${i}`;
    if (!existing.has(id)) return id;
  }
}

export function createNode(type: NodeType, existingIds: ReadonlySet<string>, position: { x: number; y: number }): StudioNode {
  return {
    id: nextNodeId(type, existingIds),
    type: 'studio',
    position,
    data: { nodeType: type, label: NODE_META[type].label, config: defaultConfig(type), issues: [] },
  };
}

const CONDITION_LABEL = { true: 'sim', false: 'não' } as const;

export function toFlow(graph: WorkflowGraph, issues: readonly ValidationIssue[] = []): { nodes: StudioNode[]; edges: StudioEdge[] } {
  return {
    nodes: graph.nodes.map((n) => ({
      id: n.id,
      type: 'studio',
      position: n.position,
      data: { nodeType: n.type, label: n.label, config: n.config, issues: issues.filter((i) => i.nodeId === n.id) },
    })),
    edges: graph.edges.map((e) => toFlowEdge(e.id, e.source, e.target, e.sourceHandle)),
  };
}

export function toFlowEdge(id: string, source: string, target: string, handle: 'true' | 'false' | null): StudioEdge {
  return {
    id,
    source,
    target,
    sourceHandle: handle ?? undefined,
    label: handle ? CONDITION_LABEL[handle] : undefined,
    className: handle ? `edge-${handle}` : undefined,
  };
}

export function fromFlow(nodes: readonly StudioNode[], edges: readonly StudioEdge[], settings: WorkflowGraph['settings']): WorkflowGraph {
  return {
    schemaVersion: 1,
    nodes: nodes.map((n) => ({
      id: n.id,
      type: n.data.nodeType,
      label: n.data.label,
      position: { x: Math.round(n.position.x), y: Math.round(n.position.y) },
      config: n.data.config,
    })),
    edges: edges.map((e) => ({
      id: e.id,
      source: e.source,
      target: e.target,
      sourceHandle: e.sourceHandle === 'true' || e.sourceHandle === 'false' ? e.sourceHandle : null,
    })),
    settings,
  };
}

function reaches(from: string, to: string, edges: readonly StudioEdge[]): boolean {
  const seen = new Set<string>();
  const stack = [from];
  while (stack.length) {
    const cur = stack.pop()!;
    if (cur === to) return true;
    if (seen.has(cur)) continue;
    seen.add(cur);
    for (const e of edges) if (e.source === cur) stack.push(e.target);
  }
  return false;
}

/** Verifica se a conexão é permitida. Retorna o motivo da recusa ou `null`. */
export function connectionProblem(conn: ConnectionLike, nodes: readonly StudioNode[], edges: readonly StudioEdge[]): string | null {
  const source = nodes.find((n) => n.id === conn.source);
  const target = nodes.find((n) => n.id === conn.target);
  if (!source || !target) return 'Nó inexistente.';
  if (source.id === target.id) return 'Um nó não pode se conectar a si mesmo.';
  if (source.data.nodeType === 'output') return 'O nó de saída não pode ter conexões de saída.';
  if (target.data.nodeType === 'task_input') return 'A entrada da tarefa não pode receber conexões.';
  const handle = conn.sourceHandle ?? null;
  if (source.data.nodeType === 'condition' && handle !== 'true' && handle !== 'false') return 'Use a saída “sim” ou “não” da condição.';
  if (edges.some((e) => e.source === conn.source && e.target === conn.target && (e.sourceHandle ?? null) === handle)) return 'Esta conexão já existe.';
  if (reaches(target.id, source.id, edges)) return 'A conexão criaria um ciclo.';
  return null;
}

export function edgeIdFor(conn: ConnectionLike, edges: readonly StudioEdge[]): string {
  const base = `e_${conn.source}_${conn.sourceHandle ?? 'out'}_${conn.target}`;
  const ids = new Set(edges.map((e) => e.id));
  if (!ids.has(base)) return base;
  for (let i = 2; ; i++) if (!ids.has(`${base}_${i}`)) return `${base}_${i}`;
}

/** Grafo inicial de um workflow novo: entrada → saída. */
export function starterGraph(): WorkflowGraph {
  return {
    schemaVersion: 1,
    nodes: [
      { id: 'task_input_1', type: 'task_input', label: NODE_META.task_input.label, position: { x: 0, y: 120 }, config: defaultConfig('task_input') },
      { id: 'output_1', type: 'output', label: NODE_META.output.label, position: { x: 520, y: 120 }, config: defaultConfig('output') },
    ],
    edges: [],
    settings: { maxParallel: 4 },
  };
}
