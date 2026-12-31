import { existsSync, mkdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  ADAPTERS,
  accountHomeEnv,
  checkAdapterAuth,
  codexRejectedUntrustedDirectory,
  composePrompt,
  detectAdapter,
  ensureClaudeOnUserPath,
  getAdapter,
  latestCursorVersion,
  latestRegistryVersion,
  manageClaudeNative,
  manageCursorNative,
  manageNpmPackage,
  loginWithCli,
  runAgentProcess,
  type AgentEvent,
  type AgentMcpServer,
  type AgentRunResult,
} from '@bonsai-agent-studio/agent-adapters';
import {
  ProcessSupervisor,
  SecretRedactor,
  Semaphore,
  WorkspaceLockManager,
  buildChildEnv,
  oauthAccessExpired,
  refreshMcpGrant,
  resolveInside,
} from '@bonsai-agent-studio/agent-runtime';
import { effectiveAgentPermission, loadProjectFileConfig, resolveEffectiveSecurity, type EffectiveSecurity } from '@bonsai-agent-studio/config';
import {
  StartRunInputSchema,
  TERMINAL_RUN_STATUSES,
  classifyAgentReport,
  NEXT_COLUMN_TARGET,
  type AdapterStatus,
  type AppToolId,
  type AppToolStatus,
  type AssistantAccount,
  type ColumnAutomation,
  type ColumnAutomationStatus,
  type Task,
  type Approval,
  type Project,
  type RunEvent,
  type RunEventType,
  type RunStatus,
  type StartRunInput,
  type WorkflowGraph,
  type WorkflowRun,
  AUTOMATION_STATUS_TEXT,
  renderAutomationTemplate,
} from '@bonsai-agent-studio/contracts';
import type { BonsaiAgentStudioDatabase } from '@bonsai-agent-studio/persistence';
import { evaluateCommand } from '@bonsai-agent-studio/tool-registry';
import { recordCliUsage } from './record-usage';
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
} from '@bonsai-agent-studio/workflow-engine';
import { changedFiles, gitRecognizesWorkTree, isGitRepo } from './git';
import { detectAppTools, installAppTool } from './app-tools';

export interface RuntimeServiceOptions {
  db: BonsaiAgentStudioDatabase;
  onEvent?(event: RunEvent): void;
  onRunUpdated?(runId: string, status: RunStatus, moved?: { taskId: string; columnId: string } | null): void;
  onDesktopNotice?(notice: { title: string; body: string }): void;
  /** Linha já redigida emitida durante o login de uma CLI. */
  onLoginLine?(adapterId: string, line: string): void;
  /** Ambiente base para processos (padrão: process.env). */
  baseEnv?: NodeJS.ProcessEnv;
  /** Pasta `userData/assistant-accounts`, onde cada conta tem um diretório. */
  accountsDir?: string;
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
  /** Execuções apagadas por Limpar, cujo executor ainda pode tentar gravar. */
  private readonly discarded = new Set<string>();
  /** Colunas já concluídas na cadeia que moveu a tarefa até esta execução. */
  private readonly columnChains = new Map<string, ReadonlySet<string>>();
  /** Evita disparar de novo a automação enquanto o próprio movimento cancela a execução. */
  private readonly automationMoves = new Set<string>();
  /** Execução iniciada por "enviar mensagem", para não reenviar quando ela mesma termina. */
  private readonly messageRuns = new Set<string>();
  private readonly runSlots: Semaphore;
  private adapterCache: AdapterStatus[] | null = null;
  private latestCache: { at: number; versions: Record<string, string> } | null = null;
  private appToolCache: AppToolStatus[] | null = null;
  private claudePathReady: Promise<void> | null = null;
  private loginAbort: AbortController | null = null;

  constructor(private readonly opts: RuntimeServiceOptions) {
    const security = opts.db.settings.getGlobal().security;
    this.redactor.enabled = security.redactSecretsInLogs;
    this.supervisor = new ProcessSupervisor(security.maxConcurrentProcesses, this.redactor);
    this.runSlots = new Semaphore(security.maxConcurrentRuns);
  }

  private get db(): BonsaiAgentStudioDatabase {
    return this.opts.db;
  }

  /** Reaplica limites após mudança de configuração global. */
  applySettings(): void {
    const security = this.db.settings.getGlobal().security;
    this.redactor.enabled = security.redactSecretsInLogs;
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
    if (!this.claudePathReady) {
      this.claudePathReady = ensureClaudeOnUserPath(os.homedir(), this.supervisor, this.opts.baseEnv).then(() => undefined);
    }
    await this.claudePathReady;
    if (!this.adapterCache || refresh) {
      const overrides = this.db.settings.getGlobal().adapterExecutables;
      this.adapterCache = await Promise.all(
        ADAPTERS.map((a) => detectAdapter(a, this.supervisor, { executableOverride: overrides[a.id] ?? null, env: this.opts.baseEnv })),
      );
    }
    // `enabled` vem das configurações a cada chamada; o cache guarda só o que a detecção encontrou.
    const settings = this.db.settings.getGlobal();
    const disabled = new Set(settings.disabledAdapters);
    return this.adapterCache.map((status) => ({
      ...status,
      enabled: !disabled.has(status.adapterId),
      enabledModels: this.enabledModelsFor(status, settings.enabledModels[status.adapterId]),
    }));
  }

  private enabledModelsFor(status: AdapterStatus, saved: readonly string[] | undefined): string[] | null {
    if (saved) return [...saved];
    const isDefault = getAdapter(status.adapterId)?.defaultModel;
    if (!isDefault || status.models.length === 0) return null;
    const ids = status.models.filter((model) => isDefault(model)).map((model) => model.id);
    return ids.length > 0 ? ids : null;
  }

