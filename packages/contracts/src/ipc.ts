import { z } from 'zod';
import {
  AgentDefinition,
  CreateProjectInputSchema,
  IdSchema,
  Project,
  ProjectGroup,
  RepositoryInfo,
  SaveProjectGroupInputSchema,
  SaveAgentInputSchema,
  SaveSkillInputSchema,
  SaveMcpInputSchema,
  McpTestInputSchema,
  McpTestResult,
  McpAuthorizeInputSchema,
  McpAuthorizeResult,
  SaveTaskInputSchema,
  SkillDefinition,
  McpServer,
  BoardColumn,
  UpdateBoardColumnInputSchema,
  Task,
  TaskFilterSchema,
  UpdateProjectInputSchema,
} from './entities';
import {
  Approval,
  AuditEntry,
  ChangedFile,
  GitFileChange,
  ResolveApprovalInputSchema,
  RunDetails,
  RunEvent,
  StartRunInputSchema,
  WorkflowRun,
} from './execution';
import {
  AdapterStatus,
  AppToolIdSchema,
  AppToolStatus,
  ConnectionTestResult,
  ExternalProject,
  ImportSelectedTasksInputSchema,
  ImportTasksInputSchema,
  ImportTasksResult,
  IntegrationConnection,
  ListWorkItemsInputSchema,
  AzureIteration,
  AzureTeam,
  LinearView,
  NormalizedExternalTask,
  ProjectIntegrationBinding,
  SaveConnectionInputSchema,
  SaveProjectIntegrationBindingSchema,
  type TaskProviderId,
} from './integrations';
import { GlobalSettings, GlobalSettingsSchema, ProjectSettings, ProjectSettingsSchema } from './settings';
import { UsageSummary } from './usage';
import { AssistantAccount } from './accounts';
import {
  ChatDeleteInputSchema,
  ChatGetInputSchema,
  ChatListInputSchema,
  ChatRenameInputSchema,
  ChatSetOpenInputSchema,
  ChatSendInputSchema,
  type ChatEventPayload,
  type ChatThreadSummary,
  type ChatTranscript,
} from './chat';
import {
  SaveWorkflowInputSchema,
  ValidationResult,
  WorkflowDefinition,
  WorkflowExport,
  WorkflowExportSchema,
  WorkflowGraphSchema,
} from './workflow';

const ById = z.object({ id: IdSchema });
const Empty = z.object({}).strict().default({});

export const AppInfoSchema = z.object({
  version: z.string(),
  /** Data (ISO) em que o instalador foi gerado; nula fora de um build empacotado. */
  buildDate: z.string().nullable(),
  electron: z.string(),
  node: z.string(),
  chrome: z.string(),
  platform: z.string(),
  dataDir: z.string(),
  databasePath: z.string(),
  sqliteVersion: z.string(),
  secureStorageAvailable: z.boolean(),
});
export type AppInfo = z.infer<typeof AppInfoSchema>;

export const UpdateStatusSchema = z.object({
  version: z.string().nullable(),
  /** Data (ISO) da release disponível, vinda do `releaseDate` do latest.yml. */
  releaseDate: z.string().nullable(),
  /** Verdadeiro depois que uma verificação terminou com resposta do feed (com ou sem versão nova). */
  checked: z.boolean(),
  progress: z.number().nullable(),
  busy: z.boolean(),
  /** Falha da última verificação ou download pedidos pelo usuário. */
  error: z.string().nullable(),
});
export type UpdateStatus = z.infer<typeof UpdateStatusSchema>;

export interface DashboardSummary {
  recentProjects: Project[];
  agentCount: number;
  pendingTasks: Task[];
  activeRuns: WorkflowRun[];
  recentFailures: WorkflowRun[];
  pendingApprovals: Approval[];
}

/**
 * Contrato IPC: cada canal declara o schema de entrada (validado no processo principal).
 * Os tipos de saída ficam em `IpcOutputs`.
 */
