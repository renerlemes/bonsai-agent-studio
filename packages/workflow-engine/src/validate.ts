import {
  NODE_CONFIG_SCHEMAS,
  WorkflowGraphSchema,
  type NodeConfigByType,
  type NodeType,
  type ValidationIssue,
  type ValidationResult,
  type WorkflowGraph,
  type WorkflowNode,
} from '@bonsai-agent-studio/contracts';

export interface ValidationContext {
  /** IDs de agentes existentes; se informado, nós `agent` precisam referenciar um deles. */
  agentIds?: ReadonlySet<string>;
  /** Executáveis permitidos; se informado, nós `command` são verificados. */
  allowedExecutables?: readonly string[];
  allowCommandNodes?: boolean;
}

export function parseNodeConfig<T extends NodeType>(type: T, config: unknown): NodeConfigByType[T] {
  return NODE_CONFIG_SCHEMAS[type].parse(config ?? {}) as NodeConfigByType[T];
}

export function executableBaseName(executable: string): string {
  const base = executable.split(/[\\/]/).pop() ?? executable;
  return base.replace(/\.(exe|cmd|bat|com)$/i, '').toLowerCase();
}

/** Ordenação topológica (Kahn). Retorna `null` se houver ciclo. */
export function topologicalOrder(graph: Pick<WorkflowGraph, 'nodes' | 'edges'>): string[] | null {
  const indegree = new Map<string, number>();
  const adjacency = new Map<string, string[]>();
  for (const n of graph.nodes) {
    indegree.set(n.id, 0);
    adjacency.set(n.id, []);
  }
  for (const e of graph.edges) {
    if (!indegree.has(e.source) || !indegree.has(e.target)) continue;
    adjacency.get(e.source)!.push(e.target);
    indegree.set(e.target, (indegree.get(e.target) ?? 0) + 1);
  }
  const queue = graph.nodes.filter((n) => indegree.get(n.id) === 0).map((n) => n.id);
  const order: string[] = [];
  while (queue.length > 0) {
    const id = queue.shift()!;
    order.push(id);
    for (const next of adjacency.get(id) ?? []) {
      const d = (indegree.get(next) ?? 0) - 1;
      indegree.set(next, d);
      if (d === 0) queue.push(next);
    }
  }
  return order.length === graph.nodes.length ? order : null;
}

/** Encontra um ciclo (lista de IDs) para mensagens de erro. */
export function findCycle(graph: Pick<WorkflowGraph, 'nodes' | 'edges'>): string[] | null {
  const adjacency = new Map<string, string[]>();
  for (const n of graph.nodes) adjacency.set(n.id, []);
  for (const e of graph.edges) adjacency.get(e.source)?.push(e.target);
  const color = new Map<string, 0 | 1 | 2>();
  const stack: string[] = [];
  const visit = (id: string): string[] | null => {
    color.set(id, 1);
    stack.push(id);
    for (const next of adjacency.get(id) ?? []) {
      const c = color.get(next) ?? 0;
      if (c === 1) return [...stack.slice(stack.indexOf(next)), next];
      if (c === 0) {
        const found = visit(next);
        if (found) return found;
      }
    }
    stack.pop();
    color.set(id, 2);
    return null;
  };
  for (const n of graph.nodes) {
    if ((color.get(n.id) ?? 0) === 0) {
      const found = visit(n.id);
      if (found) return found;
    }
  }
  return null;
}

