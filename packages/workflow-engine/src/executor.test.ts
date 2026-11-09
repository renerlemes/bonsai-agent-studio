import { describe, expect, it } from 'vitest';
import { NodeExecutionError, WorkflowExecutor, type ExecutionInput, type HostHandlers, type NodeSnapshot } from './executor';
import { MemoryRunStore } from './memory-store';
import { edge, graph, node } from './test-helpers';
import type { WorkflowGraph } from '@agent-studio/contracts';

const input: ExecutionInput = {
  task: { id: 't1', title: 'Implementar login', description: 'desc', acceptanceCriteria: '', labels: ['bug'] },
  project: { id: 'p1', name: 'Demo', path: '/tmp/demo' },
};

function setup(g: WorkflowGraph, handlers: HostHandlers, extra: Partial<ConstructorParameters<typeof WorkflowExecutor>[0]> = {}) {
  const store = new MemoryRunStore();
  const delays: number[] = [];
  const executor = new WorkflowExecutor({
    runId: 'r1',
    graph: g,
    input,
    store,
    handlers,
    sleep: async (ms) => {
      delays.push(ms);
    },
    ...extra,
  });
  return { store, executor, delays };
}

const tick = () => new Promise((r) => setTimeout(r, 5));

describe('WorkflowExecutor', () => {
  it('executa um workflow linear e coleta saídas', async () => {
    const g = graph([node('in', 'task_input'), node('a', 'agent', { agentId: 'x', prompt: 'p' }), node('out', 'output')], [edge('in', 'a'), edge('a', 'out')]);
    const { store, executor } = setup(g, { agent: async (ctx) => ({ output: { text: `feito: ${ctx.input.task.title}` }, exitCode: 0 }) });
    expect(await executor.start()).toBe('SUCCEEDED');
    expect(store.runStatuses).toEqual(['STARTING', 'RUNNING', 'SUCCEEDED']);
    expect(store.latest('out')?.output).toEqual({ results: { a: { text: 'feito: Implementar login' } } });
    expect(store.events.some((e) => e.type === 'run.completed')).toBe(true);
  });

  it('executa nós independentes em paralelo respeitando maxParallel', async () => {
    const build = (maxParallel: number) =>
      graph(
        [node('in', 'task_input'), node('a', 'agent', { agentId: 'x' }), node('b', 'agent', { agentId: 'x' }), node('c', 'agent', { agentId: 'x' }), node('out', 'output')],
        [edge('in', 'a'), edge('in', 'b'), edge('in', 'c'), edge('a', 'out'), edge('b', 'out'), edge('c', 'out')],
        maxParallel,
      );
    for (const [maxParallel, expected] of [
      [4, 3],
      [1, 1],
    ] as const) {
      let active = 0;
      let peak = 0;
      const { executor, store } = setup(build(maxParallel), {
        agent: async () => {
          active++;
          peak = Math.max(peak, active);
          await tick();
          active--;
          return { output: {} };
        },
      });
      expect(await executor.start()).toBe('SUCCEEDED');
      expect(peak).toBe(expected);
      expect(store.latest('out')?.status).toBe('SUCCEEDED');
    }
  });

  it('segue apenas o ramo verdadeiro de uma condição', async () => {
    const g = graph(
      [
        node('in', 'task_input'),
        node('cond', 'condition', { left: 'task.labels', operator: 'contains', right: 'bug' }),
        node('fix', 'agent', { agentId: 'x' }),
        node('feat', 'agent', { agentId: 'x' }),
        node('out', 'output'),
      ],
      [edge('in', 'cond'), edge('cond', 'fix', 'true'), edge('cond', 'feat', 'false'), edge('fix', 'out'), edge('feat', 'out')],
    );
    const ran: string[] = [];
    const { executor, store } = setup(g, { agent: async (ctx) => (ran.push(ctx.node.id), { output: {} }) });
    expect(await executor.start()).toBe('SUCCEEDED');
    expect(ran).toEqual(['fix']);
    expect(store.latest('feat')?.status).toBe('SKIPPED');
    expect(store.latest('out')?.status).toBe('SUCCEEDED');
  });

  it('faz retries com backoff exponencial', async () => {
    const g = graph(
      [node('in', 'task_input'), node('a', 'command', { executable: 'git', retry: { maxRetries: 3, backoffMs: 100 } }), node('out', 'output')],
      [edge('in', 'a'), edge('a', 'out')],
    );
    let calls = 0;
    const { executor, store, delays } = setup(g, {
      command: async () => {
        calls++;
        if (calls < 3) throw new NodeExecutionError('falhou', { exitCode: 1 });
        return { output: { ok: true }, exitCode: 0 };
      },
    });
    expect(await executor.start()).toBe('SUCCEEDED');
    expect(calls).toBe(3);
    expect(delays).toEqual([100, 200]);
    expect(store.nodes.get('a')?.map((s) => s.status)).toEqual(['FAILED', 'FAILED', 'SUCCEEDED']);
  });

  it('falha a execução e pula dependentes quando um nó falha sem retry', async () => {
    const g = graph(
      [node('in', 'task_input'), node('a', 'command', { executable: 'git' }), node('b', 'agent', { agentId: 'x' }), node('out', 'output')],
      [edge('in', 'a'), edge('a', 'b'), edge('b', 'out')],
    );
    const { executor, store } = setup(g, {
      command: async () => {
        throw new NodeExecutionError('exit 2', { exitCode: 2, retryable: false });
      },
      agent: async () => ({ output: {} }),
    });
    expect(await executor.start()).toBe('FAILED');
    expect(store.latest('a')).toMatchObject({ status: 'FAILED', exitCode: 2 });
    expect(store.latest('b')?.status).toBe('SKIPPED');
    expect(store.latest('out')?.status).toBe('SKIPPED');
  });

  it('não repete erros não-retentáveis', async () => {
    const g = graph([node('in', 'task_input'), node('a', 'command', { executable: 'git', retry: { maxRetries: 3, backoffMs: 1 } }), node('out', 'output')], [edge('in', 'a'), edge('a', 'out')]);
    let calls = 0;
    const { executor } = setup(g, {
      command: async () => {
        calls++;
        throw new NodeExecutionError('permissão negada', { retryable: false });
      },
    });
    expect(await executor.start()).toBe('FAILED');
    expect(calls).toBe(1);
  });

  it('aplica timeout por nó', async () => {
    const g = graph([node('in', 'task_input'), node('a', 'command', { executable: 'git', timeoutMs: 1000 }), node('out', 'output')], [edge('in', 'a'), edge('a', 'out')]);
    let aborted = false;
    const { executor, store } = setup(g, {
      command: (ctx) =>
        new Promise((_, reject) => {
          ctx.signal.addEventListener('abort', () => {
            aborted = true;
            reject(new Error('abortado'));
          });
        }),
    });
    expect(await executor.start()).toBe('FAILED');
    expect(aborted).toBe(true);
    expect(store.latest('a')?.status).toBe('TIMED_OUT');
  });

  it('cancela a execução em andamento', async () => {
    const g = graph([node('in', 'task_input'), node('a', 'agent', { agentId: 'x' }), node('out', 'output')], [edge('in', 'a'), edge('a', 'out')]);
    let started!: () => void;
    const startedP = new Promise<void>((r) => (started = r));
    const { executor, store } = setup(g, {
      agent: (ctx) =>
        new Promise((_, reject) => {
          started();
          ctx.signal.addEventListener('abort', () => reject(new Error('cancelado')));
        }),
    });
    const done = executor.start();
    await startedP;
    executor.cancel();
    expect(await done).toBe('CANCELLED');
    expect(store.latest('a')?.status).toBe('CANCELLED');
    expect(store.latest('out')?.status).toBe('CANCELLED');
  });

  it('pausa para aprovação humana e continua após aprovar', async () => {
    const g = graph([node('in', 'task_input'), node('ok', 'approval', { message: 'Aprovar?' }), node('out', 'output')], [edge('in', 'ok'), edge('ok', 'out')]);
    const { executor, store } = setup(g, {});
    const done = executor.start();
    while (executor.pendingApprovalIds().length === 0) await tick();
    expect(executor.status).toBe('WAITING_APPROVAL');
    const [id] = executor.pendingApprovalIds();
    expect(executor.resolveApproval(id!, 'approved', 'ok')).toBe(true);
    expect(await done).toBe('SUCCEEDED');
    expect(store.approvals.get(id!)?.status).toBe('approved');
    expect(store.runStatuses).toEqual(['STARTING', 'RUNNING', 'WAITING_APPROVAL', 'RUNNING', 'SUCCEEDED']);
  });

  it('não estoura o tempo enquanto aguarda aprovação', async () => {
    const g = graph([node('in', 'task_input'), node('a', 'command', { executable: 'git', timeoutMs: 1000 }), node('out', 'output')], [edge('in', 'a'), edge('a', 'out')]);
    const { executor } = setup(g, {
      command: async (ctx) => {
        const decision = await ctx.requestApproval({ message: 'seguir?' });
        if (!decision.approved) throw new NodeExecutionError('rejeitada', { retryable: false });
        return { output: {} };
      },
    });
    const done = executor.start();
    while (executor.pendingApprovalIds().length === 0) await tick();
    await new Promise((r) => setTimeout(r, 1200));
    expect(executor.status).toBe('WAITING_APPROVAL');
    expect(executor.resolveApproval(executor.pendingApprovalIds()[0]!, 'approved', null)).toBe(true);
    expect(await done).toBe('SUCCEEDED');
  });

  it('falha quando a aprovação é rejeitada', async () => {
    const g = graph([node('in', 'task_input'), node('ok', 'approval'), node('out', 'output')], [edge('in', 'ok'), edge('ok', 'out')]);
    const { executor, store } = setup(g, {});
    const done = executor.start();
    while (executor.pendingApprovalIds().length === 0) await tick();
    executor.resolveApproval(executor.pendingApprovalIds()[0]!, 'rejected', 'não');
    expect(await done).toBe('FAILED');
    expect(store.latest('ok')?.error).toContain('rejeitada');
  });

  it('valida campos obrigatórios da tarefa', async () => {
    const g = graph([node('in', 'task_input', { requiredFields: ['title', 'acceptanceCriteria'] }), node('out', 'output')], [edge('in', 'out')]);
    const { executor, store } = setup(g, {});
    expect(await executor.start()).toBe('FAILED');
    expect(store.latest('in')?.error).toContain('acceptanceCriteria');
  });

  describe('retomada após reinicialização', () => {
    const snap = (status: NodeSnapshot['status'], attempt = 1, output: Record<string, unknown> | null = null): NodeSnapshot => ({
      status,
      attempt,
      output,
      error: null,
      exitCode: null,
      startedAt: null,
      finishedAt: null,
    });

    it('marca como falho um agente interrompido com política "fail"', async () => {
      const g = graph([node('in', 'task_input'), node('a', 'agent', { agentId: 'x' }), node('out', 'output')], [edge('in', 'a'), edge('a', 'out')]);
      let calls = 0;
      const { executor, store } = setup(g, { agent: async () => (calls++, { output: {} }) }, {
        resume: { runStatus: 'RUNNING', nodes: { in: snap('SUCCEEDED', 1, { task: {} }), a: snap('RUNNING') }, pendingApprovals: {} },
      });
      expect(await executor.start()).toBe('FAILED');
      expect(calls).toBe(0);
      expect(store.latest('a')?.error).toContain('interrompida');
    });

    it('reexecuta nós idempotentes com política "rerun" e preserva os concluídos', async () => {
      const g = graph(
        [node('in', 'task_input'), node('a', 'command', { executable: 'git', onInterrupt: 'rerun' }), node('out', 'output')],
        [edge('in', 'a'), edge('a', 'out')],
      );
      const ran: string[] = [];
      const { executor, store } = setup(g, { command: async (ctx) => (ran.push(`${ctx.node.id}#${ctx.attempt}`), { output: {} }) }, {
        resume: { runStatus: 'RUNNING', nodes: { in: snap('SUCCEEDED', 1, { task: {} }), a: snap('RUNNING') }, pendingApprovals: {} },
      });
      expect(await executor.start()).toBe('SUCCEEDED');
      expect(ran).toEqual(['a#2']);
      expect(store.nodes.get('in')).toBeUndefined();
    });

    it('reaguarda a mesma aprovação pendente', async () => {
      const g = graph([node('in', 'task_input'), node('ok', 'approval'), node('out', 'output')], [edge('in', 'ok'), edge('ok', 'out')]);
      const { executor, store } = setup(g, {}, {
        resume: { runStatus: 'WAITING_APPROVAL', nodes: { in: snap('SUCCEEDED', 1, {}), ok: snap('WAITING_APPROVAL') }, pendingApprovals: { ok: 'approval-antiga' } },
      });
      const done = executor.start();
      while (executor.pendingApprovalIds().length === 0) await tick();
      expect(executor.pendingApprovalIds()).toEqual(['approval-antiga']);
      expect(store.approvals.size).toBe(0);
      executor.resolveApproval('approval-antiga', 'approved');
      expect(await done).toBe('SUCCEEDED');
    });
  });
});
