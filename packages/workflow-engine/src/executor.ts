import {
  NODE_TRANSITIONS,
  RUN_TRANSITIONS,
  TERMINAL_NODE_STATUSES,
  type Approval,
  type NodeStatus,
  type NodeType,
  type RunEventType,
  type RunStatus,
  type WorkflowEdge,
  type WorkflowGraph,
  type WorkflowNode,
} from '@bonsai-agent-studio/contracts';
import { evaluateCondition } from './context';
import { StateMachine } from './state-machine';
import { parseNodeConfig, topologicalOrder } from './validate';

export interface TaskContext {
  id: string | null;
  title: string;
  description: string;
  acceptanceCriteria: string;
  labels: string[];
  externalKey?: string | null;
  url?: string | null;
}

export interface ExecutionInput {
  task: TaskContext;
  project: { id: string; name: string; path: string };
}

export interface NodeSnapshot {
  status: NodeStatus;
  attempt: number;
  output: Record<string, unknown> | null;
  error: string | null;
  exitCode: number | null;
  startedAt: string | null;
  finishedAt: string | null;
}

/** Contexto visível para templates e condições. */
export interface ExecutionState {
  task: TaskContext;
  project: ExecutionInput['project'];
  nodes: Record<string, { status: NodeStatus; output: Record<string, unknown> | null; exitCode: number | null; error: string | null }>;
}

export interface ApprovalRequest {
  kind?: Approval['kind'];
  message: string;
  details?: Record<string, unknown>;
}

/** Persistência usada pelo executor. Implementações devem ser síncronas e duráveis (ex.: SQLite). */
export interface RunStore {
  setRunStatus(runId: string, status: RunStatus, patch: { error?: string | null; startedAt?: string; finishedAt?: string }): void;
  saveNode(runId: string, node: WorkflowNode, snapshot: NodeSnapshot): void;
  appendEvent(runId: string, nodeId: string | null, type: RunEventType, payload: Record<string, unknown>): void;
  createApproval(req: { runId: string; nodeId: string; kind: Approval['kind']; message: string; details: Record<string, unknown> }): string;
  resolveApproval(approvalId: string, decision: 'approved' | 'rejected', comment: string | null): void;
}

export class NodeExecutionError extends Error {
  readonly retryable: boolean;
  readonly exitCode: number | null;
  readonly output: Record<string, unknown> | null;
  constructor(message: string, opts: { retryable?: boolean; exitCode?: number | null; output?: Record<string, unknown> | null } = {}) {
    super(message);
    this.name = 'NodeExecutionError';
    this.retryable = opts.retryable ?? true;
    this.exitCode = opts.exitCode ?? null;
    this.output = opts.output ?? null;
  }
}

export interface NodeHandlerContext<T extends NodeType = NodeType> {
  runId: string;
  node: WorkflowNode;
  config: ReturnType<typeof parseNodeConfig<T>>;
  attempt: number;
  signal: AbortSignal;
  input: ExecutionInput;
  state: ExecutionState;
  emit(type: RunEventType, payload: Record<string, unknown>): void;
  requestApproval(req: ApprovalRequest): Promise<{ approved: boolean; comment: string | null }>;
  setWaiting(kind: 'input' | 'approval' | null): void;
}

export interface NodeResult {
  output: Record<string, unknown>;
  exitCode?: number | null;
}

export type NodeHandler<T extends NodeType = NodeType> = (ctx: NodeHandlerContext<T>) => Promise<NodeResult>;

export interface HostHandlers {
  agent?: NodeHandler<'agent'>;
  command?: NodeHandler<'command'>;
}

export interface ResumeState {
  runStatus: RunStatus;
  nodes: Record<string, NodeSnapshot>;
  /** nodeId -> approvalId pendente (nós de aprovação aguardando decisão). */
  pendingApprovals: Record<string, string>;
}

export interface ExecutorOptions {
  runId: string;
  graph: WorkflowGraph;
  input: ExecutionInput;
  store: RunStore;
  handlers: HostHandlers;
  resume?: ResumeState;
  now?: () => string;
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  /** Tempo máximo para um handler encerrar após cancelamento/timeout (padrão 10 s). */
  abortGraceMs?: number;
}