export const ipcContract = {
  'app.info': Empty,
  'app.openDataFolder': Empty,
  'app.relaunch': Empty,
  'update.status': Empty,
  'update.check': Empty,
  'update.download': Empty,
  'dialog.pickFolder': Empty,
  'dashboard.summary': Empty,
  'database.clear': Empty,
  'database.export': Empty,
  'database.import': Empty,

  'settings.get': Empty,
  'settings.save': GlobalSettingsSchema,

  'projects.list': Empty,
  'projects.create': CreateProjectInputSchema,
  'projects.update': UpdateProjectInputSchema,
  'projects.delete': ById,
  'projects.open': ById,
  'projects.openFolder': ById,
  'projects.repositories': ById,
  'projects.getSettings': ById,
  'projects.saveSettings': z.object({ id: IdSchema, settings: ProjectSettingsSchema }),
  'projects.changedFiles': ById,
  'projects.fileDiff': z.object({ id: IdSchema, path: z.string().min(1).max(4096) }),
  'projects.acceptFile': z.object({ id: IdSchema, path: z.string().min(1).max(4096) }),
  'projects.rejectFile': z.object({ id: IdSchema, path: z.string().min(1).max(4096) }),
  'git.changes': ById,
  'git.diff': z.object({ id: IdSchema, path: z.string().min(1).max(4096), side: z.enum(['staged', 'unstaged']) }),
  'git.stage': z.object({ id: IdSchema, path: z.string().min(1).max(4096) }),
  'git.unstage': z.object({ id: IdSchema, path: z.string().min(1).max(4096) }),
  'git.discard': z.object({ id: IdSchema, path: z.string().min(1).max(4096) }),
  'git.branches': ById,
  'git.checkout': z.object({ id: IdSchema, branch: z.string().trim().min(1).max(250), create: z.boolean().default(false) }),
  'git.commit': z.object({ id: IdSchema, subject: z.string().trim().min(1).max(500), description: z.string().max(20000).default(''), push: z.boolean().default(false) }),
  'projects.audit': z.object({ id: IdSchema, limit: z.number().int().min(1).max(500).default(50) }),
  'groups.list': Empty,
  'groups.save': SaveProjectGroupInputSchema,
  'groups.delete': ById,

  'agents.list': z.object({ projectId: IdSchema.optional() }).default({}),
  'agents.save': SaveAgentInputSchema,
  'agents.duplicate': ById,
  'agents.delete': ById,

  'skills.list': z.object({ projectId: IdSchema.optional() }).default({}),
  'skills.save': SaveSkillInputSchema,
  'skills.delete': ById,

  'mcps.list': z.object({ projectId: IdSchema.optional() }).default({}),
  'mcps.save': SaveMcpInputSchema,
  'mcps.delete': ById,
  'mcps.test': McpTestInputSchema,
  'mcps.authorize': McpAuthorizeInputSchema,

  'workflows.list': Empty,
  'workflows.get': ById,
  'workflows.save': SaveWorkflowInputSchema,
  'workflows.delete': ById,
  'workflows.validate': z.object({ graph: WorkflowGraphSchema }),
  'workflows.export': ById,
  'workflows.import': z.object({ data: WorkflowExportSchema, projectId: IdSchema.nullable().default(null) }),

  'tasks.list': TaskFilterSchema.default({}),
  'tasks.save': SaveTaskInputSchema,
  'tasks.setChatModel': z.object({
    id: IdSchema,
    adapterId: z.string().trim().min(1).max(80),
    model: z.string().trim().min(1).max(120),
    accountId: IdSchema.nullable().optional(),
  }),
  'tasks.delete': ById,
  'tasks.link': z.object({ id: IdSchema, projectId: IdSchema.nullable(), workflowId: IdSchema.nullable() }),
  'columns.list': z.object({ projectId: IdSchema }),
  'columns.create': z.object({ projectId: IdSchema, name: z.string().trim().min(1).max(80) }),
  'columns.update': UpdateBoardColumnInputSchema,
  'columns.delete': ById,
  'columns.reorder': z.object({ projectId: IdSchema, ids: z.array(IdSchema).min(1).max(50) }),

  'runs.list': z.object({ limit: z.number().int().min(1).max(500).default(100) }).default({ limit: 100 }),
  'runs.get': ById,
  'runs.events': z.object({ id: IdSchema, afterSeq: z.number().int().default(0), limit: z.number().int().max(5000).default(2000) }),
  'runs.start': StartRunInputSchema,
  'runs.cancel': ById,
  'runs.resume': ById,
  'runs.clear': z.object({ projectId: IdSchema }),
  'approvals.pending': Empty,
  'approvals.resolve': ResolveApprovalInputSchema,

  'adapters.status': z.object({ refresh: z.boolean().default(false) }).default({ refresh: false }),
  'adapters.install': z.object({ adapterId: z.string().trim().min(1).max(80) }),
  'adapters.remove': z.object({ adapterId: z.string().trim().min(1).max(80) }),
  'adapters.login': z.object({ adapterId: z.string().trim().min(1).max(80) }),
  'adapters.latestVersions': z.object({ refresh: z.boolean().default(false) }).default({ refresh: false }),
  'adapters.setEnabled': z.object({ adapterId: z.string().trim().min(1).max(80), enabled: z.boolean() }),
  'adapters.setModels': z.object({ adapterId: z.string().trim().min(1).max(80), enabledModels: z.array(z.string().min(1).max(120)).max(1000) }),
  'apps.status': z.object({ refresh: z.boolean().default(false) }).default({ refresh: false }),
  'apps.install': z.object({ appId: AppToolIdSchema }),
  'accounts.list': z.object({ adapterId: z.string().trim().min(1).max(80).optional() }).default({}),
  'accounts.save': z.object({
    id: IdSchema.optional(),
    adapterId: z.string().trim().min(1).max(80),
    name: z.string().trim().min(1).max(80),
  }),
  'accounts.login': ById,
  'accounts.verify': ById,
  'accounts.delete': ById,
  'accounts.cancel': Empty,

  'chat.send': ChatSendInputSchema,
  'chat.cancel': z.object({ turnId: z.string().uuid() }),
  'chat.get': ChatGetInputSchema,
  'chat.list': ChatListInputSchema,
  'chat.delete': ChatDeleteInputSchema,
  'chat.createTask': ChatDeleteInputSchema,
  'chat.setOpen': ChatSetOpenInputSchema,
  'chat.rename': ChatRenameInputSchema,
  'usage.summary': z.object({ adapterId: z.string().trim().min(1).max(80), period: z.union([z.literal(7), z.literal(30)]) }),

  'integrations.providers': Empty,
  'integrations.list': Empty,
  'integrations.save': SaveConnectionInputSchema,
  'integrations.delete': ById,
  'integrations.link': z.object({ projectId: IdSchema, connectionId: IdSchema }),
  'integrations.renameProject': z.object({ projectId: IdSchema, connectionId: IdSchema, name: z.string().trim().min(1).max(120) }),
  'integrations.unlink': z.object({ projectId: IdSchema, connectionId: IdSchema }),
  'integrations.projectList': z.object({ projectId: IdSchema }),
  'integrations.test': z.object({ id: IdSchema, token: z.string().uuid() }),
  'integrations.testCancel': z.object({ id: IdSchema, token: z.string().uuid() }),
  'integrations.projects': ById,
  'integrations.import': ImportTasksInputSchema,
  'integrations.binding': z.object({ projectId: IdSchema }),
  'integrations.bindingSave': SaveProjectIntegrationBindingSchema,
  'integrations.workItems': ListWorkItemsInputSchema,
  'integrations.states': z.object({ connectionId: IdSchema, externalProjectId: z.string().trim().min(1).max(200) }),
  'integrations.teams': z.object({ connectionId: IdSchema, externalProjectId: z.string().trim().min(1).max(200) }),
  'integrations.sprints': z.object({ connectionId: IdSchema, externalProjectId: z.string().trim().min(1).max(200), teamId: z.string().trim().min(1).max(80) }),
  'integrations.views': z.object({ connectionId: IdSchema, externalProjectId: z.string().trim().min(1).max(200) }),
  'integrations.importSelected': ImportSelectedTasksInputSchema,

  'templates.list': Empty,
  'templates.install': z.object({ kind: z.enum(['agent', 'skill', 'workflow']), id: z.string().min(1).max(100), projectId: IdSchema.nullable().default(null) }),
} as const;

