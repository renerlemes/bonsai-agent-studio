import { existsSync } from 'node:fs';
import {
  ADAPTERS,
  composePrompt,
  detectAdapter,
  getAdapter,
  runAgentProcess,
  type AgentEvent,
} from '@agent-studio/agent-adapters';
import {
  ProcessSupervisor,
  SecretRedactor,
  Semaphore,
  WorkspaceLockManager,
  buildChildEnv,
  resolveInside,
} from '@agent-studio/agent-runtime';
import { effectiveAgentPermission, loadProjectFileConfig, resolveEffectiveSecurity, type EffectiveSecurity } from '@agent-studio/config';
import {
  StartRunInputSchema,
  TERMINAL_RUN_STATUSES,
  type AdapterStatus,
  type Approval,
  type Project,
  type RunEvent,
  type RunEventType,
  type RunStatus,
  type StartRunInput,
  type WorkflowRun,
} from '@agent-studio/contracts';
import type { AgentStudioDatabase } from '@agent-studio/persistence';
import { evaluateCommand } from '@agent-studio/tool-registry';
import {
  NodeExecutionError,
  WorkflowExecutor,
  renderTemplate,
  validateWorkflow,
  type ExecutionInput,
  type NodeHandler,
  type NodeSnapshot,
  type ResumeState,
  type RunStore,
} from '@agent-studio/workflow-engine';
import { changedFiles, isGitRepo } from './git';

export interface RuntimeServiceOptions {
  db: AgentStudioDatabase;
  onEvent?(event: RunEvent): void;
  onRunUpdated?(runId: string, status: RunStatus): void;
  /** Ambiente base para processos (padrão: process.env). */
  baseEnv?: NodeJS.ProcessEnv;
}

export class RuntimeError extends Error {
  constructor(
    message: string,
    readonly code: string,
  ) {
    super(message);
    this.name = 'RuntimeError';
  }
}

/**
 * Serviço de runtime: compõe persistência, motor de workflows, Process Supervisor e adapters.
 * Não depende de Electron nem de React — usado pelo processo principal e pelo host headless.
 */
export class RuntimeService {
  readonly supervisor: ProcessSupervisor;
  readonly locks = new WorkspaceLockManager();
  readonly redactor = new SecretRedactor();
  private readonly executors = new Map<string, WorkflowExecutor>();
  private readonly runSlots: Semaphore;
  private adapterCache: AdapterStatus[] | null = null;

  constructor(private readonly opts: RuntimeServiceOptions) {
    const security = opts.db.settings.getGlobal().security;
    this.supervisor = new ProcessSupervisor(security.maxConcurrentProcesses, this.redactor);
    this.runSlots = new Semaphore(security.maxConcurrentRuns);
  }

  private get db(): AgentStudioDatabase {
    return this.opts.db;
  }

  /** Reaplica limites após mudança de configuração global. */
  applySettings(): void {
    const security = this.db.settings.getGlobal().security;
    this.supervisor.setMaxConcurrent(security.maxConcurrentProcesses);
    this.runSlots.setLimit(security.maxConcurrentRuns);
    this.adapterCache = null;
  }

  effectiveSecurity(project: Project): EffectiveSecurity & { fileError: string | null } {
    const file = loadProjectFileConfig(project.path);
    const local = this.db.projects.getSettings(project.id);
    return { ...resolveEffectiveSecurity(this.db.settings.getGlobal().security, file.settings, local), fileError: file.error };
  }

  isActive(runId: string): boolean {
    return this.executors.has(runId);
  }

  activeRunIds(): string[] {
    return [...this.executors.keys()];
  }

  async adapterStatuses(refresh = false): Promise<AdapterStatus[]> {
    if (this.adapterCache && !refresh) return this.adapterCache;
    const overrides = this.db.settings.getGlobal().adapterExecutables;
    this.adapterCache = await Promise.all(
      ADAPTERS.map((a) => detectAdapter(a, this.supervisor, { executableOverride: overrides[a.id] ?? null, env: this.opts.baseEnv })),
    );
    return this.adapterCache;
  }

  // -------------------------------------------------------------------------
  // Execuções
  // -------------------------------------------------------------------------