class TimeoutSignal extends Error {
  constructor() {
    super('timeout');
  }
}

const FAILURE_STATUSES: readonly NodeStatus[] = ['FAILED', 'TIMED_OUT', 'CANCELLED'];

interface NodeRuntime {
  node: WorkflowNode;
  machine: StateMachine<NodeStatus>;
  snapshot: NodeSnapshot;
  resumeApprovalId: string | null;
}

export function defaultSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Executa um workflow DAG: nós independentes em paralelo (limitado por maxParallel),
 * retries com backoff exponencial, timeout por nó, cancelamento, aprovação humana e retomada.
 */
export class WorkflowExecutor {
  private readonly runMachine: StateMachine<RunStatus>;
  private readonly nodes = new Map<string, NodeRuntime>();
  private readonly order: string[];
  private readonly incoming = new Map<string, WorkflowEdge[]>();
  private readonly inFlight = new Set<string>();
  private readonly approvalWaiters = new Map<string, (d: { approved: boolean; comment: string | null }) => void>();
  private readonly attemptTimeouts = new Map<string, { handle: ReturnType<typeof setTimeout> | null; startedAt: number; remainingMs: number; fire: () => void }>();
  private readonly abort = new AbortController();
  private readonly now: () => string;
  private readonly sleep: (ms: number, signal: AbortSignal) => Promise<void>;
  private failure: string | null = null;
  private finished = false;
  private resolveDone: ((s: RunStatus) => void) | null = null;
  private readonly done: Promise<RunStatus>;

  constructor(private readonly opts: ExecutorOptions) {
    this.now = opts.now ?? (() => new Date().toISOString());
    this.sleep = opts.sleep ?? defaultSleep;
    const order = topologicalOrder(opts.graph);
    if (!order) throw new Error('Workflow inválido: contém ciclo.');
    this.order = order;
    for (const e of opts.graph.edges) {
      const list = this.incoming.get(e.target) ?? [];
      list.push(e);
      this.incoming.set(e.target, list);
    }
    this.runMachine = new StateMachine(RUN_TRANSITIONS, opts.resume?.runStatus ?? 'PENDING', 'execução');
    for (const node of opts.graph.nodes) {
      this.nodes.set(node.id, this.initialRuntime(node));
    }
    this.done = new Promise((resolve) => (this.resolveDone = resolve));
  }

  get status(): RunStatus {
    return this.runMachine.state;
  }

  get signal(): AbortSignal {
    return this.abort.signal;
  }

  nodeSnapshot(nodeId: string): NodeSnapshot | undefined {
    return this.nodes.get(nodeId)?.snapshot;
  }

  /** Inicia (ou retoma) a execução. Resolve com o estado final. */
  start(): Promise<RunStatus> {
    const { runId, store } = this.opts;
    if (this.opts.resume) {
      store.appendEvent(runId, null, 'run.resumed', { from: this.runMachine.state });
      if (this.runMachine.state === 'PENDING') this.setRunStatus('STARTING');
      if (this.runMachine.state === 'STARTING') this.setRunStatus('RUNNING');
    } else {
      this.setRunStatus('STARTING', { startedAt: this.now() });
      this.setRunStatus('RUNNING');
    }
    for (const rt of this.nodes.values()) {
      if (FAILURE_STATUSES.includes(rt.snapshot.status) && !this.failure) {
        this.failure = `Nó "${rt.node.label || rt.node.id}": ${rt.snapshot.error ?? rt.snapshot.status}`;
      }
    }
    queueMicrotask(() => this.schedule());
    return this.done;
  }

  cancel(reason = 'Cancelado pelo usuário'): void {
    if (this.finished || this.abort.signal.aborted) return;
    this.opts.store.appendEvent(this.opts.runId, null, 'process.cancelled', { reason });
    this.abort.abort(new Error(reason));
    for (const [id, waiter] of this.approvalWaiters) {
      this.approvalWaiters.delete(id);
      waiter({ approved: false, comment: reason });
    }
    queueMicrotask(() => this.schedule());
  }

