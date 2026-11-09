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
  checkedAt: IsoDateSchema,
});
export type AdapterStatus = z.infer<typeof AdapterStatusSchema>;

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
  /** Operações de escrita (atualizar estado, comentar) desabilitadas por padrão. */
  allowWrite: z.boolean(),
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
  allowWrite: z.boolean().default(false),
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