  startRun(input: StartRunInput): WorkflowRun {
    const data = StartRunInputSchema.parse(input);
    const workflow = this.db.workflows.get(data.workflowId);
    const project = this.db.projects.get(data.projectId);
    if (!existsSync(project.path)) throw new RuntimeError(`A pasta do projeto não existe: ${project.path}`, 'PROJECT_PATH_MISSING');
    const security = this.effectiveSecurity(project).policy;
    const validation = validateWorkflow(workflow.graph, {
      agentIds: new Set(this.db.agents.list().map((a) => a.id)),
      allowedExecutables: security.allowedExecutables,
      allowCommandNodes: security.allowCommandNodes,
    });
    if (!validation.valid) {
      throw new RuntimeError(`Workflow inválido: ${validation.issues.filter((i) => i.severity === 'error').map((i) => i.message).join(' | ')}`, 'INVALID_WORKFLOW');
    }
    const task = data.taskId ? this.db.tasks.get(data.taskId) : null;
    const execInput: ExecutionInput = {
      task: {
        id: task?.id ?? null,
        title: task?.title ?? workflow.name,
        description: task?.description ?? workflow.description,
        acceptanceCriteria: task?.acceptanceCriteria ?? '',
        labels: task?.labels ?? [],
        externalKey: task?.externalKey ?? null,
        url: task?.url ?? null,
      },
      project: { id: project.id, name: project.name, path: project.path },
    };
    const run = this.db.runs.create({
      workflowId: workflow.id,
      workflowName: workflow.name,
      workflowVersion: workflow.currentVersion,
      graph: workflow.graph,
      projectId: project.id,
      taskId: task?.id ?? null,
      input: execInput as unknown as Record<string, unknown>,
    });
    this.record(run.id, null, 'run.created', { workflowId: workflow.id, version: workflow.currentVersion, taskId: task?.id ?? null });
    if (task && task.status === 'todo') this.db.tasks.save({ ...task, status: 'in_progress' });
    this.launch(run, execInput, undefined);
    return run;
  }

  cancelRun(runId: string): boolean {
    const ex = this.executors.get(runId);
    if (ex) {
      ex.cancel('Cancelado pelo usuário');
      return true;
    }
    const run = this.db.runs.get(runId);
    if (TERMINAL_RUN_STATUSES.includes(run.status)) return false;
    // Execução órfã (ex.: interrompida por reinicialização): finaliza como cancelada.
    for (const a of this.db.runs.approvals(runId)) if (a.status === 'pending') this.db.runs.resolveApproval(a.id, 'expired', 'Execução cancelada');
    this.db.runs.setStatus(runId, 'CANCELLED', { error: 'Cancelada após interrupção', finishedAt: new Date().toISOString() });
    this.record(runId, null, 'run.cancelled', { reason: 'Execução interrompida cancelada pelo usuário' });
    this.opts.onRunUpdated?.(runId, 'CANCELLED');
    return true;
  }

  resolveApproval(approvalId: string, decision: 'approved' | 'rejected', comment: string | null): Approval {
    const approval = this.db.runs.getApproval(approvalId);
    if (approval.status !== 'pending') throw new RuntimeError('Esta aprovação já foi decidida.', 'APPROVAL_DECIDED');
    const ex = this.executors.get(approval.runId);
    if (!ex || !ex.resolveApproval(approvalId, decision, comment)) {
      throw new RuntimeError('A execução desta aprovação não está ativa. Retome a execução antes de decidir.', 'RUN_NOT_ACTIVE');
    }
    return this.db.runs.getApproval(approvalId);
  }

  /** Marca execuções que estavam ativas quando o aplicativo foi encerrado. Não retoma automaticamente. */
  recoverInterrupted(): WorkflowRun[] {
    const interrupted = this.db.runs.listActive().filter((r) => !this.executors.has(r.id));
    for (const run of interrupted) {
      this.record(run.id, null, 'run.interrupted', { status: run.status, message: 'O aplicativo foi encerrado durante a execução. Use "Retomar" ou "Cancelar".' });
    }
    return interrupted;
  }