  /** Resolve uma aprovação pendente. Retorna false se a aprovação não pertence a esta execução. */
  resolveApproval(approvalId: string, decision: 'approved' | 'rejected', comment: string | null = null): boolean {
    const waiter = this.approvalWaiters.get(approvalId);
    if (!waiter) return false;
    this.approvalWaiters.delete(approvalId);
    this.opts.store.resolveApproval(approvalId, decision, comment);
    this.opts.store.appendEvent(this.opts.runId, null, 'approval.resolved', { approvalId, decision, comment });
    waiter({ approved: decision === 'approved', comment });
    return true;
  }

  pendingApprovalIds(): string[] {
    return [...this.approvalWaiters.keys()];
  }

  // -------------------------------------------------------------------------

  private initialRuntime(node: WorkflowNode): NodeRuntime {
    const fresh: NodeSnapshot = { status: 'PENDING', attempt: 1, output: null, error: null, exitCode: null, startedAt: null, finishedAt: null };
    const resume = this.opts.resume;
    const snap = resume?.nodes[node.id];
    if (!snap) {
      return { node, machine: new StateMachine(NODE_TRANSITIONS, 'PENDING', `nó ${node.id}`), snapshot: fresh, resumeApprovalId: null };
    }
    if (TERMINAL_NODE_STATUSES.includes(snap.status)) {
      return { node, machine: new StateMachine(NODE_TRANSITIONS, snap.status, `nó ${node.id}`), snapshot: { ...snap }, resumeApprovalId: null };
    }
    if (snap.status === 'PENDING') {
      return { node, machine: new StateMachine(NODE_TRANSITIONS, 'PENDING', `nó ${node.id}`), snapshot: { ...snap }, resumeApprovalId: null };
    }
    // Nó estava ativo quando o processo foi interrompido.
    const retry: NodeSnapshot = { ...fresh, attempt: snap.attempt + 1 };
    const pendingApproval = resume?.pendingApprovals[node.id] ?? null;
    if (node.type === 'task_input' || node.type === 'condition' || node.type === 'output' || node.type === 'approval') {
      return { node, machine: new StateMachine(NODE_TRANSITIONS, 'PENDING', `nó ${node.id}`), snapshot: retry, resumeApprovalId: node.type === 'approval' ? pendingApproval : null };
    }
    const cfg = node.type === 'agent' ? parseNodeConfig('agent', node.config) : parseNodeConfig('command', node.config);
    if (cfg.onInterrupt === 'rerun') {
      return { node, machine: new StateMachine(NODE_TRANSITIONS, 'PENDING', `nó ${node.id}`), snapshot: retry, resumeApprovalId: null };
    }
    const machine = new StateMachine(NODE_TRANSITIONS, snap.status, `nó ${node.id}`);
    machine.transition('FAILED');
    const failed: NodeSnapshot = {
      ...snap,
      status: 'FAILED',
      error: 'Execução interrompida (aplicativo encerrado). O nó não é marcado para reexecução automática; os efeitos parciais devem ser revisados.',
      finishedAt: this.now(),
    };
    this.opts.store.saveNode(this.opts.runId, node, failed);
    this.opts.store.appendEvent(this.opts.runId, node.id, 'node.status_changed', { status: 'FAILED', attempt: snap.attempt, error: failed.error });
    return { node, machine, snapshot: failed, resumeApprovalId: null };
  }

  private setRunStatus(to: RunStatus, patch: { error?: string | null; startedAt?: string; finishedAt?: string } = {}): void {
    const from = this.runMachine.transition(to);
    this.opts.store.setRunStatus(this.opts.runId, to, patch);
    this.opts.store.appendEvent(this.opts.runId, null, 'run.status_changed', { from, to });
  }