  setAdapterModels(adapterId: string, enabledModels: string[]): { enabledModels: Record<string, string[]> } {
    if (!getAdapter(adapterId)) throw new RuntimeError('Assistente desconhecido.', 'ADAPTER_UNKNOWN');
    const current = this.db.settings.getGlobal();
    const next = { ...current.enabledModels, [adapterId]: [...new Set(enabledModels)] };
    this.db.settings.saveGlobal({ ...current, enabledModels: next });
    return { enabledModels: next };
  }

  /** Versão mais nova de cada CLI (registro npm; Cursor, pelo script oficial de instalação). Guarda por 1 hora; assistente sem resposta fica fora do resultado. */
  async latestAdapterVersions(refresh = false): Promise<Record<string, string>> {
    const ttl = 60 * 60 * 1000;
    if (this.latestCache && !refresh && Date.now() - this.latestCache.at < ttl) return this.latestCache.versions;
    const found = await Promise.all(
      ADAPTERS.map(
        async (a) =>
          [a.id, a.nativeInstall === 'cursor-cli' ? await latestCursorVersion() : await latestRegistryVersion(a, this.supervisor, { env: this.opts.baseEnv })] as const,
      ),
    );
    const versions: Record<string, string> = {};
    for (const [id, version] of found) if (version) versions[id] = version;
    this.latestCache = { at: Date.now(), versions };
    return versions;
  }

  isAdapterEnabled(adapterId: string): boolean {
    return !this.db.settings.getGlobal().disabledAdapters.includes(adapterId);
  }

  setAdapterEnabled(adapterId: string, enabled: boolean): { disabledAdapters: string[] } {
    if (!getAdapter(adapterId)) throw new RuntimeError('Assistente desconhecido.', 'ADAPTER_UNKNOWN');
    const current = this.db.settings.getGlobal();
    const rest = current.disabledAdapters.filter((id) => id !== adapterId);
    const disabledAdapters = enabled ? rest : [...rest, adapterId];
    this.db.settings.saveGlobal({ ...current, disabledAdapters });
    return { disabledAdapters };
  }

  async appToolStatuses(refresh = false): Promise<AppToolStatus[]> {
    if (this.appToolCache && !refresh) return this.appToolCache;
    this.appToolCache = await detectAppTools(this.supervisor, this.opts.baseEnv);
    return this.appToolCache;
  }

  async installAppTool(appId: AppToolId): Promise<{ ok: boolean; message: string }> {
    const result = await installAppTool(appId, this.supervisor, this.opts.baseEnv);
    this.appToolCache = null;
    return result;
  }

  /** Instala ou remove o pacote npm da CLI e esquece o cache de detecção. */
  async manageAdapter(adapterId: string, action: 'install' | 'remove'): Promise<{ ok: boolean; message: string }> {
    const adapter = getAdapter(adapterId);
    if (!adapter) return { ok: false, message: 'Assistente desconhecido.' };
    const result =
      adapter.nativeInstall === 'claude-code'
        ? await manageClaudeNative(action, this.supervisor, { env: this.opts.baseEnv, home: os.homedir() })
        : adapter.nativeInstall === 'cursor-cli'
          ? await manageCursorNative(action, this.supervisor, { env: this.opts.baseEnv, home: os.homedir() })
          : await manageNpmPackage(adapter, action, this.supervisor, { env: this.opts.baseEnv });
    const executablePath: string | null =
      'executablePath' in result && typeof result.executablePath === 'string' ? result.executablePath : null;
    const current = this.db.settings.getGlobal();
    let adapterExecutables = current.adapterExecutables;
    let settingsChanged = false;
    if (result.ok && action === 'remove' && adapterExecutables[adapterId]) {
      adapterExecutables = { ...adapterExecutables };
      delete adapterExecutables[adapterId];
      settingsChanged = true;
    }
    if (result.ok && action === 'install' && executablePath && existsSync(executablePath) && !adapterExecutables[adapterId]) {
      adapterExecutables = { ...adapterExecutables, [adapterId]: executablePath };
      settingsChanged = true;
    }
    if (settingsChanged) this.db.settings.saveGlobal({ ...current, adapterExecutables });
    this.adapterCache = null;
    if (!result.ok) return result;
    const statuses = await this.adapterStatuses(true);
    const status = statuses.find((item) => item.adapterId === adapterId);
    if (action === 'install' && !status?.installed) {
      return { ok: false, message: `A instalação terminou, mas ${adapter.displayName} não foi encontrado. Informe o caminho ou tente de novo.` };
    }
    if (action === 'remove' && status?.installed) {
      return { ok: false, message: `${adapter.displayName} foi removido por este método, mas o executável ainda está no PATH. Ele pode ter sido instalado de outro jeito.` };
    }
    return result;
  }

  /** Inicia o login da CLI e confere o estado depois. Não guarda senha nem token. */
  async loginAdapter(adapterId: string): Promise<{ ok: boolean; message: string }> {
    const adapter = getAdapter(adapterId);
    if (!adapter) return { ok: false, message: 'Assistente desconhecido.' };
    const override = this.db.settings.getGlobal().adapterExecutables[adapterId];
    const result = await loginWithCli(adapter, override || adapter.executable, this.supervisor, {
      env: this.opts.baseEnv,
      onLine: (line) => this.opts.onLoginLine?.(adapterId, line),
    });
    this.adapterCache = null;
    if (!result.ok) return result;
    const statuses = await this.adapterStatuses(true);
    const status = statuses.find((item) => item.adapterId === adapterId);
    if (status?.auth !== 'authenticated') {
      return { ok: false, message: 'O comando de login terminou, mas a conta ainda não aparece como autenticada.' };
    }
    return { ok: true, message: 'Autenticação concluída.' };
  }

  listAccounts(adapterId?: string): AssistantAccount[] {
    return this.db.accounts.list(adapterId);
  }

