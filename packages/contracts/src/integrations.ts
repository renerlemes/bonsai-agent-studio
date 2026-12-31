import { z } from 'zod';
import { IdSchema, IsoDateSchema } from './entities';

// ---------------------------------------------------------------------------
// Adapters de agentes (CLIs)
// ---------------------------------------------------------------------------

export const AdapterCapabilitiesSchema = z.object({
  structuredOutput: z.boolean(),
  streaming: z.boolean(),
  modelSelection: z.boolean(),
  /** Aceita responder a pedidos de entrada durante a execução (não se refere ao envio do prompt inicial por stdin). */
  stdinInput: z.boolean(),
  approvalRequests: z.boolean(),
  resume: z.boolean(),
  cancel: z.boolean(),
  sandboxModes: z.boolean(),
});
export type AdapterCapabilities = z.infer<typeof AdapterCapabilitiesSchema>;

export const AuthStateSchema = z.enum(['authenticated', 'unauthenticated', 'unknown']);
export type AuthState = z.infer<typeof AuthStateSchema>;

export const AdapterStatusSchema = z.object({
  adapterId: z.string(),
  displayName: z.string(),
  implemented: z.boolean(),
  installed: z.boolean(),
  executablePath: z.string().nullable(),
  version: z.string().nullable(),
  auth: AuthStateSchema,
  problems: z.array(z.string()),
  guidance: z.array(z.string()),
  capabilities: AdapterCapabilitiesSchema,
  docsUrl: z.string(),
  /** A instalação e a remoção automáticas estão disponíveis para esta CLI. */
  manageable: z.boolean(),
  /** O aplicativo pode iniciar o login desta CLI. */
  canLogin: z.boolean(),
  /** Modelos visíveis para a conta nesta CLI. Vazio usa a lista embutida do aplicativo. */
  models: z.array(z.object({
    id: z.string().min(1).max(80),
    label: z.string().min(1).max(120),
    description: z.string().max(300).optional(),
  })).default([]),
  /** Ids dos modelos oferecidos nas escolhas. Nulo oferece todos. */
  enabledModels: z.array(z.string()).nullable().default(null),
  checkedAt: IsoDateSchema,
  /** Ligado em Configurações > Assistentes. Desligado, o assistente some das escolhas e não executa. */
  enabled: z.boolean().default(true),
});
export type AdapterStatus = z.infer<typeof AdapterStatusSchema>;

// ---------------------------------------------------------------------------
// Aplicativos de apoio (programas do computador que o Bonsai Agent Studio usa, como o Git)
// ---------------------------------------------------------------------------

export const AppToolIdSchema = z.enum(['git']);
export type AppToolId = z.infer<typeof AppToolIdSchema>;

export const AppToolStatusSchema = z.object({
  appId: AppToolIdSchema,
  displayName: z.string(),
  description: z.string(),
  installed: z.boolean(),
  executablePath: z.string().nullable(),
  version: z.string().nullable(),
  /** O aplicativo consegue instalar este programa neste computador. */
  manageable: z.boolean(),
  /** Explica como instalar quando a instalação automática não está disponível. */
  installHint: z.string().nullable(),
  docsUrl: z.string(),
});
export type AppToolStatus = z.infer<typeof AppToolStatusSchema>;

// ---------------------------------------------------------------------------
// Plataformas de tarefas
// ---------------------------------------------------------------------------

export const TaskProviderIdSchema = z.enum(['azure_devops', 'linear', 'jira']);
export type TaskProviderId = z.infer<typeof TaskProviderIdSchema>;

export const ConnectionStatusSchema = z.enum(['untested', 'connected', 'error']);

export const IntegrationConnectionSchema = z.object({
  id: IdSchema,
  provider: TaskProviderIdSchema,
  name: z.string(),
  /** Configuração não secreta (URL da organização, e-mail, etc.). */
  config: z.record(z.string(), z.string()),
  hasSecret: z.boolean(),
  status: ConnectionStatusSchema,
  lastTestedAt: IsoDateSchema.nullable(),
  lastTestMessage: z.string().nullable(),
  createdAt: IsoDateSchema,
});
export type IntegrationConnection = z.infer<typeof IntegrationConnectionSchema>;

export const SaveConnectionInputSchema = z.object({
  id: IdSchema.optional(),
  provider: TaskProviderIdSchema,
  name: z.string().min(1).max(120),
  config: z.record(z.string(), z.string().max(2000)).default({}),
  /** Se informado, é cifrado pelo armazenamento seguro do SO e nunca persistido em texto simples. */
  secret: z.string().max(10_000).optional(),
  /** Preenchido na edição do projeto. Recusa gravar numa conexão global. */
  projectId: IdSchema.optional(),
});
export type SaveConnectionInput = z.input<typeof SaveConnectionInputSchema>;