  resumeRun(runId: string): WorkflowRun {
    if (this.executors.has(runId)) throw new RuntimeError('A execução já está ativa.', 'RUN_ACTIVE');
    const run = this.db.runs.get(runId);
    if (TERMINAL_RUN_STATUSES.includes(run.status)) throw new RuntimeError('A execução já terminou.', 'RUN_FINISHED');
    const nodes = this.db.runs.latestNodeSnapshots(runId) as Record<string, NodeSnapshot>;
    const pendingApprovals: Record<string, string> = {};
    for (const a of this.db.runs.approvals(runId)) {
      if (a.status !== 'pending') continue;
      const node = run.graph.nodes.find((n) => n.id === a.nodeId);
      if (node?.type === 'approval') pendingApprovals[a.nodeId] = a.id;
      else this.db.runs.resolveApproval(a.id, 'expired', 'Expirada: o processo que solicitou foi interrompido');
    }
    const resume: ResumeState = { runStatus: run.status, nodes, pendingApprovals };
    this.launch(run, run.input as unknown as ExecutionInput, resume);
    return this.db.runs.get(runId);
  }

  /** Encerra processos filhos (ao fechar o aplicativo). */
  shutdown(): void {
    for (const ex of this.executors.values()) ex.cancel('Aplicativo encerrado');
    this.supervisor.killAll();
  }