  /**
   * Cria ou renomeia a conta. O login fica no cadeado, numa chamada separada.
   */
  async saveAccount(input: { id?: string; adapterId: string; name: string }): Promise<AssistantAccount> {
    const adapter = getAdapter(input.adapterId);
    if (!adapter) throw new RuntimeError('Assistente desconhecido.', 'ADAPTER_UNKNOWN');
    const name = input.name.trim();
    if (!name) throw new RuntimeError('Informe o nome da conta.', 'ACCOUNT_NAME');
    if (input.id) {
      const current = this.db.accounts.get(input.id);
      if (current.adapterId !== input.adapterId) throw new RuntimeError('A conta não pertence a este assistente.', 'ACCOUNT_ADAPTER');
      this.ensureAccountHome(current.id);
      return current.name === name ? current : this.db.accounts.rename(current.id, name);
    }
    const id = crypto.randomUUID();
    const homePath = this.accountHome(id);
    mkdirSync(homePath, { recursive: true });
    try {
      return this.db.accounts.create({ id, adapterId: input.adapterId, name, homePath });
    } catch (err) {
      rmSync(homePath, { recursive: true, force: true });
      throw err;
    }
  }

  /** Login da conta já salva. Cancelar devolve o estado que estava antes do clique. */
  async loginAccount(id: string): Promise<{ account: AssistantAccount; ok: boolean; cancelled: boolean; message: string }> {
    const current = this.db.accounts.get(id);
    const adapter = getAdapter(current.adapterId);
    if (!adapter) throw new RuntimeError('Assistente desconhecido.', 'ADAPTER_UNKNOWN');
    if (!adapter.loginArgs || adapter.loginArgs.length === 0) {
      return { account: current, ok: false, cancelled: false, message: `A autenticação automática de ${adapter.displayName} ainda não está disponível.` };
    }
    const home = this.accountHome(current.id);
    const controller = new AbortController();
    this.loginAbort?.abort();
    this.loginAbort = controller;
    try {
      const login = await loginWithCli(adapter, this.executableFor(adapter.id), this.supervisor, {
        env: this.accountProcessEnv(current.id, adapter.id),
        signal: controller.signal,
        onLine: (line) => this.opts.onLoginLine?.(adapter.id, line),
      });
      if (login.cancelled) return { account: current, ok: false, cancelled: true, message: '' };
      this.adapterCache = null;
      const auth = await this.readAccountAuth(adapter.id, home);
      const account = this.db.accounts.setAuth(current.id, auth);
      if (!login.ok) return { account, ok: false, cancelled: false, message: login.message };
      if (auth !== 'authenticated') {
        return { account, ok: false, cancelled: false, message: 'O comando de login terminou, mas a conta ainda não aparece como autenticada.' };
      }
      return { account, ok: true, cancelled: false, message: 'Autenticação concluída.' };
    } finally {
      if (this.loginAbort === controller) this.loginAbort = null;
    }
  }

  /** Interrompe o login da conta que está aguardando o navegador. */
  cancelAccountLogin(): { cancelled: boolean } {
    if (!this.loginAbort) return { cancelled: false };
    this.loginAbort.abort();
    return { cancelled: true };
  }

  /** Só consulta o estado da conta, sem iniciar login. */
  async verifyAccount(id: string): Promise<{ account: AssistantAccount; ok: boolean; message: string }> {
    const current = this.db.accounts.get(id);
    const adapter = getAdapter(current.adapterId);
    if (!adapter || Object.keys(accountHomeEnv(current.adapterId, current.homePath)).length === 0 || !adapter.authCheck) {
      return { account: current, ok: false, message: `A autenticação automática de ${adapter?.displayName ?? 'este assistente'} ainda não está disponível.` };
    }
    const auth = await this.readAccountAuth(current.adapterId, this.accountHome(current.id));
    const account = this.db.accounts.setAuth(current.id, auth);
    return {
      account,
      ok: auth === 'authenticated',
      message: auth === 'authenticated' ? 'Conta autenticada.' : 'Conta não autenticada.',
    };
  }

  /** Apaga a conta e a pasta dela. O consumo já gravado deixa de apontar para esta conta. */
  deleteAccount(id: string): { deleted: boolean } {
    const current = this.db.accounts.find(id);
    if (!current) return { deleted: false };
    const home = this.accountHome(current.id);
    if (existsSync(home)) rmSync(home, { recursive: true, force: true });
    return { deleted: this.db.accounts.delete(id) };
  }

  /** Ambiente do processo com a pasta da conta, quando ela é deste assistente. */
  accountProcessEnv(accountId: string | null | undefined, adapterId: string): NodeJS.ProcessEnv {
    const base = this.opts.baseEnv ?? process.env;
    if (!accountId) return base;
    const account = this.db.accounts.find(accountId);
    if (!account || account.adapterId !== adapterId) return base;
    return { ...base, ...accountHomeEnv(account.adapterId, this.accountHome(account.id)) };
  }

  private executableFor(adapterId: string): string {
    const adapter = getAdapter(adapterId);
    const override = this.db.settings.getGlobal().adapterExecutables[adapterId];
    return override || adapter?.executable || adapterId;
  }

  private async readAccountAuth(adapterId: string, home: string): Promise<AssistantAccount['auth']> {
    const adapter = getAdapter(adapterId);
    if (!adapter) return 'unknown';
    return checkAdapterAuth(adapter, this.executableFor(adapterId), this.supervisor, {
      env: { ...(this.opts.baseEnv ?? process.env), ...accountHomeEnv(adapterId, home) },
    });
  }

  private accountsRoot(): string {
    const root = this.opts.accountsDir?.trim();
    if (!root) throw new RuntimeError('O diretório das contas não está configurado.', 'ACCOUNTS_DIR');
    return path.resolve(root);
  }