export const ExternalProjectSchema = z.object({
  id: IdSchema,
  connectionId: IdSchema,
  externalId: z.string(),
  key: z.string().nullable(),
  name: z.string(),
  url: z.string().nullable(),
});
export type ExternalProject = z.infer<typeof ExternalProjectSchema>;

/** Tarefa externa normalizada retornada pelos adapters. */
export const NormalizedExternalTaskSchema = z.object({
  externalId: z.string(),
  key: z.string().nullable(),
  title: z.string(),
  description: z.string(),
  state: z.string().nullable(),
  assignee: z.string().nullable(),
  labels: z.array(z.string()),
  projectExternalId: z.string().nullable(),
  acceptanceCriteria: z.string(),
  url: z.string().nullable(),
  updatedAt: z.string().nullable(),
  workItemType: z.string().nullable().optional(),
  parentExternalId: z.string().nullable().optional(),
  /** Ordem do backlog. No Azure DevOps é Microsoft.VSTS.Common.StackRank. */
  order: z.number().nullable().optional(),
});
export type NormalizedExternalTask = z.infer<typeof NormalizedExternalTaskSchema>;

export const ConnectionTestResultSchema = z.object({
  ok: z.boolean(),
  message: z.string(),
  details: z.record(z.string(), z.unknown()).default({}),
});
export type ConnectionTestResult = z.infer<typeof ConnectionTestResultSchema>;

export const ImportTasksInputSchema = z.object({
  connectionId: IdSchema,
  externalProjectId: z.string().optional(),
  limit: z.number().int().min(1).max(250).default(50),
});
export type ImportTasksInput = z.input<typeof ImportTasksInputSchema>;

export const ImportTasksResultSchema = z.object({
  imported: z.number().int(),
  updated: z.number().int(),
  errors: z.array(z.string()),
});
export type ImportTasksResult = z.infer<typeof ImportTasksResultSchema>;

/** Vínculo de um projeto local com uma conexão já salva. O token continua na conexão. */
export const AzureTeamSchema = z.object({
  id: z.string(),
  name: z.string(),
});
export type AzureTeam = z.infer<typeof AzureTeamSchema>;

export const AzureIterationSchema = z.object({
  id: z.string(),
  name: z.string(),
  path: z.string(),
});
export type AzureIteration = z.infer<typeof AzureIterationSchema>;

export const LinearViewSchema = z.object({
  id: z.string(),
  name: z.string(),
});
export type LinearView = z.infer<typeof LinearViewSchema>;

export const ProjectIntegrationBindingSchema = z.object({
  projectId: IdSchema,
  connectionId: IdSchema,
  externalProjectId: z.string().nullable(),
  externalProjectName: z.string().nullable().default(null),
  teamId: z.string().nullable(),
  teamName: z.string().nullable().default(null),
  iterationId: z.string().nullable(),
  /** Coluna local → estado do Azure. Coluna ausente não altera o work item. */
  columnStates: z.record(z.string(), z.string()),
  /** Coluna que recebe a tarefa na importação. Nula mantém a coluna do estado correspondente. */
  importColumnId: IdSchema.nullable(),
  pushState: z.boolean(),
});
export type ProjectIntegrationBinding = z.infer<typeof ProjectIntegrationBindingSchema>;

export const SaveProjectIntegrationBindingSchema = z.object({
  projectId: IdSchema,
  connectionId: IdSchema,
  externalProjectId: z.string().trim().min(1).max(200).nullable(),
  externalProjectName: z.string().trim().max(200).nullable().default(null),
  teamId: z.string().trim().min(1).max(80).nullable().default(null),
  teamName: z.string().trim().max(200).nullable().default(null),
  iterationId: z.string().trim().min(1).max(80).nullable().default(null),
  columnStates: z.record(z.string().max(80), z.string().trim().min(1).max(80)).default({}),
  importColumnId: IdSchema.nullable().default(null),
  pushState: z.boolean().default(false),
});
export type SaveProjectIntegrationBinding = z.output<typeof SaveProjectIntegrationBindingSchema>;

export const ListWorkItemsInputSchema = z.object({
  connectionId: IdSchema,
  externalProjectId: z.string().trim().min(1).max(200),
  teamId: z.string().trim().min(1).max(80).optional(),
  iterationId: z.string().trim().min(1).max(80).optional(),
  viewId: z.string().trim().min(1).max(80).optional(),
  limit: z.number().int().min(1).max(200).default(100),
});
export type ListWorkItemsInput = z.input<typeof ListWorkItemsInputSchema>;

export const ImportSelectedTasksInputSchema = z.object({
  projectId: IdSchema,
  connectionId: IdSchema,
  externalIds: z.array(z.string().trim().min(1).max(40)).min(1).max(100),
});
export type ImportSelectedTasksInput = z.input<typeof ImportSelectedTasksInputSchema>;
