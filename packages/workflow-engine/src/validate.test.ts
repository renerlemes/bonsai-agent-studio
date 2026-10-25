import { describe, expect, it } from 'vitest';
import { executableBaseName, findCycle, topologicalOrder, validateWorkflow } from './validate';
import { edge, graph, node } from './test-helpers';
import { evaluateCondition, getPath, renderTemplate } from './context';
import { InvalidTransitionError, StateMachine } from './state-machine';
import { RUN_TRANSITIONS } from '@agent-studio/contracts';

const codes = (r: ReturnType<typeof validateWorkflow>) => r.issues.map((i) => i.code);

describe('validateWorkflow', () => {
  it('aceita um workflow linear válido', () => {
    const g = graph(
      [node('in', 'task_input'), node('a', 'agent', { agentId: 'ag1' }), node('out', 'output')],
      [edge('in', 'a'), edge('a', 'out')],
    );
    const r = validateWorkflow(g, { agentIds: new Set(['ag1']) });
    expect(r.issues).toEqual([]);
    expect(r.valid).toBe(true);
  });

  it('detecta ciclos', () => {
    const g = graph(
      [node('in', 'task_input'), node('a', 'command', { executable: 'git' }), node('b', 'command', { executable: 'git' }), node('out', 'output')],
      [edge('in', 'a'), edge('a', 'b'), edge('b', 'a'), edge('b', 'out')],
    );
    const r = validateWorkflow(g);
    expect(r.valid).toBe(false);
    expect(codes(r)).toContain('cycle');
    expect(findCycle(g)).toEqual(['a', 'b', 'a']);
    expect(topologicalOrder(g)).toBeNull();
  });

  it('detecta referências inexistentes, self-loop e IDs duplicados', () => {
    const g = graph(
      [node('in', 'task_input'), node('in', 'output'), node('out', 'output')],
      [edge('in', 'ghost'), edge('out', 'out')],
    );
    const r = validateWorkflow(g);
    expect(codes(r)).toEqual(expect.arrayContaining(['duplicate_node', 'missing_target', 'self_loop', 'output_has_outgoing']));
  });

  it('exige entrada única e saída', () => {
    expect(codes(validateWorkflow(graph([node('a', 'output')], [])))).toContain('no_input');
    expect(codes(validateWorkflow(graph([node('a', 'task_input')], [])))).toContain('no_output');
    expect(codes(validateWorkflow(graph([node('a', 'task_input'), node('b', 'task_input'), node('o', 'output')], [])))).toContain('multiple_inputs');
    expect(codes(validateWorkflow(graph([], [])))).toContain('empty');
  });

  it('valida ramos de condição', () => {
    const g = graph(
      [node('in', 'task_input'), node('c', 'condition', { left: 'task.title', operator: 'exists' }), node('out', 'output')],
      [edge('in', 'c'), edge('c', 'out'), edge('in', 'out', 'true')],
    );
    expect(codes(validateWorkflow(g))).toEqual(expect.arrayContaining(['condition_handle', 'unexpected_handle']));
  });

  it('valida agentes, executáveis e configurações', () => {
    const g = graph(
      [
        node('in', 'task_input'),
        node('a', 'agent', { agentId: 'missing' }),
        node('b', 'agent', {}),
        node('c', 'command', { executable: 'rm -rf /' }),
        node('d', 'command', { executable: 'curl' }),
        node('e', 'command', { executable: 'git', cwd: '../fora' }),
        node('f', 'command', { executable: 'git', timeoutMs: 'x' }),
        node('out', 'output'),
      ],
      [edge('in', 'a'), edge('in', 'b'), edge('in', 'c'), edge('in', 'd'), edge('in', 'e'), edge('in', 'f'), edge('a', 'out')],
    );
    const r = validateWorkflow(g, { agentIds: new Set(['ag1']), allowedExecutables: ['git'] });
    expect(codes(r)).toEqual(
      expect.arrayContaining(['agent_not_found', 'agent_missing', 'executable_invalid', 'executable_not_allowed', 'cwd_escape', 'invalid_config']),
    );
  });

  it('avisa sobre nós inalcançáveis sem invalidar', () => {
    const g = graph([node('in', 'task_input'), node('out', 'output'), node('x', 'command', { executable: 'git' })], [edge('in', 'out')]);
    const r = validateWorkflow(g);
    expect(r.valid).toBe(true);
    expect(r.issues.find((i) => i.code === 'unreachable')?.nodeId).toBe('x');
  });

  it('rejeita documentos fora do schema', () => {
    const r = validateWorkflow({ schemaVersion: 2, nodes: [], edges: [] });
    expect(r.valid).toBe(false);
    expect(codes(r)).toContain('schema');
  });

  it('normaliza nomes de executáveis', () => {
    expect(executableBaseName('C:\\Program Files\\Git\\bin\\git.exe')).toBe('git');
    expect(executableBaseName('pnpm.cmd')).toBe('pnpm');
  });
});

describe('contexto, templates e condições', () => {
  const ctx = { task: { title: 'Corrigir bug', labels: ['bug', 'p1'] }, nodes: { build: { output: { exitCode: 0, text: 'ok' } } } };

  it('lê caminhos sem acessar protótipos', () => {
    expect(getPath(ctx, 'nodes.build.output.exitCode')).toBe(0);
    expect(getPath(ctx, 'task.labels.length')).toBe(2);
    expect(getPath(ctx, 'task.__proto__')).toBeUndefined();
    expect(getPath(ctx, 'task.toString')).toBeUndefined();
  });

  it('renderiza templates', () => {
    expect(renderTemplate('Tarefa: {{ task.title }} / {{nodes.build.output.text}} / {{missing}}', ctx)).toBe('Tarefa: Corrigir bug / ok / ');
  });

  it('avalia operadores', () => {
    expect(evaluateCondition({ left: 'nodes.build.output.exitCode', operator: 'eq', right: '0' }, ctx)).toBe(true);
    expect(evaluateCondition({ left: 'task.labels', operator: 'contains', right: 'bug' }, ctx)).toBe(true);
    expect(evaluateCondition({ left: 'task.labels', operator: 'not_contains', right: 'feature' }, ctx)).toBe(true);
    expect(evaluateCondition({ left: 'task.missing', operator: 'exists', right: null }, ctx)).toBe(false);
    expect(evaluateCondition({ left: 'nodes.build.output.exitCode', operator: 'lt', right: 1 }, ctx)).toBe(true);
    expect(evaluateCondition({ left: 'task.title', operator: 'neq', right: 'x' }, ctx)).toBe(true);
  });
});

describe('StateMachine', () => {
  it('aceita transições válidas e rejeita inválidas', () => {
    const m = new StateMachine(RUN_TRANSITIONS, 'PENDING');
    m.transition('STARTING');
    m.transition('RUNNING');
    m.transition('WAITING_APPROVAL');
    m.transition('RUNNING');
    m.transition('SUCCEEDED');
    expect(m.isTerminal()).toBe(true);
    expect(() => m.transition('RUNNING')).toThrow(InvalidTransitionError);
    expect(() => new StateMachine(RUN_TRANSITIONS, 'PENDING').transition('SUCCEEDED')).toThrow(InvalidTransitionError);
  });
});
