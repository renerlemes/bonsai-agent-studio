import {
  ImportSelectedTasksInputSchema,
  ImportTasksInputSchema,
  ListWorkItemsInputSchema,
  SaveConnectionInputSchema,
  SaveProjectIntegrationBindingSchema,
  type ConnectionTestResult,
  type ExternalProject,
  type ImportSelectedTasksInput,
  type ImportTasksInput,
  type ImportTasksResult,
  type IntegrationConnection,
  type ListWorkItemsInput,
  type NormalizedExternalTask,
  type ProjectIntegrationBinding,
  type SaveConnectionInput,
  type SaveProjectIntegrationBinding,
} from '@bonsai-agent-studio/contracts';
import { TASK_PROVIDERS, azureProjectName, azureSprintBacklog, azureTeamSprints, azureTeams, azureUpdateWorkItemState, azureWorkItemStates, azureWorkItemsByIds, linearIssueViews, linearIssuesByIds, linearUpdateIssueState, linearViewIssues, linearWorkflowStates, type FetchLike, type ProviderContext } from '@bonsai-agent-studio/integrations';
import type { BonsaiAgentStudioDatabase } from '@bonsai-agent-studio/persistence';
import type { SecretRedactor } from '@bonsai-agent-studio/agent-runtime';

/** Sincronização (somente leitura) com plataformas de tarefas. Segredos ficam no SecretStore cifrado. */
export class TaskSyncService {
  private readonly connectionTests = new Map<string, { token: string; controller: AbortController }>();
  /** Tokens cancelados antes do teste correspondente começar. */
  private readonly cancelledTests = new Set<string>();

  constructor(
    private readonly db: BonsaiAgentStudioDatabase,
    private readonly redactor: SecretRedactor,
    private readonly fetchImpl: FetchLike = (url, init) => fetch(url, init),
  ) {}

  async save(input: SaveConnectionInput): Promise<IntegrationConnection> {
    const data = SaveConnectionInputSchema.parse(input);
    const { secret, ...rest } = data;
    let secretRef: string | undefined;
    if (secret !== undefined && secret !== '') {
      const existing = data.id ? this.db.integrations.secretRef(data.id) : null;
      secretRef = await this.db.secrets.put(secret, existing ?? undefined);
      this.redactor.addSecret(secret);
    }
    return this.db.integrations.save(rest, secretRef);
  }

  delete(id: string): boolean {
    const ref = this.db.integrations.secretRef(id);
    const deleted = this.db.integrations.delete(id);
    if (ref) this.db.secrets.delete(ref);
    return deleted;
  }

  private async context(connectionId: string, signal?: AbortSignal): Promise<{ ctx: ProviderContext; connection: IntegrationConnection }> {
    const connection = this.db.integrations.get(connectionId);
    const ref = this.db.integrations.secretRef(connectionId);
    if (!ref) throw new Error('Esta conexão não possui credencial salva.');
    const secret = await this.db.secrets.get(ref);
    if (!secret) throw new Error('Credencial não encontrada no armazenamento seguro.');
    this.redactor.addSecret(secret);
    return { ctx: { config: connection.config, secret, fetch: this.fetchImpl, signal: signal ?? AbortSignal.timeout(30_000) }, connection };
  }

  cancelTest(connectionId: string, token: string): boolean {
    this.cancelledTests.add(token);
    const current = this.connectionTests.get(connectionId);
    if (current?.token !== token) return false;
    current.controller.abort();
    return true;
  }

  async test(connectionId: string, token: string): Promise<ConnectionTestResult> {
    const cancelled = (): ConnectionTestResult => {
      this.cancelledTests.delete(token);
      return { ok: false, message: '', details: { cancelled: true } };
    };
    if (this.cancelledTests.has(token)) return cancelled();
    const previous = this.connectionTests.get(connectionId);
    if (previous) {
      this.cancelledTests.add(previous.token);
      previous.controller.abort();
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 30_000);
    this.connectionTests.set(connectionId, { token, controller });
    if (this.cancelledTests.has(token)) {
      clearTimeout(timer);
      if (this.connectionTests.get(connectionId)?.token === token) this.connectionTests.delete(connectionId);
      return cancelled();
    }
    let result: ConnectionTestResult;
    try {
      const { ctx, connection } = await this.context(connectionId, controller.signal);
      if (this.cancelledTests.has(token)) return cancelled();
      result = await TASK_PROVIDERS[connection.provider].testConnection(ctx);
    } catch (err) {
      if (this.cancelledTests.has(token)) return cancelled();
      result = { ok: false, message: err instanceof Error ? err.message : String(err), details: {} };
    } finally {
      clearTimeout(timer);
      if (this.connectionTests.get(connectionId)?.token === token) this.connectionTests.delete(connectionId);
    }
    if (this.cancelledTests.has(token)) return cancelled();
    result = { ...result, message: this.redactor.redact(result.message) };
    this.db.integrations.setTestResult(connectionId, result.ok, result.message);
    this.db.integrations.addSyncEvent(connectionId, 'test_connection', result.ok ? 'ok' : 'error', { message: result.message });
    return result;
  }

