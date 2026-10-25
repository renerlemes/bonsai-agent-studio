import { z } from 'zod';

export const IdSchema = z.string().min(1).max(128);
export const IsoDateSchema = z.string();

// ---------------------------------------------------------------------------
// Projetos
// ---------------------------------------------------------------------------

export const ProjectSchema = z.object({
  id: IdSchema,
  name: z.string().min(1).max(200),
  path: z.string().min(1),
  description: z.string().max(4000).default(''),
  createdAt: IsoDateSchema,
  updatedAt: IsoDateSchema,
  lastOpenedAt: IsoDateSchema.nullable(),
});
export type Project = z.infer<typeof ProjectSchema>;

export const CreateProjectInputSchema = z.object({
  name: z.string().min(1).max(200),
  path: z.string().min(1),
  description: z.string().max(4000).optional(),
});
export type CreateProjectInput = z.input<typeof CreateProjectInputSchema>;

export const UpdateProjectInputSchema = z.object({
  id: IdSchema,
  name: z.string().min(1).max(200).optional(),
  description: z.string().max(4000).optional(),
});
export type UpdateProjectInput = z.input<typeof UpdateProjectInputSchema>;

export const RepositoryInfoSchema = z.object({
  path: z.string(),
  relativePath: z.string(),
  name: z.string(),
  branch: z.string().nullable(),
  isRoot: z.boolean(),
});
export type RepositoryInfo = z.infer<typeof RepositoryInfoSchema>;

// ---------------------------------------------------------------------------
// Agentes
// ---------------------------------------------------------------------------

export const PermissionModeSchema = z.enum(['read_only', 'workspace_write', 'full_access']);
export type PermissionMode = z.infer<typeof PermissionModeSchema>;

export const AgentLimitsSchema = z.object({
  timeoutMs: z.number().int().min(1_000).max(24 * 60 * 60 * 1000).default(15 * 60 * 1000),
  maxRetries: z.number().int().min(0).max(5).default(0),
  maxOutputBytes: z.number().int().min(1024).max(200 * 1024 * 1024).default(20 * 1024 * 1024),
});
export type AgentLimits = z.infer<typeof AgentLimitsSchema>;

export const AgentPermissionPolicySchema = z.object({
  mode: PermissionModeSchema.default('read_only'),
  /** Comandos/ferramentas que sempre exigem aprovação humana antes da execução. */
  requireApprovalForSensitive: z.boolean().default(true),
  allowNetwork: z.boolean().default(false),
});
export type AgentPermissionPolicy = z.infer<typeof AgentPermissionPolicySchema>;

export const AgentDefinitionSchema = z.object({
  id: IdSchema,
  name: z.string().min(1).max(120),
  role: z.string().max(200).default(''),
  instructions: z.string().max(200_000).default(''),
  /** Provedor do modelo (ex.: openai, anthropic, google). Informativo; quem executa é o adapter. */
  provider: z.string().max(60).default(''),
  model: z.string().max(120).default(''),
  /** Identificador do adapter de execução (ex.: codex-cli, claude-code). */
  adapterId: z.string().min(1).max(60),
  skillIds: z.array(IdSchema).default([]),
  toolIds: z.array(z.string().min(1).max(80)).default([]),
  limits: AgentLimitsSchema,
  permissions: AgentPermissionPolicySchema,
  projectId: IdSchema.nullable().default(null),
  createdAt: IsoDateSchema,
  updatedAt: IsoDateSchema,
});
export type AgentDefinition = z.infer<typeof AgentDefinitionSchema>;

export const SaveAgentInputSchema = AgentDefinitionSchema.omit({ createdAt: true, updatedAt: true }).extend({
  id: IdSchema.optional(),
});
export type SaveAgentInput = z.input<typeof SaveAgentInputSchema>;

// ---------------------------------------------------------------------------
// Skills
// ---------------------------------------------------------------------------

export const SkillScopeSchema = z.enum(['global', 'project']);
export type SkillScope = z.infer<typeof SkillScopeSchema>;

export const SkillDefinitionSchema = z.object({
  id: IdSchema,
  name: z.string().min(1).max(120),
  description: z.string().max(2000).default(''),
  contentMd: z.string().max(500_000).default(''),
  tags: z.array(z.string().max(60)).default([]),
  version: z.number().int().min(1),
  scope: SkillScopeSchema,
  projectId: IdSchema.nullable(),
  createdAt: IsoDateSchema,
  updatedAt: IsoDateSchema,
});
export type SkillDefinition = z.infer<typeof SkillDefinitionSchema>;

export const SaveSkillInputSchema = z
  .object({
    id: IdSchema.optional(),
    name: z.string().min(1).max(120),
    description: z.string().max(2000).default(''),
    contentMd: z.string().max(500_000).default(''),
    tags: z.array(z.string().max(60)).default([]),
    scope: SkillScopeSchema,
    projectId: IdSchema.nullable().default(null),
  })
  .refine((s) => (s.scope === 'project' ? s.projectId !== null : s.projectId === null), {
    message: 'Skills de projeto exigem projectId; skills globais não podem ter projectId.',
  });
export type SaveSkillInput = z.input<typeof SaveSkillInputSchema>;

export const SkillVersionSchema = z.object({
  skillId: IdSchema,
  version: z.number().int(),
  contentMd: z.string(),
  description: z.string(),
  createdAt: IsoDateSchema,
});
export type SkillVersion = z.infer<typeof SkillVersionSchema>;

// ---------------------------------------------------------------------------
// Tarefas (modelo interno normalizado)
// ---------------------------------------------------------------------------

export const TaskStatusSchema = z.enum(['todo', 'in_progress', 'in_review', 'done', 'blocked', 'cancelled']);
export type TaskStatus = z.infer<typeof TaskStatusSchema>;

export const TaskSourceSchema = z.enum(['local', 'azure_devops', 'linear', 'jira']);
export type TaskSource = z.infer<typeof TaskSourceSchema>;

export const TaskSchema = z.object({
  id: IdSchema,
  source: TaskSourceSchema,
  externalTaskId: IdSchema.nullable(),
  externalKey: z.string().nullable(),
  title: z.string().min(1).max(500),
  description: z.string().max(200_000).default(''),
  status: TaskStatusSchema,
  externalState: z.string().nullable(),
  priority: z.string().nullable(),
  assignee: z.string().nullable(),
  labels: z.array(z.string()).default([]),
  acceptanceCriteria: z.string().default(''),
  url: z.string().nullable(),
  projectId: IdSchema.nullable(),
  workflowId: IdSchema.nullable(),
  createdAt: IsoDateSchema,
  updatedAt: IsoDateSchema,
});
export type Task = z.infer<typeof TaskSchema>;

export const SaveTaskInputSchema = z.object({
  id: IdSchema.optional(),
  title: z.string().min(1).max(500),
  description: z.string().max(200_000).default(''),
  status: TaskStatusSchema.default('todo'),
  priority: z.string().nullable().default(null),
  labels: z.array(z.string()).default([]),
  acceptanceCriteria: z.string().default(''),
  projectId: IdSchema.nullable().default(null),
  workflowId: IdSchema.nullable().default(null),
});
export type SaveTaskInput = z.input<typeof SaveTaskInputSchema>;

export const TaskFilterSchema = z.object({
  source: TaskSourceSchema.optional(),
  status: TaskStatusSchema.optional(),
  projectId: IdSchema.optional(),
  search: z.string().max(200).optional(),
});
export type TaskFilter = z.input<typeof TaskFilterSchema>;