  private setNodeStatus(rt: NodeRuntime, to: NodeStatus, patch: Partial<NodeSnapshot> = {}): void {
    rt.machine.transition(to);
    rt.snapshot = { ...rt.snapshot, ...patch, status: to };
    this.opts.store.saveNode(this.opts.runId, rt.node, rt.snapshot);
    const payload: Record<string, unknown> = { status: to, attempt: rt.snapshot.attempt };
    if (rt.snapshot.error && FAILURE_STATUSES.includes(to)) payload.error = rt.snapshot.error;
    if (rt.snapshot.exitCode !== null) payload.exitCode = rt.snapshot.exitCode;
    this.opts.store.appendEvent(this.opts.runId, rt.node.id, 'node.status_changed', payload);
    this.syncRunStatus();
  }

  private syncRunStatus(): void {
    if (this.finished || this.runMachine.isTerminal()) return;
    const statuses = [...this.nodes.values()].map((n) => n.snapshot.status);
    let target: RunStatus = 'RUNNING';
    if (!statuses.some((s) => s === 'RUNNING' || s === 'STARTING')) {
      if (statuses.includes('WAITING_APPROVAL')) target = 'WAITING_APPROVAL';
      else if (statuses.includes('WAITING_INPUT')) target = 'WAITING_INPUT';
    }
    if (target !== this.runMachine.state && this.runMachine.canTransition(target)) this.setRunStatus(target);
  }

  private state(): ExecutionState {
    const nodes: ExecutionState['nodes'] = {};
    for (const [id, rt] of this.nodes) {
      nodes[id] = { status: rt.snapshot.status, output: rt.snapshot.output, exitCode: rt.snapshot.exitCode, error: rt.snapshot.error };
    }
    return { task: this.opts.input.task, project: this.opts.input.project, nodes };
  }

  private edgeActive(edge: WorkflowEdge): boolean {
    const src = this.nodes.get(edge.source);
    if (!src || src.snapshot.status !== 'SUCCEEDED') return false;
    if (edge.sourceHandle === null) return true;
    return String(src.snapshot.output?.result) === edge.sourceHandle;
  }

  private schedule(): void {
    if (this.finished) return;
    const cancelled = this.abort.signal.aborted;
    const maxParallel = this.opts.graph.settings.maxParallel;

    if (!cancelled && !this.failure) {
      let progressed = true;
      while (progressed) {
        progressed = false;
        for (const id of this.order) {
          const rt = this.nodes.get(id)!;
          if (rt.snapshot.status !== 'PENDING' || this.inFlight.has(id)) continue;
          const edges = this.incoming.get(id) ?? [];
          const sources = edges.map((e) => this.nodes.get(e.source)!);
          if (!sources.every((s) => TERMINAL_NODE_STATUSES.includes(s.snapshot.status))) continue;
          if (sources.some((s) => FAILURE_STATUSES.includes(s.snapshot.status))) {
            this.skip(rt, 'Dependência falhou');
            progressed = true;
            continue;
          }
          if (edges.length > 0 && !edges.some((e) => this.edgeActive(e))) {
            this.skip(rt, 'Ramo não selecionado ou dependências puladas');
            progressed = true;
            continue;
          }
          if (this.inFlight.size >= maxParallel) continue;
          this.inFlight.add(id);
          void this.runNode(rt);
        }
      }
    }

    if (this.inFlight.size > 0) return;

    const all = [...this.nodes.values()];
    if (cancelled) {
      for (const rt of all) if (rt.snapshot.status === 'PENDING') this.setNodeStatus(rt, 'CANCELLED', { finishedAt: this.now() });
      return this.finish('CANCELLED', 'Execução cancelada');
    }
    if (this.failure) {
      for (const rt of all) if (rt.snapshot.status === 'PENDING') this.skip(rt, 'Execução interrompida por falha anterior');
      return this.finish('FAILED', this.failure);
    }
    if (all.every((rt) => TERMINAL_NODE_STATUSES.includes(rt.snapshot.status))) {
      const outputOk = all.some((rt) => rt.node.type === 'output' && rt.snapshot.status === 'SUCCEEDED');
      return outputOk ? this.finish('SUCCEEDED', null) : this.finish('FAILED', 'Nenhum nó de saída foi alcançado com sucesso.');
    }
  }

  private skip(rt: NodeRuntime, reason: string): void {
    this.setNodeStatus(rt, 'SKIPPED', { error: null, finishedAt: this.now() });
    this.opts.store.appendEvent(this.opts.runId, rt.node.id, 'node.skipped', { reason });
  }

