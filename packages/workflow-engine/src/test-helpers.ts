import type { NodeType, WorkflowEdge, WorkflowGraph, WorkflowNode } from '@bonsai-agent-studio/contracts';

export function node(id: string, type: NodeType, config: Record<string, unknown> = {}): WorkflowNode {
  return { id, type, label: id, position: { x: 0, y: 0 }, config };
}

export function edge(source: string, target: string, sourceHandle: 'true' | 'false' | null = null): WorkflowEdge {
  return { id: `${source}->${target}${sourceHandle ? `:${sourceHandle}` : ''}`, source, target, sourceHandle };
}

export function graph(nodes: WorkflowNode[], edges: WorkflowEdge[], maxParallel = 4): WorkflowGraph {
  return { schemaVersion: 1, nodes, edges, settings: { maxParallel } };
}