  private accountHome(id: string): string {
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw new RuntimeError('Conta inválida.', 'ACCOUNT_ID');
    const root = this.accountsRoot();
    const home = path.resolve(root, id);
    const relative = path.relative(root, home);
    if (relative.startsWith('..') || path.isAbsolute(relative)) throw new RuntimeError('A pasta da conta está fora do diretório de contas.', 'ACCOUNT_PATH');
    return home;
  }

  private ensureAccountHome(id: string): string {
    const home = this.accountHome(id);
    mkdirSync(home, { recursive: true });
    return home;
  }

  // -------------------------------------------------------------------------
  // Execuções
  // -------------------------------------------------------------------------

  startRun(input: StartRunInput, options?: { keepTaskColumn?: boolean; columnChain?: ReadonlySet<string> }): WorkflowRun {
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
      graph: workflow.graph,
      projectId: project.id,
      taskId: task?.id ?? null,
      input: execInput as unknown as Record<string, unknown>,
    });
    this.record(run.id, null, 'run.created', { workflowId: workflow.id, taskId: task?.id ?? null });
    if (task && task.status === 'todo' && !options?.keepTaskColumn) this.db.tasks.save({ ...task, status: 'in_progress' });
    if (options?.columnChain) this.columnChains.set(run.id, options.columnChain);
    this.launch(run, execInput, undefined, options?.keepTaskColumn ?? false);
    return run;
  }

  /** Executa o workflow ou o agente escolhido na tarefa. Sem descrição, não inicia processo e a coluna segue como sucesso. */
  executeTask(taskId: string, completedColumnIds: ReadonlySet<string> = new Set()): WorkflowRun | null {
    const task = this.db.tasks.find(taskId);
    if (!task?.projectId) return null;
    const workflow = task.executionKind === 'workflow' && task.workflowId;
    const agent = task.executionKind === 'agent' && task.agentId;
    if (!workflow && !agent) return null;
    if (!task.description.trim()) {
      this.finishEmptyTask(task, completedColumnIds);
      return null;
    }
    if (workflow && task.workflowId) {
      return this.startRun({ workflowId: task.workflowId, projectId: task.projectId, taskId: task.id }, { keepTaskColumn: true, columnChain: completedColumnIds });
    }
    return this.startColumnAgent(task.id, completedColumnIds, { agentId: task.agentId ?? undefined });
  }

  /** A automação de conclusão com sucesso roda sem criar execução. */
  private finishEmptyTask(task: Task, seen: ReadonlySet<string>): void {
    if (!task.projectId || !task.columnId) return;
    const column = this.db.columns.list(task.projectId).find((item) => item.id === task.columnId);
    if (!column) return;
    const moved = this.runColumnAutomations(task, column, 'task_completed', 'success', seen, null, false);
    this.opts.onRunUpdated?.('', 'SUCCEEDED', moved);
  }

  /**
   * Inicia o agente gravado na coluna quando a tarefa entra nela.
   * Ao concluir com sucesso, a automação da coluna pode mover a tarefa.
   * `completedColumnIds` impede que a mesma cadeia devolva a tarefa para uma coluna que já concluiu.
   */
  startColumnAgent(
    taskId: string,
    completedColumnIds: ReadonlySet<string> = new Set(),
    options?: { message?: string; columnId?: string; agentId?: string },
  ): WorkflowRun | null {
    const task = this.db.tasks.find(taskId);
    if (!task?.projectId) return null;
    const columnId = options?.columnId || task.columnId;
    if (!columnId) return null;
    const column = this.db.columns.list(task.projectId).find((item) => item.id === columnId);
    const message = options?.message?.trim() ?? '';
    const agentId = options?.agentId;
    if (!column || !agentId || (!message && !options?.agentId)) return null;
    const agent = this.db.agents.find(agentId);
    if (!agent) throw new RuntimeError('O agente desta coluna não existe.', 'AGENT_NOT_FOUND');
    const project = this.db.projects.get(task.projectId);
    if (!existsSync(project.path)) throw new RuntimeError(`A pasta do projeto não existe: ${project.path}`, 'PROJECT_PATH_MISSING');
    const earlier = column.handoffContext ? this.previousAgentText(task.id) : '';
    const prompt = message
      ? message.replaceAll('{{', '{ {')
      : ['{{task.title}}', '', '{{task.description}}', '', 'Critérios de aceite:', '{{task.acceptanceCriteria}}', ...(earlier ? ['', 'Contexto da conversa anterior:', earlier] : [])].join('\n');
    const graph: WorkflowGraph = {
      schemaVersion: 1,
      settings: { maxParallel: 1 },
      nodes: [
        { id: 'input', type: 'task_input', label: 'Tarefa', position: { x: 0, y: 0 }, config: { requiredFields: ['title'] } },
        {
          id: 'agent',
          type: 'agent',
          label: agent.name,
          position: { x: 220, y: 0 },
          config: {
            agentId: agent.id,
            prompt,
            model: '',
            permissionMode: 'auto',
            timeoutMs: null,
            retry: { maxRetries: agent.limits.maxRetries, backoffMs: 1000 },
            onInterrupt: 'fail',
          },
        },
        { id: 'output', type: 'output', label: 'Saída', position: { x: 440, y: 0 }, config: { requireAllInputsSucceeded: false } },
      ],
      edges: [
        { id: 'input-agent', source: 'input', target: 'agent', sourceHandle: null },
        { id: 'agent-output', source: 'agent', target: 'output', sourceHandle: null },
      ],
    };
    const security = this.effectiveSecurity(project).policy;
    const validation = validateWorkflow(graph, {
      agentIds: new Set(this.db.agents.list().map((item) => item.id)),
      allowedExecutables: security.allowedExecutables,
      allowCommandNodes: security.allowCommandNodes,
    });
    if (!validation.valid) {
      throw new RuntimeError(`Não foi possível iniciar o agente: ${validation.issues.filter((issue) => issue.severity === 'error').map((issue) => issue.message).join(' | ')}`, 'INVALID_WORKFLOW');
    }
    const workflow = this.db.workflows.save(
      { id: `column-agent:${column.id}`, name: column.name, description: '', projectId: project.id, graph },
      { hidden: true },
    );
    const execInput: ExecutionInput = {
      task: {
        id: task.id,
        title: task.title,
        description: task.description,
        acceptanceCriteria: task.acceptanceCriteria,
        labels: task.labels,
        externalKey: task.externalKey,
        url: task.url,
      },
      project: { id: project.id, name: project.name, path: project.path },
    };
    const run = this.db.runs.create({
      workflowId: workflow.id,
      workflowName: workflow.name,
      graph: workflow.graph,
      projectId: project.id,
      taskId: task.id,
      input: execInput as unknown as Record<string, unknown>,
    });
    this.record(run.id, null, 'run.created', { workflowId: workflow.id, taskId: task.id, columnId: column.id });
    this.columnChains.set(run.id, completedColumnIds);
    if (message) this.messageRuns.add(run.id);
    this.launch(run, execInput, undefined, true);
    this.opts.onRunUpdated?.(run.id, run.status);
    return run;
  }

  /** Texto da última execução desta tarefa, para repassar o contexto a outro agente. */
  private previousAgentText(taskId: string): string {
    for (const run of this.db.runs.listByTask(taskId, 12)) {
      const nodes = this.db.runs.nodeRuns(run.id);
      for (let index = nodes.length - 1; index >= 0; index -= 1) {
        const output = nodes[index]?.output;
        const text = output && typeof output.text === 'string' ? output.text.trim() : '';
        if (text) return text.slice(0, 20_000).replaceAll('{{', '{ {');
      }
    }
    return '';
  }

  /**
   * Apaga o histórico de execuções do projeto.
   * Execuções ainda vivas são canceladas e deixam de gravar depois da exclusão.
   */
  clearProjectRuns(projectId: string): { deleted: number } {
    this.db.projects.get(projectId);
    for (const id of this.db.runs.idsByProject(projectId)) {
      const executor = this.executors.get(id);
      if (!executor) continue;
      this.discarded.add(id);
      executor.cancel('Histórico de execuções limpo');
    }
    const deleted = this.db.runs.deleteByProject(projectId);
    // O cancelamento acima não emite atualização: a execução já está descartada.
    // Sem este aviso, o contador de aprovações permanece com o valor anterior.
    this.opts.onRunUpdated?.('', 'CANCELLED');
    return { deleted };
  }

  /** Encerra execuções ainda vivas desta tarefa. `onlyIds` preserva uma execução criada durante o próprio salvamento. */
  cancelTaskRuns(taskId: string, onlyIds?: ReadonlySet<string>): void {
    for (const run of this.db.runs.listActive()) {
      if (run.taskId !== taskId) continue;
      if (onlyIds && !onlyIds.has(run.id)) continue;
      this.cancelRun(run.id);
    }
  }

  activeTaskRunIds(taskId: string): string[] {
    return this.db.runs.listActive().filter((run) => run.taskId === taskId).map((run) => run.id);
  }

  /** Automações de entrar ou sair, depois que a tarefa já mudou de coluna. */
  runColumnChangeAutomations(taskId: string, columnId: string, trigger: 'task_entered' | 'task_left'): void {
    const task = this.db.tasks.find(taskId);
    if (!task?.projectId) return;
    const column = this.db.columns.list(task.projectId).find((item) => item.id === columnId);
    if (!column) return;
    this.runColumnAutomations(task, column, trigger, this.latestOutcome(taskId), new Set(), null, false);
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
    this.launch(run, run.input as unknown as ExecutionInput, resume, run.workflowId.startsWith('column-agent:'));
    return this.db.runs.get(runId);
  }

  /** Encerra processos filhos (ao fechar o aplicativo). */
  shutdown(): void {
    for (const ex of this.executors.values()) ex.cancel('Aplicativo encerrado');
    this.supervisor.killAll();
  }

  /** Executa as automações da coluna quando o agente desta coluna termina. */
  private applyColumnAutomation(runId: string, status: RunStatus): { taskId: string; columnId: string } | null {
    if (this.automationMoves.has(runId)) return null;
    const outcome = automationOutcome(status);
    if (!outcome) return null;
    const run = this.db.runs.find(runId);
    if (!run?.taskId) return null;
    const task = this.db.tasks.find(run.taskId);
    if (!task?.projectId || !task.columnId) return null;
    const agentColumnId = columnAgentColumnId(run.workflowId);
    const columnId = agentColumnId ?? (this.columnChains.has(runId) ? task.columnId : null);
    if (!columnId || (agentColumnId && task.columnId !== agentColumnId)) return null;
    const column = this.db.columns.list(task.projectId).find((item) => item.id === columnId);
    if (!column) return null;
    const seen = this.columnChains.get(runId) ?? new Set<string>();
    return this.runColumnAutomations(task, column, 'task_completed', outcome, seen, runId, !TERMINAL_RUN_STATUSES.includes(status));
  }

  private fillAutomationTemplate(task: Task, template: string, outcome: ColumnAutomationStatus | null): string {
    const project = task.projectId ? this.db.projects.find(task.projectId) : null;
    return renderAutomationTemplate(template, {
      task_title: task.title,
      task_id: task.id,
      task_number: task.localNumber == null ? '' : String(task.localNumber),
      task_status: outcome ? AUTOMATION_STATUS_TEXT[outcome] : '',
      project_name: project?.name ?? '',
    });
  }

  private latestOutcome(taskId: string): ColumnAutomationStatus | null {
    const run = this.db.runs.listByTask(taskId, 1)[0];
    return run ? automationOutcome(run.status) : null;
  }

  /** Roda as automações habilitadas da coluna. A primeira que move a tarefa encerra a lista. */
  private runColumnAutomations(
    task: Task,
    column: { id: string; automations: ColumnAutomation[] },
    trigger: 'task_entered' | 'task_completed' | 'task_left',
    outcome: ColumnAutomationStatus | null,
    seen: ReadonlySet<string>,
    sourceRunId: string | null,
    stopSourceRun: boolean,
  ): { taskId: string; columnId: string } | null {
    if (!task?.projectId) return null;
    if (trigger === 'task_completed' && seen.has(column.id)) return null;
    let moved: { taskId: string; columnId: string } | null = null;
    for (const item of column.automations) {
      if (!item.enabled || item.trigger !== trigger) continue;
      if (item.status !== 'any' && item.status !== outcome) continue;
      if (item.action === 'move_to_column' && (outcome === 'approval' || outcome === 'waiting_input')) continue;
      if (item.action === 'desktop_notification') {
        const title = this.fillAutomationTemplate(task, item.title, outcome).trim();
        const body = this.fillAutomationTemplate(task, item.body, outcome).trim();
        if (title && body) this.opts.onDesktopNotice?.({ title, body });
        continue;
      }
      if (item.action === 'execute_task') {
        const nextSeen = new Set(seen);
        if (trigger === 'task_completed') nextSeen.add(column.id);
        this.executeTask(task.id, nextSeen);
        continue;
      }
      if (item.action === 'send_agent_message') {
        if (sourceRunId && this.messageRuns.has(sourceRunId)) continue;
        const message = this.fillAutomationTemplate(task, item.message, outcome).trim();
        const agentId = task.executionKind === 'agent' ? (task.agentId ?? undefined) : undefined;
        if (message) this.startColumnAgent(task.id, new Set(seen), { message, columnId: column.id, agentId });
        continue;
      }
      if (item.action !== 'move_to_column' || (sourceRunId && this.automationMoves.has(sourceRunId))) continue;
      const columns = this.db.columns.list(task.projectId);
      const target = resolveAutomationColumn(columns, column.id, item.targetColumnId);
      if (!target || seen.has(target.id)) continue;
      if (sourceRunId) this.automationMoves.add(sourceRunId);
      try {
        const saved = this.db.tasks.save({
          id: task.id,
          title: task.title,
          description: task.description,
          status: task.status,
          columnId: target.id,
          labels: task.labels,
          acceptanceCriteria: task.acceptanceCriteria,
          projectId: task.projectId,
          workflowId: task.workflowId,
          executionKind: task.executionKind,
          agentId: task.agentId,
        });
        if (saved.columnId !== target.id || !saved.columnId) continue;
        if (sourceRunId && stopSourceRun) this.cancelRun(sourceRunId);
        moved = { taskId: saved.id, columnId: saved.columnId };
        break;
      } finally {
        if (sourceRunId) this.automationMoves.delete(sourceRunId);
      }
    }
    return moved;
  }

  /** Nó de agente sem `retry` usa o padrão gravado no agente. */
  private withAgentRetryDefaults(graph: WorkflowGraph): WorkflowGraph {
    return {
      ...graph,
      nodes: graph.nodes.map((node) => {
        if (node.type !== 'agent' || node.config.retry) return node;
        const agentId = typeof node.config.agentId === 'string' ? node.config.agentId : '';
        const agent = agentId ? this.db.agents.find(agentId) : null;
        if (!agent) return node;
        return { ...node, config: { ...node.config, retry: { maxRetries: agent.limits.maxRetries, backoffMs: 1000 } } };
      }),
    };
  }

  private launch(run: WorkflowRun, input: ExecutionInput, resume: ResumeState | undefined, keepTaskColumn: boolean): void {
    const store = this.createStore();
    const executor = new WorkflowExecutor({
      runId: run.id,
      graph: this.withAgentRetryDefaults(run.graph),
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
        if (!keepTaskColumn && run.taskId) {
          const task = this.db.tasks.find(run.taskId);
          if (task && final === 'SUCCEEDED' && task.status === 'in_progress') this.db.tasks.save({ ...task, status: 'in_review' });
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        const current = this.db.runs.find(run.id);
        if (current && !this.discarded.has(run.id) && !TERMINAL_RUN_STATUSES.includes(current.status)) {
          const status: RunStatus = executor.signal.aborted ? 'CANCELLED' : 'FAILED';
          this.db.runs.setStatus(run.id, status, { error: message, finishedAt: new Date().toISOString() });
          this.record(run.id, null, status === 'CANCELLED' ? 'run.cancelled' : 'run.failed', { error: message });
          const moved = keepTaskColumn ? this.applyColumnAutomation(run.id, status) : null;
          this.opts.onRunUpdated?.(run.id, status, moved);
        }
      } finally {
        release?.();
        this.executors.delete(run.id);
        this.discarded.delete(run.id);
        this.columnChains.delete(run.id);
      }
    })();
  }

  private record(runId: string, nodeId: string | null, type: RunEventType, payload: Record<string, unknown>): void {
    if (this.discarded.has(runId)) return;
    const event = this.db.runs.appendEvent(runId, nodeId, type, this.redactor.redactValue(payload));
    this.opts.onEvent?.(event);
  }

  private createStore(): RunStore {
    const kept = (runId: string) => !this.discarded.has(runId);
    return {
      setRunStatus: (runId, status, patch) => {
        if (!kept(runId)) return;
        this.db.runs.setStatus(runId, status, patch);
        const moved = this.applyColumnAutomation(runId, status);
        this.opts.onRunUpdated?.(runId, status, moved);
      },
      saveNode: (runId, node, snapshot) => {
        if (!kept(runId)) return;
        this.db.runs.saveNode(runId, node.id, node.type, {
          ...snapshot,
          error: snapshot.error ? this.redactor.redact(snapshot.error) : null,
          output: snapshot.output ? this.redactor.redactValue(snapshot.output) : null,
        });
      },
      appendEvent: (runId, nodeId, type, payload) => this.record(runId, nodeId, type, payload),
      createApproval: (req) => {
        if (!kept(req.runId)) return req.runId;
        return this.db.runs.createApproval({ ...req, details: this.redactor.redactValue(req.details) });
      },
      resolveApproval: (id, decision, comment) => {
        const approval = this.db.runs.findApproval(id);
        if (!approval || !kept(approval.runId)) return;
        this.db.runs.resolveApproval(id, decision, comment);
      },
    };
  }

  // -------------------------------------------------------------------------
  // Handlers de nós
  // -------------------------------------------------------------------------

  async mcpServersForProject(projectId: string): Promise<AgentMcpServer[]> {
    const servers = (await this.db.mcps.list(projectId)).filter((server) => server.scope === 'project' && server.projectId === projectId);
    return this.mcpServersFor(servers);
  }

  private async mcpServersFor(servers: readonly { id: string; name: string; transport: AgentMcpServer['transport']; command: string; args: string[]; env: Record<string, string>; url: string; headers: Record<string, string>; auth: 'none' | 'bearer' | 'oauth'; bearerToken: string }[]): Promise<AgentMcpServer[]> {
    const resolved: AgentMcpServer[] = [];
    for (const server of servers) {
      const id = server.id;
      let bearerToken = server.auth === 'bearer' ? server.bearerToken.trim() : '';
      if (server.auth === 'bearer' && !bearerToken) throw new NodeExecutionError(`Informe o token do MCP “${server.name}”.`, { retryable: false });
      if (server.auth === 'oauth') bearerToken = await this.oauthToken(id, server.name);
      for (const value of [bearerToken, ...Object.values(server.env), ...Object.values(server.headers)]) {
        if (value) this.redactor.addSecret(value);
      }
      resolved.push({
        name: server.name,
        transport: server.transport,
        command: server.command,
        args: server.args,
        env: server.env,
        url: server.url,
        headers: server.headers,
        bearerToken,
      });
    }
    return resolved;
  }

  private async oauthToken(id: string, name: string): Promise<string> {
    const grant = await this.db.mcps.oauthCredential(id);
    if (!grant?.accessToken) throw new NodeExecutionError(`Autentique o MCP “${name}” no navegador antes de executar.`, { retryable: false });
    if (!oauthAccessExpired(grant.expiresAt)) return grant.accessToken;
    if (!grant.refreshToken) throw new NodeExecutionError(`A sessão OAuth do MCP “${name}” expirou. Autentique de novo no navegador.`, { retryable: false });
    try {
      const next = await refreshMcpGrant(grant);
      for (const value of [next.accessToken, next.refreshToken, next.clientSecret]) this.redactor.addSecret(value);
      await this.db.mcps.saveOauthCredential(id, next);
      return next.accessToken;
    } catch (err) {
      throw new NodeExecutionError(err instanceof Error ? err.message : `Não foi possível renovar o MCP “${name}”.`, { retryable: false });
    }
  }

  private agentHandler(): NodeHandler<'agent'> {
    return async (ctx) => {
      const agent = this.db.agents.find(ctx.config.agentId);
      if (!agent) throw new NodeExecutionError(`Agente não encontrado: ${ctx.config.agentId}`, { retryable: false });
      const adapter = getAdapter(agent.adapterId);
      if (!adapter) throw new NodeExecutionError(`Assistente não suportado: ${agent.adapterId}`, { retryable: false });
      if (!this.isAdapterEnabled(adapter.id)) {
        throw new NodeExecutionError(`${adapter.displayName} está desativado em Configurações > Assistentes.`, { retryable: false });
      }
      const project = this.db.projects.get(ctx.input.project.id);
      const policy = this.effectiveSecurity(project).policy;
      const requestedMode = ctx.config.permissionMode === 'auto' ? agent.permissions.mode : ctx.config.permissionMode;
      const permission = effectiveAgentPermission(requestedMode, policy);
      if (permission !== requestedMode) {
        const name = (mode: string) => (mode === 'read_only' ? 'Somente leitura' : mode === 'workspace_write' ? 'Leitura e escrita' : mode === 'full_access' ? 'Acesso total' : mode);
        ctx.emit('log', { level: 'warn', message: `Permissão do agente reduzida de ${name(requestedMode)} para ${name(permission)} pela política de segurança.` });
      }
      const skills = this.db.skills.getMany(agent.skillIds);
      const mcpServers = await this.mcpServersForProject(project.id);
      const prompt = composePrompt({
        agentName: agent.name,
        role: agent.role,
        instructions: agent.instructions,
        skills: skills.map((s) => ({ name: s.name, contentMd: s.contentMd })),
        task: renderTemplate(ctx.config.prompt, ctx.state),
      });

      const lockMode = permission === 'read_only' ? 'read' : 'write';
      const holder = `${ctx.runId}:${ctx.node.id}`;
      const overrides = this.db.settings.getGlobal().adapterExecutables;
      const timeoutMs = ctx.config.timeoutMs ?? agent.limits.timeoutMs;
      const invocation = {
        prompt,
        cwd: project.path,
        model: ctx.config.model.trim() || agent.model || null,
        permission,
        isGitRepo: await gitRecognizesWorkTree(this.supervisor, project.path),
        mcpServers,
      };
      const runOnce = async (skipGitRepoCheck: boolean): Promise<{ result: AgentRunResult; stderr: string[] }> => {
        const stderr: string[] = [];
        const exclusive = this.db.projects.getSettings(project.id).exclusiveWorkspace;
        const holders = exclusive ? this.locks.holders(project.path) : null;
        if (holders && (holders.writer || (lockMode === 'write' && holders.readers.length > 0))) {
          ctx.emit('log', { level: 'info', message: `Aguardando acesso ${lockMode === 'write' ? 'exclusivo' : 'compartilhado'} ao workspace (em uso por outro agente).` });
        }
        const release = exclusive ? await this.locks.acquire(project.path, holder, lockMode, ctx.signal) : () => {};
        try {
          const result = await runAgentProcess(adapter, { ...invocation, skipGitRepoCheck }, this.supervisor, {
            executable: overrides[adapter.id] ?? null,
            signal: ctx.signal,
            timeoutMs,
            maxOutputBytes: agent.limits.maxOutputBytes,
            baseEnv: this.accountProcessEnv(agent.accountId, adapter.id),
            onProcessStarted: (info) =>
              ctx.emit('process.started', { pid: info.pid ?? null, command: info.command, args: info.args.slice(0, 40), adapterId: adapter.id, permission, attempt: ctx.attempt }),
            onEvent: async (e) => {
              if (e.kind === 'log' && e.stream === 'stderr') stderr.push(e.text);
              if (e.kind === 'approval_requested' && adapter.capabilities.approvalRequests && agent.permissions.requireApprovalForSensitive) {
                const decision = await ctx.requestApproval({
                  kind: 'agent_request',
                  message: e.message,
                  details: e.detail,
                });
                if (!decision.approved) {
                  throw new NodeExecutionError(`Aprovação rejeitada${decision.comment ? `: ${decision.comment}` : ''}`, { retryable: false });
                }
                return;
              }
              this.emitAgentEvent(ctx.emit, e);
            },
          });
          ctx.emit('process.exited', {
            state: result.process.state,
            exitCode: result.process.exitCode,
            durationMs: result.process.durationMs,
            reason: result.process.reason ?? result.process.error,
            interpretation: result.interpretation,
          });
          recordCliUsage(this.db, {
            adapterId: adapter.id,
            model: invocation.model,
            projectId: project.id,
            projectName: project.name,
            projectPath: project.path,
            source: this.usageOrigin(ctx.runId),
            sessionId: result.sessionId,
            accountId: agent.accountId,
            usage: result.usage,
          });
          return { result, stderr };
        } finally {
          release();
        }
      };

      let ran = await runOnce(false);
      if (adapter.id === 'codex-cli' && !ran.result.interpretation.ok && codexRejectedUntrustedDirectory(ran.stderr)) {
        const gitNote = await this.directoryGitNote(project.path);
        const decision = await ctx.requestApproval({
          kind: 'directory_trust',
          message: [`O Codex não tratou esta pasta como repositório Git: ${project.path}`, 'Aprovar continua a execução nesta pasta.', gitNote].filter(Boolean).join('\n'),
          details: { path: project.path },
        });
        if (!decision.approved) {
          throw new NodeExecutionError(`Aprovação rejeitada${decision.comment ? `: ${decision.comment}` : ''}`, { retryable: false });
        }
        ran = await runOnce(true);
      }

      const result = ran.result;
      let changed: string[] = result.filesChanged;
      if (invocation.isGitRepo) {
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
      const outcome = classifyAgentReport(result.finalText ?? '');
      if (outcome === 'error') {
        throw new NodeExecutionError((result.finalText ?? '').trim() || 'O agente reportou um erro', {
          exitCode: result.process.exitCode,
          output,
          retryable: false,
        });
      }
      if (outcome !== 'approval') return { output, exitCode: result.process.exitCode };
      const decision = await ctx.requestApproval({
        kind: 'agent_request',
        message: (result.finalText ?? '').trim() || 'O agente pediu aprovação para continuar.',
        details: {},
      });
      if (!decision.approved) {
        throw new NodeExecutionError(`Aprovação rejeitada${decision.comment ? `: ${decision.comment}` : ''}`, { retryable: false, output });
      }
      return { output, exitCode: result.process.exitCode };
    };
  }

  private usageOrigin(runId: string): 'workflow' | 'agent' {
    const run = this.db.runs.find(runId);
    const task = run?.taskId ? this.db.tasks.find(run.taskId) : null;
    return task?.executionKind === 'agent' ? 'agent' : 'workflow';
  }

  private async directoryGitNote(projectPath: string): Promise<string> {
    if (!isGitRepo(projectPath)) return '';
    try {
      await changedFiles(this.supervisor, projectPath);
      return '';
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return message.length > 500 ? `${message.slice(0, 500)}…` : message;
    }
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
      const release = this.db.projects.getSettings(project.id).exclusiveWorkspace
        ? await this.locks.acquire(project.path, `${ctx.runId}:${ctx.node.id}`, 'write', ctx.signal)
        : () => {};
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

function columnAgentColumnId(workflowId: string): string | null {
  const prefix = 'column-agent:';
  if (!workflowId.startsWith(prefix)) return null;
  const columnId = workflowId.slice(prefix.length);
  return columnId || null;
}

function automationOutcome(status: RunStatus): ColumnAutomationStatus | null {
  switch (status) {
    case 'SUCCEEDED':
      return 'success';
    case 'FAILED':
      return 'error';
    case 'WAITING_APPROVAL':
      return 'approval';
    case 'TIMED_OUT':
      return 'timed_out';
    case 'CANCELLED':
      return 'cancelled';
    case 'WAITING_INPUT':
      return 'waiting_input';
    default:
      return null;
  }
}

function resolveAutomationColumn(columns: readonly { id: string; archived?: boolean }[], columnId: string, targetColumnId: string): { id: string } | undefined {
  if (targetColumnId === NEXT_COLUMN_TARGET) {
    const index = columns.findIndex((column) => column.id === columnId);
    if (index < 0) return undefined;
    return columns.slice(index + 1).find((column) => !column.archived);
  }
  const target = columns.find((column) => column.id === targetColumnId);
  return target && target.id !== columnId ? target : undefined;
}