  private finish(status: RunStatus, error: string | null): void {
    if (this.finished) return;
    if (this.runMachine.state === 'WAITING_APPROVAL' || this.runMachine.state === 'WAITING_INPUT') {
      if (status === 'SUCCEEDED') this.setRunStatus('RUNNING');
    }
    this.setRunStatus(status, { error, finishedAt: this.now() });
    this.finished = true;
    const type: RunEventType = status === 'SUCCEEDED' ? 'run.completed' : status === 'CANCELLED' ? 'run.cancelled' : 'run.failed';
    this.opts.store.appendEvent(this.opts.runId, null, type, { status, error });
    this.resolveDone?.(status);
  }

  private retryPolicy(node: WorkflowNode): { maxRetries: number; backoffMs: number; timeoutMs: number | null } {
    if (node.type === 'agent') {
      const c = parseNodeConfig('agent', node.config);
      return { ...c.retry, timeoutMs: c.timeoutMs };
    }
    if (node.type === 'command') {
      const c = parseNodeConfig('command', node.config);
      return { ...c.retry, timeoutMs: c.timeoutMs };
    }
    return { maxRetries: 0, backoffMs: 0, timeoutMs: null };
  }

  private async runNode(rt: NodeRuntime): Promise<void> {
    const policy = this.retryPolicy(rt.node);
    try {
      for (;;) {
        const outcome = await this.runAttempt(rt, policy.timeoutMs);
        if (outcome === 'ok' || outcome === 'cancelled') return;
        const attemptsUsed = rt.snapshot.attempt;
        if (outcome.retryable && attemptsUsed <= policy.maxRetries && !this.abort.signal.aborted) {
          const delayMs = policy.backoffMs * 2 ** (attemptsUsed - 1);
          this.opts.store.appendEvent(this.opts.runId, rt.node.id, 'node.retry_scheduled', {
            attempt: attemptsUsed + 1,
            delayMs,
            error: rt.snapshot.error,
          });
          try {
            await this.sleep(delayMs, this.abort.signal);
          } catch {
            return;
          }
          rt.machine = new StateMachine(NODE_TRANSITIONS, 'PENDING', `nó ${rt.node.id}`);
          rt.snapshot = { status: 'PENDING', attempt: attemptsUsed + 1, output: null, error: null, exitCode: null, startedAt: null, finishedAt: null };
          this.opts.store.saveNode(this.opts.runId, rt.node, rt.snapshot);
          continue;
        }
        if (!this.failure) this.failure = `Nó "${rt.node.label || rt.node.id}": ${rt.snapshot.error ?? rt.snapshot.status}`;
        return;
      }
    } finally {
      this.inFlight.delete(rt.node.id);
      this.schedule();
    }
  }