export function validateWorkflow(input: unknown, ctx: ValidationContext = {}): ValidationResult {
  const issues: ValidationIssue[] = [];
  const parsed = WorkflowGraphSchema.safeParse(input);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      issues.push({ severity: 'error', code: 'schema', message: `${issue.path.join('.') || 'workflow'}: ${issue.message}` });
    }
    return { valid: false, issues };
  }
  const graph = parsed.data;
  const nodesById = new Map<string, WorkflowNode>();

  if (graph.nodes.length === 0) {
    issues.push({ severity: 'error', code: 'empty', message: 'O workflow não possui nós.' });
  }

  for (const node of graph.nodes) {
    if (nodesById.has(node.id)) {
      issues.push({ severity: 'error', code: 'duplicate_node', message: `ID de nó duplicado: ${node.id}`, nodeId: node.id });
      continue;
    }
    nodesById.set(node.id, node);
    const cfg = NODE_CONFIG_SCHEMAS[node.type].safeParse(node.config ?? {});
    if (!cfg.success) {
      for (const issue of cfg.error.issues) {
        issues.push({
          severity: 'error',
          code: 'invalid_config',
          message: `Configuração inválida em "${node.label || node.id}" (${issue.path.join('.')}): ${issue.message}`,
          nodeId: node.id,
        });
      }
      continue;
    }
    validateNodeSemantics(node, cfg.data, ctx, issues);
  }

  const edgeKeys = new Set<string>();
  const edgeIds = new Set<string>();
  for (const edge of graph.edges) {
    if (edgeIds.has(edge.id)) {
      issues.push({ severity: 'error', code: 'duplicate_edge_id', message: `ID de conexão duplicado: ${edge.id}`, edgeId: edge.id });
    }
    edgeIds.add(edge.id);
    const source = nodesById.get(edge.source);
    const target = nodesById.get(edge.target);
    if (!source) {
      issues.push({ severity: 'error', code: 'missing_source', message: `Conexão ${edge.id} referencia origem inexistente: ${edge.source}`, edgeId: edge.id });
    }
    if (!target) {
      issues.push({ severity: 'error', code: 'missing_target', message: `Conexão ${edge.id} referencia destino inexistente: ${edge.target}`, edgeId: edge.id });
    }
    if (edge.source === edge.target) {
      issues.push({ severity: 'error', code: 'self_loop', message: `O nó ${edge.source} está conectado a si mesmo.`, edgeId: edge.id, nodeId: edge.source });
    }
    const key = `${edge.source}->${edge.target}:${edge.sourceHandle ?? ''}`;
    if (edgeKeys.has(key)) {
      issues.push({ severity: 'warning', code: 'duplicate_edge', message: `Conexão duplicada entre ${edge.source} e ${edge.target}.`, edgeId: edge.id });
    }
    edgeKeys.add(key);
    if (source?.type === 'condition' && edge.sourceHandle === null) {
      issues.push({ severity: 'error', code: 'condition_handle', message: `Conexões que saem da condição "${source.label || source.id}" precisam indicar o ramo verdadeiro ou falso.`, edgeId: edge.id, nodeId: source.id });
    }
    if (source && source.type !== 'condition' && edge.sourceHandle !== null) {
      issues.push({ severity: 'error', code: 'unexpected_handle', message: `Apenas condições possuem ramos verdadeiro/falso (conexão ${edge.id}).`, edgeId: edge.id });
    }
    if (target?.type === 'task_input') {
      issues.push({ severity: 'error', code: 'input_has_incoming', message: 'O nó de entrada de tarefa não pode ter dependências.', edgeId: edge.id, nodeId: target.id });
    }
    if (source?.type === 'output') {
      issues.push({ severity: 'error', code: 'output_has_outgoing', message: 'O nó de saída não pode ter conexões de saída.', edgeId: edge.id, nodeId: source.id });
    }
  }

  const inputs = graph.nodes.filter((n) => n.type === 'task_input');
  const outputs = graph.nodes.filter((n) => n.type === 'output');
  if (graph.nodes.length > 0 && inputs.length === 0) {
    issues.push({ severity: 'error', code: 'no_input', message: 'O workflow precisa de um nó de entrada de tarefa.' });
  }
  if (inputs.length > 1) {
    issues.push({ severity: 'error', code: 'multiple_inputs', message: 'O workflow deve ter apenas um nó de entrada de tarefa.' });
  }
  if (graph.nodes.length > 0 && outputs.length === 0) {
    issues.push({ severity: 'error', code: 'no_output', message: 'O workflow precisa de pelo menos um nó de saída.' });
  }

  const validEdges = graph.edges.filter((e) => nodesById.has(e.source) && nodesById.has(e.target));
  const cycle = findCycle({ nodes: [...nodesById.values()], edges: validEdges });
  if (cycle) {
    issues.push({ severity: 'error', code: 'cycle', message: `Ciclo detectado: ${cycle.join(' → ')}`, nodeId: cycle[0] });
  }

  for (const node of nodesById.values()) {
    if (node.type === 'condition') {
      const handles = new Set(validEdges.filter((e) => e.source === node.id).map((e) => e.sourceHandle));
      if (!handles.has('true') && !handles.has('false')) {
        issues.push({ severity: 'warning', code: 'condition_no_branches', message: `A condição "${node.label || node.id}" não possui ramos conectados.`, nodeId: node.id });
      }
    }
  }

  // Alcançabilidade a partir da entrada.
  const entry = inputs[0];
  if (entry && !cycle) {
    const reachable = new Set<string>([entry.id]);
    const queue = [entry.id];
    while (queue.length) {
      const id = queue.shift()!;
      for (const e of validEdges) {
        if (e.source === id && !reachable.has(e.target)) {
          reachable.add(e.target);
          queue.push(e.target);
        }
      }
    }
    for (const node of nodesById.values()) {
      if (!reachable.has(node.id)) {
        issues.push({ severity: 'warning', code: 'unreachable', message: `O nó "${node.label || node.id}" não é alcançável a partir da entrada.`, nodeId: node.id });
      }
    }
    if (outputs.length > 0 && !outputs.some((o) => reachable.has(o.id))) {
      issues.push({ severity: 'error', code: 'output_unreachable', message: 'Nenhum nó de saída é alcançável a partir da entrada.' });
    }
  }

  return { valid: !issues.some((i) => i.severity === 'error'), issues };
}