  private launch(run: WorkflowRun, input: ExecutionInput, resume: ResumeState | undefined): void {
    const store = this.createStore();
    const executor = new WorkflowExecutor({
      runId: run.id,
      graph: run.graph,
      input,
      store,
      handlers: { agent: this.agentHandler(), command: this.commandHandler() },
      resume,
    });
    this.executors.set(run.id, executor);
    void (async () => {
      let release: (() => void) | null = null;
      try {
        release = await this.runSlots.acquire(executor.signal);
        const final = await executor.start();
        if (run.taskId) {
          const task = this.db.tasks.find(run.taskId);
          if (task && final === 'SUCCEEDED' && task.status === 'in_progress') this.db.tasks.save({ ...task, status: 'in_review' });
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (!TERMINAL_RUN_STATUSES.includes(this.db.runs.get(run.id).status)) {
          const status: RunStatus = executor.signal.aborted ? 'CANCELLED' : 'FAILED';
          this.db.runs.setStatus(run.id, status, { error: message, finishedAt: new Date().toISOString() });
          this.record(run.id, null, status === 'CANCELLED' ? 'run.cancelled' : 'run.failed', { error: message });
          this.opts.onRunUpdated?.(run.id, status);
        }
      } finally {
        release?.();
        this.executors.delete(run.id);
      }
    })();
  }

  private record(runId: string, nodeId: string | null, type: RunEventType, payload: Record<string, unknown>): void {
    const event = this.db.runs.appendEvent(runId, nodeId, type, this.redactor.redactValue(payload));
    this.opts.onEvent?.(event);
  }

  private createStore(): RunStore {
    return {
      setRunStatus: (runId, status, patch) => {
        this.db.runs.setStatus(runId, status, patch);
        this.opts.onRunUpdated?.(runId, status);
      },
      saveNode: (runId, node, snapshot) => {
        this.db.runs.saveNode(runId, node.id, node.type, {
          ...snapshot,
          error: snapshot.error ? this.redactor.redact(snapshot.error) : null,
          output: snapshot.output ? this.redactor.redactValue(snapshot.output) : null,
        });
      },
      appendEvent: (runId, nodeId, type, payload) => this.record(runId, nodeId, type, payload),
      createApproval: (req) => this.db.runs.createApproval({ ...req, details: this.redactor.redactValue(req.details) }),
      resolveApproval: (id, decision, comment) => {
        this.db.runs.resolveApproval(id, decision, comment);
      },
    };
  }

  // -------------------------------------------------------------------------
  // Handlers de nós
  // -------------------------------------------------------------------------

  private agentHandler(): NodeHandler<'agent'> {
    return async (ctx) => {
      const agent = this.db.agents.find(ctx.config.agentId);
      if (!agent) throw new NodeExecutionError(`Agente não encontrado: ${ctx.config.agentId}`, { retryable: false });
      const adapter = getAdapter(agent.adapterId);
      if (!adapter) throw new NodeExecutionError(`Adapter não suportado: ${agent.adapterId}`, { retryable: false });
      const project = this.db.projects.get(ctx.input.project.id);
      const policy = this.effectiveSecurity(project).policy;
      const permission = effectiveAgentPermission(agent.permissions.mode, policy);
      if (permission !== agent.permissions.mode) {
        ctx.emit('log', { level: 'warn', message: `Permissão do agente reduzida de ${agent.permissions.mode} para ${permission} pela política de segurança.` });
      }
      const skills = this.db.skills.getMany(agent.skillIds);
      const prompt = composePrompt({
        agentName: agent.name,
        role: agent.role,
        instructions: agent.instructions,
        skills: skills.map((s) => ({ name: s.name, version: s.version, contentMd: s.contentMd })),
        task: renderTemplate(ctx.config.prompt, ctx.state),
      });

      const lockMode = permission === 'read_only' ? 'read' : 'write';
      const holders = this.locks.holders(project.path);
      if (holders.writer || (lockMode === 'write' && holders.readers.length > 0)) {
        ctx.emit('log', { level: 'info', message: `Aguardando acesso ${lockMode === 'write' ? 'exclusivo' : 'compartilhado'} ao workspace (em uso por outro agente).` });
      }
      const release = await this.locks.acquire(project.path, `${ctx.runId}:${ctx.node.id}`, lockMode, ctx.signal);
      try {
        const overrides = this.db.settings.getGlobal().adapterExecutables;
        const timeoutMs = ctx.config.timeoutMs ?? agent.limits.timeoutMs;
        const result = await runAgentProcess(
          adapter,
          { prompt, cwd: project.path, model: agent.model || null, permission, allowNetwork: agent.permissions.allowNetwork, isGitRepo: isGitRepo(project.path) },
          this.supervisor,
          {
            executable: overrides[adapter.id] ?? null,
            signal: ctx.signal,
            timeoutMs,
            maxOutputBytes: agent.limits.maxOutputBytes,
            baseEnv: this.opts.baseEnv,
            onProcessStarted: (info) =>
              ctx.emit('process.started', { pid: info.pid ?? null, command: info.command, args: info.args.slice(0, 40), adapterId: adapter.id, permission, attempt: ctx.attempt }),
            onEvent: (e) => this.emitAgentEvent(ctx.emit, e),
          },
        );
        ctx.emit('process.exited', {
          state: result.process.state,
          exitCode: result.process.exitCode,
          durationMs: result.process.durationMs,
          reason: result.process.reason ?? result.process.error,
          interpretation: result.interpretation,
        });
        let changed: string[] = result.filesChanged;
        if (isGitRepo(project.path)) {
          try {
            changed = (await changedFiles(this.supervisor, project.path)).files.map((f) => f.path);
            if (changed.length > 0) ctx.emit('files.changed', { source: 'git', files: changed.slice(0, 500) });
          } catch (err) {
            ctx.emit('log', { level: 'warn', message: `Não foi possível consultar o git: ${err instanceof Error ? err.message : String(err)}` });
          }
        }
        const output = {
          text: result.finalText ?? '',
          adapterId: adapter.id,
          sessionId: result.sessionId,
          exitCode: result.process.exitCode,
          filesReportedByAgent: result.filesChanged,
          changedFiles: changed,
          toolCalls: result.toolCalls,
          usage: result.usage,
        };
        if (!result.interpretation.ok) {
          throw new NodeExecutionError(result.interpretation.reason ?? 'Agente falhou', {
            exitCode: result.process.exitCode,
            output,
            retryable: result.process.state !== 'failed_to_start',
          });
        }
        return { output, exitCode: result.process.exitCode };
      } finally {
        release();
      }
    };
  }

  private emitAgentEvent(emit: (type: RunEventType, payload: Record<string, unknown>) => void, e: AgentEvent): void {
    switch (e.kind) {
      case 'log':
        emit('process.output', { stream: e.stream, text: e.text });
        break;
      case 'message':
        emit('agent.message', { text: e.text });
        break;
      case 'reasoning':
        emit('agent.message', { text: e.text, reasoning: true });
        break;
      case 'tool_started':
        emit('tool.started', { tool: e.tool, callId: e.callId, detail: e.detail });
        break;
      case 'tool_completed':
        emit('tool.completed', { tool: e.tool, callId: e.callId, ok: e.ok, detail: e.detail });
        break;
      case 'file_change':
        emit('files.changed', { source: 'agent', files: [e.path], change: e.change });
        break;
      case 'approval_requested':
        emit('approval.requested', { message: e.message, detail: e.detail, note: 'Solicitado pela CLI; respondido pela própria CLI conforme o modo de permissão.' });
        break;
      case 'input_requested':
        emit('input.requested', { message: e.message });
        break;
      case 'error':
        emit('log', { level: 'error', message: e.message, fatal: e.fatal });
        break;
      case 'session':
        emit('log', { level: 'info', message: `Sessão da CLI: ${e.sessionId}`, sessionId: e.sessionId, model: e.model ?? null });
        break;
      case 'usage':
        emit('log', { level: 'info', message: 'Uso reportado pela CLI', usage: e.usage });
        break;
      case 'final':
        emit('agent.message', { text: e.text, final: true, ok: e.ok });
        break;
    }
  }

  private commandHandler(): NodeHandler<'command'> {
    return async (ctx) => {
      const project = this.db.projects.get(ctx.input.project.id);
      const policy = this.effectiveSecurity(project).policy;
      const decision = evaluateCommand(policy, { executable: ctx.config.executable, args: ctx.config.args, cwd: ctx.config.cwd });
      if (!decision.allowed) throw new NodeExecutionError(`Comando bloqueado: ${decision.reasons.join('; ')}`, { retryable: false });
      let cwd: string;
      try {
        cwd = resolveInside(project.path, ctx.config.cwd);
      } catch (err) {
        throw new NodeExecutionError(err instanceof Error ? err.message : String(err), { retryable: false });
      }
      if (decision.requiresApproval && ctx.attempt === 1) {
        const answer = await ctx.requestApproval({
          kind: 'sensitive_command',
          message: `Executar comando sensível: ${decision.commandLine}`,
          details: { reasons: decision.reasons, cwd: ctx.config.cwd },
        });
        if (!answer.approved) throw new NodeExecutionError('Comando sensível rejeitado pelo usuário.', { retryable: false });
      }
      const release = await this.locks.acquire(project.path, `${ctx.runId}:${ctx.node.id}`, 'write', ctx.signal);
      try {
        const tail: string[] = [];
        const result = await this.supervisor.run(
          {
            executable: ctx.config.executable,
            args: ctx.config.args,
            cwd,
            env: buildChildEnv(this.opts.baseEnv ?? process.env),
            timeoutMs: ctx.config.timeoutMs,
            label: decision.commandLine,
          },
          {
            signal: ctx.signal,
            onStarted: (info) => ctx.emit('process.started', { pid: info.pid ?? null, command: info.command, args: info.args, attempt: ctx.attempt }),
            onLine: (stream, text) => {
              ctx.emit('process.output', { stream, text });
              tail.push(`${stream === 'stderr' ? '! ' : ''}${text}`);
              if (tail.length > 200) tail.shift();
            },
          },
        );
        ctx.emit('process.exited', { state: result.state, exitCode: result.exitCode, durationMs: result.durationMs, reason: result.reason ?? result.error });
        const output = { exitCode: result.exitCode, outputTail: tail.join('\n'), state: result.state };
        if (result.state === 'failed_to_start') throw new NodeExecutionError(`Falha ao iniciar: ${result.error}`, { retryable: false, output });
        if (result.state !== 'exited') throw new NodeExecutionError(result.reason ?? `Processo ${result.state}`, { exitCode: result.exitCode, output });
        if (!ctx.config.successExitCodes.includes(result.exitCode ?? -1)) {
          throw new NodeExecutionError(`Código de saída ${result.exitCode} não está entre os esperados (${ctx.config.successExitCodes.join(', ')})`, { exitCode: result.exitCode, output });
        }
        return { output, exitCode: result.exitCode };
      } finally {
        release();
      }
    };
  }
}