export interface TaskProviderInfo {
  id: TaskProviderId;
  displayName: string;
  docsUrl: string;
  configFields: { key: string; label: string; placeholder: string; required: boolean }[];
  secretLabel: string;
  verifiedAgainstRealApi: boolean;
}

export interface TemplateInfo {
  id: string;
  kind: 'agent' | 'skill' | 'workflow';
  name: string;
  description: string;
}

export type IpcChannel = keyof typeof ipcContract;
export type IpcInput<C extends IpcChannel> = z.input<(typeof ipcContract)[C]>;
export type IpcParsedInput<C extends IpcChannel> = z.output<(typeof ipcContract)[C]>;

export interface IpcOutputs {
  'app.info': AppInfo;
  'app.openDataFolder': { opened: true };
  'app.relaunch': { restarted: true };
  'update.status': UpdateStatus;
  'update.check': UpdateStatus;
  'update.download': UpdateStatus;
  'dialog.pickFolder': string | null;
  'dashboard.summary': DashboardSummary;
  'database.clear': { cleared: true };
  'database.export': { path: string | null };
  'database.import': { imported: boolean };
  'settings.get': GlobalSettings;
  'settings.save': GlobalSettings;
  'projects.list': Project[];
  'projects.create': Project;
  'projects.update': Project;
  'projects.delete': { deleted: boolean };
  'projects.open': Project;
  'projects.openFolder': { opened: true };
  'projects.repositories': RepositoryInfo[];
  'projects.getSettings': ProjectSettings;
  'projects.saveSettings': ProjectSettings;
  'projects.changedFiles': { isGitRepo: boolean; files: ChangedFile[] };
  'projects.fileDiff': { diff: string; truncated: boolean };
  'projects.acceptFile': { path: string };
  'projects.rejectFile': { path: string };
  'git.changes': { isGitRepo: boolean; staged: GitFileChange[]; unstaged: GitFileChange[] };
  'git.diff': { diff: string; truncated: boolean };
  'git.stage': { path: string };
  'git.unstage': { path: string };
  'git.discard': { path: string };
  'git.branches': { current: string | null; branches: string[] };
  'git.checkout': { branch: string };
  /** `pushError` só vem preenchido quando o commit foi criado e o push falhou. */
  'git.commit': { hash: string | null; pushError: string | null };
  'projects.audit': AuditEntry[];
  'groups.list': ProjectGroup[];
  'groups.save': ProjectGroup;
  'groups.delete': { deleted: boolean };
  'agents.list': AgentDefinition[];
  'agents.save': AgentDefinition;
  'agents.duplicate': AgentDefinition;
  'agents.delete': { deleted: boolean };
  'skills.list': SkillDefinition[];
  'skills.save': SkillDefinition;
  'skills.delete': { deleted: boolean };
  'mcps.list': McpServer[];
  'mcps.save': McpServer;
  'mcps.delete': { deleted: boolean };
  'mcps.test': McpTestResult;
  'mcps.authorize': McpAuthorizeResult;
  'workflows.list': WorkflowDefinition[];
  'workflows.get': WorkflowDefinition;
  'workflows.save': WorkflowDefinition;
  'workflows.delete': { deleted: boolean };
  'workflows.validate': ValidationResult;
  'workflows.export': WorkflowExport;
  'workflows.import': WorkflowDefinition;
  'tasks.list': Task[];
  'tasks.save': Task;
  'tasks.setChatModel': Task;
  'tasks.delete': { deleted: boolean };
  'tasks.link': Task;
  'columns.list': BoardColumn[];
  'columns.create': BoardColumn;
  'columns.update': BoardColumn;
  'columns.delete': { deleted: boolean };
  'columns.reorder': BoardColumn[];
  'runs.list': WorkflowRun[];
  /** `active` indica se a execução está viva no runtime (falso para execuções interrompidas). */
  'runs.get': RunDetails & { active: boolean };
  'runs.events': RunEvent[];
  'runs.start': WorkflowRun;
  'runs.cancel': { cancelled: boolean };
  'runs.resume': WorkflowRun;
  'runs.clear': { deleted: number };
  'approvals.pending': Approval[];
  'approvals.resolve': Approval;
  'adapters.status': AdapterStatus[];
  'adapters.install': { ok: boolean; message: string };
  'adapters.remove': { ok: boolean; message: string };
  'adapters.login': { ok: boolean; message: string };
  /** Versão mais nova por assistente (`adapterId` → versão). Quem não respondeu não aparece. */
  'adapters.latestVersions': Record<string, string>;
  /** Lista completa dos assistentes desativados depois da troca. */
  'adapters.setEnabled': { disabledAdapters: string[] };
  /** Lista de modelos ativos do assistente depois da troca. */
  'adapters.setModels': { enabledModels: Record<string, string[]> };
  'apps.status': AppToolStatus[];
  'apps.install': { ok: boolean; message: string };
  'accounts.list': AssistantAccount[];
  'accounts.save': AssistantAccount;
  'accounts.login': { account: AssistantAccount; ok: boolean; cancelled: boolean; message: string };
  'accounts.verify': { account: AssistantAccount; ok: boolean; message: string };
  'accounts.delete': { deleted: boolean };
  'accounts.cancel': { cancelled: boolean };
  'chat.send': { turnId: string; taskId: string | null; chatId: string | null; createdTask: boolean; title: string };
  'chat.cancel': { cancelled: boolean };
  'chat.get': ChatTranscript | null;
  'chat.list': ChatThreadSummary[];
  'chat.delete': { deleted: boolean };
  'chat.createTask': { taskId: string; title: string };
  'chat.setOpen': { updated: boolean };
  'chat.rename': { title: string } | null;
  'usage.summary': UsageSummary;
  'integrations.providers': TaskProviderInfo[];
  'integrations.list': IntegrationConnection[];
  'integrations.save': IntegrationConnection;
  'integrations.delete': { deleted: boolean };
  'integrations.link': { connection: IntegrationConnection };
  'integrations.renameProject': IntegrationConnection;
  'integrations.unlink': { removed: boolean };
  'integrations.projectList': IntegrationConnection[];
  'integrations.test': ConnectionTestResult;
  'integrations.testCancel': { cancelled: boolean };
  'integrations.projects': ExternalProject[];
  'integrations.import': ImportTasksResult;
  'integrations.binding': ProjectIntegrationBinding[];
  'integrations.bindingSave': ProjectIntegrationBinding;
  'integrations.workItems': NormalizedExternalTask[];
  'integrations.states': string[];
  'integrations.teams': AzureTeam[];
  'integrations.sprints': AzureIteration[];
  'integrations.views': LinearView[];
  'integrations.importSelected': ImportTasksResult;
  'templates.list': TemplateInfo[];
  'templates.install': { id: string };
}

export type IpcResult<T> = { ok: true; data: T } | { ok: false; error: { message: string; code: string; issues?: unknown } };

/** Eventos enviados do processo principal para a interface. */
export interface IpcEvents {
  'run.event': RunEvent;
  'run.updated': { runId: string; status: string; taskId: string | null; columnId: string | null };
  'adapter.login': { adapterId: string; line: string };
  'update.status': UpdateStatus;
  'chat.event': ChatEventPayload;
}
export type IpcEventName = keyof IpcEvents;

/** API exposta pelo preload em `window.bonsaiAgentStudio`. */
export interface BonsaiAgentStudioBridge {
  invoke<C extends IpcChannel>(channel: C, input?: IpcInput<C>): Promise<IpcResult<IpcOutputs[C]>>;
  on<E extends IpcEventName>(event: E, listener: (payload: IpcEvents[E]) => void): () => void;
}
