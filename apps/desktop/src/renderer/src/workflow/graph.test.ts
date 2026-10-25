import { describe, expect, it } from 'vitest';
import { WorkflowGraphSchema } from '@agent-studio/contracts';
import { validateWorkflow } from '@agent-studio/workflow-engine';
import { connectionProblem, createNode, edgeIdFor, fromFlow, nextNodeId, starterGraph, toFlow, toFlowEdge, type StudioEdge, type StudioNode } from './graph';

describe('editor de workflow — conversão e regras de conexão', () => {
  it('ida e volta grafo ↔ React Flow preserva o grafo', () => {
    const graph = starterGraph();
    const agent = { id: 'agent_1', type: 'agent' as const, label: 'Dev', position: { x: 260, y: 120 }, config: { agentId: 'a1', prompt: 'x' } };
    graph.nodes.push(agent);
    graph.edges.push({ id: 'e1', source: 'task_input_1', target: 'agent_1', sourceHandle: null }, { id: 'e2', source: 'agent_1', target: 'output_1', sourceHandle: null });
    const flow = toFlow(graph);
    const back = fromFlow(flow.nodes, flow.edges, graph.settings);
    expect(back).toEqual(graph);
    expect(WorkflowGraphSchema.parse(back)).toEqual(graph);
  });

  it('gera ids únicos e configuração padrão válida por tipo', () => {
    expect(nextNodeId('agent', new Set(['agent_1', 'agent_2']))).toBe('agent_3');
    const n = createNode('command', new Set(), { x: 1, y: 2 });
    expect(n.id).toBe('command_1');
    expect(n.data.config).toMatchObject({ executable: '', args: [], cwd: '.', successExitCodes: [0] });
  });

  it('recusa conexões inválidas e aceita as válidas', () => {
    const ids = new Set<string>();
    const mk = (t: Parameters<typeof createNode>[0]): StudioNode => {
      const n = createNode(t, ids, { x: 0, y: 0 });
      ids.add(n.id);
      return n;
    };
    const input = mk('task_input');
    const cond = mk('condition');
    const agent = mk('agent');
    const out = mk('output');
    const nodes = [input, cond, agent, out];
    const edges: StudioEdge[] = [toFlowEdge('e1', input.id, cond.id, null), toFlowEdge('e2', cond.id, agent.id, 'true')];

    expect(connectionProblem({ source: agent.id, target: agent.id, sourceHandle: null }, nodes, edges)).toMatch(/si mesmo/);
    expect(connectionProblem({ source: out.id, target: agent.id, sourceHandle: null }, nodes, edges)).toMatch(/saída/);
    expect(connectionProblem({ source: agent.id, target: input.id, sourceHandle: null }, nodes, edges)).toMatch(/entrada/);
    expect(connectionProblem({ source: cond.id, target: out.id, sourceHandle: null }, nodes, edges)).toMatch(/sim/);
    expect(connectionProblem({ source: cond.id, target: agent.id, sourceHandle: 'true' }, nodes, edges)).toMatch(/já existe/);
    expect(connectionProblem({ source: agent.id, target: cond.id, sourceHandle: null }, nodes, edges)).toMatch(/ciclo/);
    expect(connectionProblem({ source: cond.id, target: out.id, sourceHandle: 'false' }, nodes, edges)).toBeNull();
    expect(connectionProblem({ source: agent.id, target: out.id, sourceHandle: null }, nodes, edges)).toBeNull();
    expect(edgeIdFor({ source: cond.id, target: agent.id, sourceHandle: 'true' }, [toFlowEdge(`e_${cond.id}_true_${agent.id}`, cond.id, agent.id, 'true')])).toBe(
      `e_${cond.id}_true_${agent.id}_2`,
    );
  });

  it('grafo montado no editor passa pela validação do motor', () => {
    const ids = new Set<string>();
    const nodes: StudioNode[] = [];
    for (const t of ['task_input', 'condition', 'approval', 'output'] as const) {
      const n = createNode(t, ids, { x: 0, y: 0 });
      ids.add(n.id);
      nodes.push(n);
    }
    const [input, cond, approval, out] = nodes as [StudioNode, StudioNode, StudioNode, StudioNode];
    cond.data.config = { left: 'task.title', operator: 'exists', right: '' };
    const edges = [
      toFlowEdge('a', input.id, cond.id, null),
      toFlowEdge('b', cond.id, approval.id, 'true'),
      toFlowEdge('c', cond.id, out.id, 'false'),
      toFlowEdge('d', approval.id, out.id, null),
    ];
    const result = validateWorkflow(fromFlow(nodes, edges, { maxParallel: 2 }));
    expect(result.issues.filter((i) => i.severity === 'error')).toEqual([]);
    expect(result.valid).toBe(true);

    const broken = validateWorkflow(fromFlow(nodes, edges.slice(0, 2), { maxParallel: 2 }));
    expect(broken.valid).toBe(false);
  });
});
