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
} from '@agent-studio/contracts';
import { TASK_PROVIDERS, azureProjectName, azureSprintBacklog, azureTeamSprints, azureTeams, azureUpdateWorkItemState, azureWorkItemStates, azureWorkItemsByIds, type FetchLike, type ProviderContext } from '@agent-studio/integrations';
import type { AgentStudioDatabase } from '@agent-studio/persistence';
import type { SecretRedactor } from '@agent-studio/agent-runtime';

/** Sincronização (somente leitura) com plataformas de tarefas. Segredos ficam no SecretStore cifrado. */
export class TaskSyncService {
  constructor(
    private readonly db: AgentStudioDatabase,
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

  private async context(connectionId: string): Promise<{ ctx: ProviderContext; connection: IntegrationConnection }> {
    const connection = this.db.integrations.get(connectionId);
    const ref = this.db.integrations.secretRef(connectionId);
    if (!ref) throw new Error('Esta conexão não possui credencial salva.');
    const secret = await this.db.secrets.get(ref);
    if (!secret) throw new Error('Credencial não encontrada no armazenamento seguro.');
    this.redactor.addSecret(secret);
    return { ctx: { config: connection.config, secret, fetch: this.fetchImpl, signal: AbortSignal.timeout(30_000) }, connection };
  }

  async test(connectionId: string): Promise<ConnectionTestResult> {
    let result: ConnectionTestResult;
    try {
      const { ctx, connection } = await this.context(connectionId);
      result = await TASK_PROVIDERS[connection.provider].testConnection(ctx);
    } catch (err) {
      result = { ok: false, message: err instanceof Error ? err.message : String(err), details: {} };
    }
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

  binding(projectId: string): ProjectIntegrationBinding | null {
    return this.db.integrations.binding(projectId);
  }

  async saveBinding(input: SaveProjectIntegrationBinding): Promise<ProjectIntegrationBinding> {
    const data = SaveProjectIntegrationBindingSchema.parse(input);
    const connection = this.db.integrations.get(data.connectionId);
    if (connection.provider !== 'azure_devops') throw new Error('Esta conexão não é do Azure DevOps.');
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
    if (connection.provider !== 'azure_devops') throw new Error('A listagem para importar está disponível no Azure DevOps.');
    const projectName = await azureProjectName(ctx, data.externalProjectId);
    const tasks = await azureSprintBacklog(ctx, data.externalProjectId, projectName, data.teamId, data.iterationId, data.limit ?? 100);
    return tasks.map((item) => item.task);
  }

  async states(connectionId: string, externalProjectId: string): Promise<string[]> {
    const { ctx, connection } = await this.context(connectionId);
    if (connection.provider !== 'azure_devops') return [];
    const name = await azureProjectName(ctx, externalProjectId);
    return azureWorkItemStates(ctx, name);
  }

  async teams(connectionId: string, externalProjectId: string) {
    const { ctx, connection } = await this.context(connectionId);
    if (connection.provider !== 'azure_devops') return [];
    return azureTeams(ctx, externalProjectId);
  }

  async sprints(connectionId: string, externalProjectId: string, teamId: string) {
    const { ctx, connection } = await this.context(connectionId);
    if (connection.provider !== 'azure_devops') return [];
    return azureTeamSprints(ctx, externalProjectId, teamId);
  }

  async importSelected(input: ImportSelectedTasksInput): Promise<ImportTasksResult> {
    const data = ImportSelectedTasksInputSchema.parse(input);
    const binding = this.db.integrations.binding(data.projectId);
    if (!binding?.externalProjectId) throw new Error('Escolha o projeto do Azure DevOps nas configurações do projeto.');
    const { ctx, connection } = await this.context(binding.connectionId);
    if (connection.provider !== 'azure_devops') throw new Error('A importação seletiva está disponível no Azure DevOps.');
    const result: ImportTasksResult = { imported: 0, updated: 0, errors: [] };
    try {
      const projectName = await azureProjectName(ctx, binding.externalProjectId);
      const columns = this.db.columns.list(data.projectId);
      const items = await azureWorkItemsByIds(ctx, data.externalIds, projectName);
      const found = new Set(items.map((item) => item.task.externalId));
      for (const id of data.externalIds) {
        if (!found.has(id)) result.errors.push(`${id}: work item não encontrado neste projeto`);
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

  /** Envia o estado do Azure quando o cartão entra numa coluna mapeada e a escrita está ligada. */
  async pushStateForColumn(taskId: string, columnId: string): Promise<void> {
    const task = this.db.tasks.find(taskId);
    if (!task?.projectId || task.source !== 'azure_devops' || !task.externalTaskId) return;
    const binding = this.db.integrations.binding(task.projectId);
    if (!binding?.pushState || !binding.externalProjectId) return;
    const state = binding.columnStates[columnId]?.trim();
    if (!state || (task.externalState ?? '').toLowerCase() === state.toLowerCase()) return;
    const workItemId = this.db.tasks.externalWorkItemId(task.externalTaskId);
    if (!workItemId) return;
    try {
      const { ctx } = await this.context(binding.connectionId);
      const projectName = await azureProjectName(ctx, binding.externalProjectId);
      await azureUpdateWorkItemState(ctx, projectName, workItemId, state);
      this.db.tasks.setExternalState(task.id, state);
      this.db.integrations.addSyncEvent(binding.connectionId, 'update_state', 'ok', { workItemId, state, columnId }, 'export', task.externalTaskId);
    } catch (err) {
      const message = this.redactor.redact(err instanceof Error ? err.message : String(err));
      this.db.integrations.addSyncEvent(binding.connectionId, 'update_state', 'error', { workItemId, state, message }, 'export', task.externalTaskId);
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