  private async runAttempt(rt: NodeRuntime, timeoutMs: number | null): Promise<'ok' | 'cancelled' | { retryable: boolean }> {
    if (this.abort.signal.aborted) {
      this.setNodeStatus(rt, 'CANCELLED', { finishedAt: this.now() });
      return 'cancelled';
    }
    const attemptAbort = new AbortController();
    const onRunAbort = () => attemptAbort.abort(this.abort.signal.reason);
    this.abort.signal.addEventListener('abort', onRunAbort, { once: true });
    this.armAttemptTimeout(rt.node.id, timeoutMs, () => attemptAbort.abort(new TimeoutSignal()));

    this.setNodeStatus(rt, 'STARTING', { startedAt: this.now(), finishedAt: null, error: null });
    this.setNodeStatus(rt, 'RUNNING');

    const ctx = this.buildContext(rt, attemptAbort.signal);
    const abortPromise = new Promise<never>((_, reject) => {
      if (attemptAbort.signal.aborted) reject(attemptAbort.signal.reason);
      attemptAbort.signal.addEventListener('abort', () => reject(attemptAbort.signal.reason), { once: true });
    });
    abortPromise.catch(() => undefined);

    let handlerPromise: Promise<NodeResult> | null = null;
    try {
      handlerPromise = this.dispatch(rt, ctx);
      handlerPromise.catch(() => undefined);
      const result = await Promise.race([handlerPromise, abortPromise]);
      if (rt.machine.state === 'WAITING_APPROVAL' || rt.machine.state === 'WAITING_INPUT') this.setNodeStatus(rt, 'RUNNING');
      this.setNodeStatus(rt, 'SUCCEEDED', { output: result.output, exitCode: result.exitCode ?? null, finishedAt: this.now() });
      return 'ok';
    } catch (err) {
      if (attemptAbort.signal.aborted && handlerPromise) {
        // Aguarda o handler liberar recursos (ex.: encerrar o processo filho) antes de finalizar o nó.
        const grace = new Promise<void>((r) => {
          const timer: unknown = setTimeout(r, this.opts.abortGraceMs ?? 10_000);
          (timer as { unref?: () => void }).unref?.();
        });
        await Promise.race([handlerPromise.then(() => undefined, () => undefined), grace]);
      }
      if (attemptAbort.signal.aborted && attemptAbort.signal.reason instanceof TimeoutSignal) {
        this.setNodeStatus(rt, 'TIMED_OUT', { error: `Tempo limite excedido (${timeoutMs} ms)`, finishedAt: this.now() });
        return { retryable: true };
      }
      if (this.abort.signal.aborted) {
        this.setNodeStatus(rt, 'CANCELLED', { error: 'Cancelado', finishedAt: this.now() });
        return 'cancelled';
      }
      const e = err instanceof NodeExecutionError ? err : null;
      const message = err instanceof Error ? err.message : String(err);
      this.setNodeStatus(rt, 'FAILED', {
        error: message,
        exitCode: e?.exitCode ?? null,
        output: e?.output ?? null,
        finishedAt: this.now(),
      });
      return { retryable: e ? e.retryable : true };
    } finally {
      this.disarmAttemptTimeout(rt.node.id);
      this.abort.signal.removeEventListener('abort', onRunAbort);
    }
  }

  /** O tempo do nó para enquanto a execução espera uma decisão. */
  private armAttemptTimeout(nodeId: string, timeoutMs: number | null, fire: () => void): void {
    this.disarmAttemptTimeout(nodeId);
    if (timeoutMs === null) return;
    const entry = { handle: null as ReturnType<typeof setTimeout> | null, startedAt: Date.now(), remainingMs: timeoutMs, fire };
    entry.handle = setTimeout(fire, timeoutMs);
    this.attemptTimeouts.set(nodeId, entry);
  }

  private pauseAttemptTimeout(nodeId: string): void {
    const timer = this.attemptTimeouts.get(nodeId);
    if (!timer?.handle) return;
    clearTimeout(timer.handle);
    timer.handle = null;
    timer.remainingMs = Math.max(0, timer.remainingMs - (Date.now() - timer.startedAt));
  }

  private resumeAttemptTimeout(nodeId: string): void {
    const timer = this.attemptTimeouts.get(nodeId);
    if (!timer || timer.handle) return;
    timer.startedAt = Date.now();
    timer.handle = setTimeout(timer.fire, timer.remainingMs);
  }

  private disarmAttemptTimeout(nodeId: string): void {
    const timer = this.attemptTimeouts.get(nodeId);
    if (!timer) return;
    if (timer.handle) clearTimeout(timer.handle);
    this.attemptTimeouts.delete(nodeId);
  }

  private buildContext(rt: NodeRuntime, signal: AbortSignal): NodeHandlerContext {
    const { runId, store } = this.opts;
    return {
      runId,
      node: rt.node,
      config: parseNodeConfig(rt.node.type, rt.node.config),
      attempt: rt.snapshot.attempt,
      signal,
      input: this.opts.input,
      state: this.state(),
      emit: (type, payload) => store.appendEvent(runId, rt.node.id, type, payload),
      setWaiting: (kind) => {
        const target: NodeStatus = kind === 'approval' ? 'WAITING_APPROVAL' : kind === 'input' ? 'WAITING_INPUT' : 'RUNNING';
        if (rt.machine.state !== target && rt.machine.canTransition(target)) this.setNodeStatus(rt, target);
      },
      requestApproval: (req) => this.requestApproval(rt, req, signal),
    };
  }