function validateNodeSemantics(node: WorkflowNode, config: unknown, ctx: ValidationContext, issues: ValidationIssue[]): void {
  const label = node.label || node.id;
  if (node.type === 'agent') {
    const cfg = config as NodeConfigByType['agent'];
    if (!cfg.agentId) {
      issues.push({ severity: 'error', code: 'agent_missing', message: `Selecione um agente para "${label}".`, nodeId: node.id });
    } else if (ctx.agentIds && !ctx.agentIds.has(cfg.agentId)) {
      issues.push({ severity: 'error', code: 'agent_not_found', message: `O agente referenciado em "${label}" não existe.`, nodeId: node.id });
    }
    if (!cfg.prompt.trim()) {
      issues.push({ severity: 'error', code: 'prompt_empty', message: `O prompt de "${label}" está vazio.`, nodeId: node.id });
    }
  }
  if (node.type === 'command') {
    const cfg = config as NodeConfigByType['command'];
    if (ctx.allowCommandNodes === false) {
      issues.push({ severity: 'error', code: 'command_disabled', message: `Nós de comando estão desabilitados pela política de segurança ("${label}").`, nodeId: node.id });
    }
    if (!cfg.executable.trim()) {
      issues.push({ severity: 'error', code: 'executable_missing', message: `Informe o executável de "${label}".`, nodeId: node.id });
    } else if (/[\s|&;<>]/.test(cfg.executable.trim()) && !/^[A-Za-z]:\\/.test(cfg.executable)) {
      issues.push({ severity: 'error', code: 'executable_invalid', message: `"${label}": informe apenas o executável; argumentos vão no campo de argumentos.`, nodeId: node.id });
    } else if (ctx.allowedExecutables && !ctx.allowedExecutables.map((e) => e.toLowerCase()).includes(executableBaseName(cfg.executable))) {
      issues.push({ severity: 'error', code: 'executable_not_allowed', message: `O executável "${cfg.executable}" não está na lista de permitidos.`, nodeId: node.id });
    }
    if (cfg.cwd.includes('..')) {
      issues.push({ severity: 'error', code: 'cwd_escape', message: `"${label}": o diretório de trabalho não pode sair da raiz do projeto.`, nodeId: node.id });
    }
  }
  if (node.type === 'condition') {
    const cfg = config as NodeConfigByType['condition'];
    if (!cfg.left.trim()) {
      issues.push({ severity: 'error', code: 'condition_left', message: `Informe o valor a ser avaliado em "${label}".`, nodeId: node.id });
    }
  }
}
