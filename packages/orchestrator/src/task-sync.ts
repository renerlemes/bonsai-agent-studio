import {
  ImportTasksInputSchema,
  SaveConnectionInputSchema,
  type ConnectionTestResult,
  type ExternalProject,
  type ImportTasksInput,
  type ImportTasksResult,
  type IntegrationConnection,
  type SaveConnectionInput,
} from '@agent-studio/contracts';
import { TASK_PROVIDERS, type FetchLike, type ProviderContext } from '@agent-studio/integrations';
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
}