  private requestApproval(rt: NodeRuntime, req: ApprovalRequest, signal: AbortSignal): Promise<{ approved: boolean; comment: string | null }> {
    const { runId, store } = this.opts;
    let approvalId = rt.resumeApprovalId;
    rt.resumeApprovalId = null;
    if (!approvalId) {
      approvalId = store.createApproval({ runId, nodeId: rt.node.id, kind: req.kind ?? 'workflow_node', message: req.message, details: req.details ?? {} });
      store.appendEvent(runId, rt.node.id, 'approval.requested', { approvalId, message: req.message, kind: req.kind ?? 'workflow_node' });
    }
    const id = approvalId;
    if (rt.machine.canTransition('WAITING_APPROVAL')) this.setNodeStatus(rt, 'WAITING_APPROVAL');
    this.pauseAttemptTimeout(rt.node.id);
    return new Promise<{ approved: boolean; comment: string | null }>((resolve, reject) => {
      const onAbort = () => {
        this.approvalWaiters.delete(id);
        reject(signal.reason);
      };
      if (signal.aborted) return onAbort();
      signal.addEventListener('abort', onAbort, { once: true });
      this.approvalWaiters.set(id, (d) => {
        signal.removeEventListener('abort', onAbort);
        if (rt.machine.state === 'WAITING_APPROVAL') this.setNodeStatus(rt, 'RUNNING');
        resolve(d);
      });
    }).finally(() => {
      if (!signal.aborted) this.resumeAttemptTimeout(rt.node.id);
    });
  }

  private async dispatch(rt: NodeRuntime, ctx: NodeHandlerContext): Promise<NodeResult> {
    switch (rt.node.type) {
      case 'task_input': {
        const cfg = parseNodeConfig('task_input', rt.node.config);
        const task = this.opts.input.task;
        const missing = cfg.requiredFields.filter((f) => !String(task[f] ?? '').trim());
        if (missing.length > 0) throw new NodeExecutionError(`Campos obrigatórios ausentes na tarefa: ${missing.join(', ')}`, { retryable: false });
        return { output: { task: { ...task } } };
      }
      case 'condition': {
        const cfg = parseNodeConfig('condition', rt.node.config);
        const result = evaluateCondition(cfg, ctx.state);
        return { output: { result, left: cfg.left, operator: cfg.operator, right: cfg.right } };
      }
      case 'approval': {
        const cfg = parseNodeConfig('approval', rt.node.config);
        const decision = await ctx.requestApproval({ kind: 'workflow_node', message: cfg.message, details: { showDiff: cfg.showDiff } });
        if (!decision.approved) throw new NodeExecutionError(`Aprovação rejeitada${decision.comment ? `: ${decision.comment}` : ''}`, { retryable: false });
        return { output: { approved: true, comment: decision.comment } };
      }
      case 'output': {
        const cfg = parseNodeConfig('output', rt.node.config);
        const edges = this.incoming.get(rt.node.id) ?? [];
        const results: Record<string, unknown> = {};
        for (const e of edges) {
          const src = this.nodes.get(e.source)!;
          if (cfg.requireAllInputsSucceeded && src.snapshot.status !== 'SUCCEEDED') {
            throw new NodeExecutionError(`Dependência "${src.node.label || src.node.id}" não concluiu com sucesso (${src.snapshot.status}).`, { retryable: false });
          }
          if (src.snapshot.status === 'SUCCEEDED') results[e.source] = src.snapshot.output;
        }
        return { output: { results } };
      }
      case 'agent': {
        if (!this.opts.handlers.agent) throw new NodeExecutionError('Nenhum executor de agentes configurado.', { retryable: false });
        return this.opts.handlers.agent(ctx as NodeHandlerContext<'agent'>);
      }
      case 'command': {
        if (!this.opts.handlers.command) throw new NodeExecutionError('Nenhum executor de comandos configurado.', { retryable: false });
        return this.opts.handlers.command(ctx as NodeHandlerContext<'command'>);
      }
    }
  }
}