  async projects(connectionId: string): Promise<ExternalProject[]> {
    const { ctx, connection } = await this.context(connectionId);
    const list = await TASK_PROVIDERS[connection.provider].listProjects(ctx);
    for (const p of list) this.db.integrations.upsertExternalProject(connectionId, p, p.raw);
    return this.db.integrations.externalProjects(connectionId);
  }

  async importTasks(input: ImportTasksInput): Promise<ImportTasksResult> {
    const data = ImportTasksInputSchema.parse(input);
    const { ctx, connection } = await this.context(data.connectionId);
    const provider = TASK_PROVIDERS[connection.provider];
    const result: ImportTasksResult = { imported: 0, updated: 0, errors: [] };
    try {
      const tasks = await provider.listTasks(ctx, { projectExternalId: data.externalProjectId, limit: data.limit });
      for (const { task, raw } of tasks) {
        try {
          const projectRow = this.db.integrations.externalProjectRowId(connection.id, task.projectExternalId);
          const r = this.db.tasks.upsertExternal(connection.id, connection.provider, task, raw, projectRow);
          result[r]++;
        } catch (err) {
          result.errors.push(`${task.key ?? task.externalId}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      this.db.integrations.addSyncEvent(connection.id, 'import_tasks', result.errors.length ? 'error' : 'ok', { ...result });
    } catch (err) {
      const message = this.redactor.redact(err instanceof Error ? err.message : String(err));
      this.db.integrations.addSyncEvent(connection.id, 'import_tasks', 'error', { message });
      throw new Error(message);
    }
    return result;
  }

  bindings(projectId: string): ProjectIntegrationBinding[] {
    return this.db.integrations.bindings(projectId);
  }

  async saveBinding(input: SaveProjectIntegrationBinding): Promise<ProjectIntegrationBinding> {
    const data = SaveProjectIntegrationBindingSchema.parse(input);
    const connection = this.db.integrations.get(data.connectionId);
    if (connection.provider !== 'azure_devops' && connection.provider !== 'linear') throw new Error('Esta conexão não pode ser configurada neste projeto.');
    const columns = new Set(this.db.columns.list(data.projectId).map((column) => column.id));
    const columnStates: Record<string, string> = {};
    for (const [columnId, state] of Object.entries(data.columnStates)) {
      if (columns.has(columnId) && state.trim()) columnStates[columnId] = state.trim();
    }
    const importColumnId = data.importColumnId && columns.has(data.importColumnId) ? data.importColumnId : null;
    return this.db.integrations.saveBinding({ ...data, columnStates, importColumnId });
  }

  async workItems(input: ListWorkItemsInput): Promise<NormalizedExternalTask[]> {
    const data = ListWorkItemsInputSchema.parse(input);
    const { ctx, connection } = await this.context(data.connectionId);
    if (connection.provider === 'linear') {
      const tasks = data.viewId
        ? await linearViewIssues(ctx, data.viewId, data.externalProjectId, data.limit ?? 100)
        : await TASK_PROVIDERS.linear.listTasks(ctx, { projectExternalId: data.externalProjectId, limit: data.limit ?? 100 });
      return tasks.map((item) => item.task);
    }
    if (connection.provider !== 'azure_devops') throw new Error('A listagem para importar está disponível no Azure DevOps.');
    if (!data.teamId || !data.iterationId) throw new Error('Escolha o time e a sprint.');
    const projectName = await azureProjectName(ctx, data.externalProjectId);
    const tasks = await azureSprintBacklog(ctx, data.externalProjectId, projectName, data.teamId, data.iterationId, data.limit ?? 100);
    return tasks.map((item) => item.task);
  }

  async states(connectionId: string, externalProjectId: string): Promise<string[]> {
    const { ctx, connection } = await this.context(connectionId);
    if (connection.provider === 'linear') return linearWorkflowStates(ctx, externalProjectId);
    if (connection.provider !== 'azure_devops') return [];
    const name = await azureProjectName(ctx, externalProjectId);
    return azureWorkItemStates(ctx, name);
  }

  async teams(connectionId: string, externalProjectId: string) {
    const { ctx, connection } = await this.context(connectionId);
    if (connection.provider !== 'azure_devops') return [];
    return azureTeams(ctx, externalProjectId);
  }

  async views(connectionId: string, externalProjectId: string) {
    const { ctx, connection } = await this.context(connectionId);
    if (connection.provider !== 'linear') return [];
    return linearIssueViews(ctx, externalProjectId);
  }

  async sprints(connectionId: string, externalProjectId: string, teamId: string) {
    const { ctx, connection } = await this.context(connectionId);
    if (connection.provider !== 'azure_devops') return [];
    return azureTeamSprints(ctx, externalProjectId, teamId);
  }

  async importSelected(input: ImportSelectedTasksInput): Promise<ImportTasksResult> {
    const data = ImportSelectedTasksInputSchema.parse(input);
    const binding = this.db.integrations.binding(data.projectId, data.connectionId);
    if (!binding?.externalProjectId) throw new Error('Escolha o projeto da integração nas configurações do projeto.');
    const { ctx, connection } = await this.context(binding.connectionId);
    if (connection.provider !== 'azure_devops' && connection.provider !== 'linear') throw new Error('A importação seletiva está disponível no Azure DevOps e na Linear.');
    const result: ImportTasksResult = { imported: 0, updated: 0, errors: [] };
    try {
      const columns = this.db.columns.list(data.projectId);
      const items =
        connection.provider === 'linear'
          ? await linearIssuesByIds(ctx, data.externalIds)
          : await azureWorkItemsByIds(ctx, data.externalIds, await azureProjectName(ctx, binding.externalProjectId));
      const found = new Set(items.map((item) => item.task.externalId));
      for (const id of data.externalIds) {
        if (!found.has(id)) result.errors.push(`${id}: tarefa não encontrada neste projeto`);
      }
      for (const { task, raw } of items) {
        try {
          const projectRow = this.db.integrations.externalProjectRowId(connection.id, task.projectExternalId);
          const outcome = this.db.tasks.upsertExternal(connection.id, connection.provider, task, raw, projectRow);
          const saved = this.db.tasks.findImported(connection.id, task.externalId);
          if (saved) {
            const columnId = importColumnFor(columns, binding, task.state);
            if (columnId) this.db.tasks.placeImported(saved.id, data.projectId, columnId);
          }
          result[outcome]++;
        } catch (err) {
          result.errors.push(`${task.key ?? task.externalId}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      this.db.integrations.addSyncEvent(connection.id, 'import_tasks', result.errors.length ? 'error' : 'ok', { ...result, projectId: data.projectId });
    } catch (err) {
      const message = this.redactor.redact(err instanceof Error ? err.message : String(err));
      this.db.integrations.addSyncEvent(connection.id, 'import_tasks', 'error', { message });
      throw new Error(message);
    }
    return result;
  }

  /** Envia o estado quando o cartão entra numa coluna mapeada e a escrita está ligada. */
  async pushStateForColumn(taskId: string, columnId: string): Promise<void> {
    const task = this.db.tasks.find(taskId);
    if (!task?.projectId || (task.source !== 'azure_devops' && task.source !== 'linear') || !task.externalTaskId) return;
    const connectionId = this.db.tasks.externalConnectionId(task.externalTaskId);
    if (!connectionId) return;
    const binding = this.db.integrations.binding(task.projectId, connectionId);
    if (!binding?.pushState || !binding.externalProjectId) return;
    const state = binding.columnStates[columnId]?.trim();
    if (!state || (task.externalState ?? '').toLowerCase() === state.toLowerCase()) return;
    const externalId = this.db.tasks.externalWorkItemId(task.externalTaskId);
    if (!externalId) return;
    try {
      const { ctx } = await this.context(binding.connectionId);
      if (task.source === 'linear') await linearUpdateIssueState(ctx, binding.externalProjectId, externalId, state);
      else await azureUpdateWorkItemState(ctx, await azureProjectName(ctx, binding.externalProjectId), externalId, state);
      this.db.tasks.setExternalState(task.id, state);
      this.db.integrations.addSyncEvent(binding.connectionId, 'update_state', 'ok', { externalId, state, columnId }, 'export', task.externalTaskId);
    } catch (err) {
      const message = this.redactor.redact(err instanceof Error ? err.message : String(err));
      this.db.integrations.addSyncEvent(binding.connectionId, 'update_state', 'error', { externalId, state, message }, 'export', task.externalTaskId);
    }
  }
}

function importColumnFor(
  columns: readonly { id: string; backlog: boolean; archived?: boolean }[],
  binding: { importColumnId: string | null; columnStates: Record<string, string> },
  state: string | null,
): string | null {
  if (binding.importColumnId && columns.some((column) => column.id === binding.importColumnId)) return binding.importColumnId;
  return columnForAzureState(columns, binding.columnStates, state);
}

function columnForAzureState(columns: readonly { id: string; backlog: boolean; archived?: boolean }[], columnStates: Record<string, string>, state: string | null): string | null {
  const wanted = (state ?? '').trim().toLowerCase();
  if (wanted) {
    const match = columns.find((column) => (columnStates[column.id] ?? '').trim().toLowerCase() === wanted);
    if (match) return match.id;
  }
  return columns.find((column) => column.backlog)?.id ?? columns.find((column) => !column.archived)?.id ?? columns[0]?.id ?? null;
}
