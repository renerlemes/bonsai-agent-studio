import { z } from 'zod';
import { IdSchema, IsoDateSchema } from './entities';

export const WORKFLOW_SCHEMA_VERSION = 1 as const;

export const NodeTypeSchema = z.enum(['task_input', 'agent', 'command', 'condition', 'approval', 'output']);
export type NodeType = z.infer<typeof NodeTypeSchema>;

export const RetryPolicySchema = z.object({
  maxRetries: z.number().int().min(0).max(10).default(0),
  backoffMs: z.number().int().min(0).max(10 * 60 * 1000).default(1000),
});
export type RetryPolicy = z.infer<typeof RetryPolicySchema>;

/**
 * O que fazer com um nó que estava em execução quando o aplicativo foi encerrado.
 * - `fail`: marca como falho (padrão seguro; o efeito colateral pode já ter ocorrido).
 * - `rerun`: executa novamente (somente para operações idempotentes).
 */
export const InterruptPolicySchema = z.enum(['fail', 'rerun']);
export type InterruptPolicy = z.infer<typeof InterruptPolicySchema>;

export const TaskInputConfigSchema = z.object({
  /** Campos da tarefa que devem estar presentes para o workflow iniciar. */
  requiredFields: z.array(z.enum(['title', 'description', 'acceptanceCriteria'])).default(['title']),
});

export const AgentNodeConfigSchema = z.object({
  agentId: z.string().default(''),
  /** Prompt com placeholders: {{task.title}}, {{task.description}}, {{nodes.<id>.output.text}}. */
  prompt: z.string().max(200_000).default('{{task.title}}\n\n{{task.description}}'),
  timeoutMs: z.number().int().min(1000).max(24 * 60 * 60 * 1000).nullable().default(null),
  retry: RetryPolicySchema.default({ maxRetries: 0, backoffMs: 1000 }),
  onInterrupt: InterruptPolicySchema.default('fail'),
});
export type AgentNodeConfig = z.infer<typeof AgentNodeConfigSchema>;

export const CommandNodeConfigSchema = z.object({
  /** Executável explícito (sem shell). Precisa estar na allowlist efetiva. */
  executable: z.string().default(''),
  args: z.array(z.string().max(8000)).max(200).default([]),
  /** Diretório relativo à raiz do projeto. */
  cwd: z.string().default('.'),
  timeoutMs: z.number().int().min(1000).max(24 * 60 * 60 * 1000).default(10 * 60 * 1000),
  successExitCodes: z.array(z.number().int()).min(1).default([0]),
  retry: RetryPolicySchema.default({ maxRetries: 0, backoffMs: 1000 }),
  onInterrupt: InterruptPolicySchema.default('fail'),
});
export type CommandNodeConfig = z.infer<typeof CommandNodeConfigSchema>;

export const ConditionOperatorSchema = z.enum(['eq', 'neq', 'contains', 'not_contains', 'exists', 'not_exists', 'gt', 'lt']);
export type ConditionOperator = z.infer<typeof ConditionOperatorSchema>;

export const ConditionNodeConfigSchema = z.object({
  /** Caminho no contexto, ex.: `nodes.build.output.exitCode` ou `task.labels`. */
  left: z.string().default(''),
  operator: ConditionOperatorSchema.default('eq'),
  right: z.union([z.string(), z.number(), z.boolean(), z.null()]).default(''),
});
export type ConditionNodeConfig = z.infer<typeof ConditionNodeConfigSchema>;

export const ApprovalNodeConfigSchema = z.object({
  message: z.string().max(4000).default('Aprovar a continuação do workflow?'),
  /** Mostrar o diff do repositório ao solicitar aprovação. */
  showDiff: z.boolean().default(true),
});
export type ApprovalNodeConfig = z.infer<typeof ApprovalNodeConfigSchema>;

export const OutputNodeConfigSchema = z.object({
  /**
   * Se verdadeiro, todas as dependências precisam ter sucesso (nenhuma pulada).
   * Falso permite juntar ramos de uma condição.
   */
  requireAllInputsSucceeded: z.boolean().default(false),
});
export type OutputNodeConfig = z.infer<typeof OutputNodeConfigSchema>;

export const NODE_CONFIG_SCHEMAS = {
  task_input: TaskInputConfigSchema,
  agent: AgentNodeConfigSchema,
  command: CommandNodeConfigSchema,
  condition: ConditionNodeConfigSchema,
  approval: ApprovalNodeConfigSchema,
  output: OutputNodeConfigSchema,
} as const;

export type NodeConfigByType = {
  [K in NodeType]: z.infer<(typeof NODE_CONFIG_SCHEMAS)[K]>;
};

export const PositionSchema = z.object({ x: z.number(), y: z.number() });

export const WorkflowNodeSchema = z.object({
  id: z.string().min(1).max(64).regex(/^[A-Za-z0-9_-]+$/, 'Use apenas letras, números, _ e -'),
  type: NodeTypeSchema,
  label: z.string().max(120).default(''),
  position: PositionSchema.default({ x: 0, y: 0 }),
  /** Validado por tipo em `validateWorkflow` (NODE_CONFIG_SCHEMAS). */
  config: z.record(z.string(), z.unknown()).default({}),
});
export type WorkflowNode = z.infer<typeof WorkflowNodeSchema>;

export const ConditionHandleSchema = z.enum(['true', 'false']);

export const WorkflowEdgeSchema = z.object({
  id: z.string().min(1).max(128),
  source: z.string().min(1),
  target: z.string().min(1),
  /** Apenas para arestas que saem de nós `condition`. */
  sourceHandle: ConditionHandleSchema.nullable().default(null),
});
export type WorkflowEdge = z.infer<typeof WorkflowEdgeSchema>;

export const WorkflowGraphSchema = z.object({
  schemaVersion: z.literal(WORKFLOW_SCHEMA_VERSION),
  nodes: z.array(WorkflowNodeSchema).max(500),
  edges: z.array(WorkflowEdgeSchema).max(2000),
  settings: z
    .object({
      maxParallel: z.number().int().min(1).max(32).default(4),
    })
    .default({ maxParallel: 4 }),
});
export type WorkflowGraph = z.infer<typeof WorkflowGraphSchema>;

export const WorkflowDefinitionSchema = z.object({
  id: IdSchema,
  name: z.string().min(1).max(200),
  description: z.string().max(4000).default(''),
  projectId: IdSchema.nullable(),
  currentVersion: z.number().int().min(1),
  graph: WorkflowGraphSchema,
  createdAt: IsoDateSchema,
  updatedAt: IsoDateSchema,
});
export type WorkflowDefinition = z.infer<typeof WorkflowDefinitionSchema>;

export const SaveWorkflowInputSchema = z.object({
  id: IdSchema.optional(),
  name: z.string().min(1).max(200),
  description: z.string().max(4000).default(''),
  projectId: IdSchema.nullable().default(null),
  graph: WorkflowGraphSchema,
});
export type SaveWorkflowInput = z.input<typeof SaveWorkflowInputSchema>;

export const WorkflowVersionSummarySchema = z.object({
  workflowId: IdSchema,
  version: z.number().int(),
  createdAt: IsoDateSchema,
});
export type WorkflowVersionSummary = z.infer<typeof WorkflowVersionSummarySchema>;

/** Formato de exportação/importação (JSON versionado). */
export const WorkflowExportSchema = z.object({
  kind: z.literal('agent-studio/workflow'),
  schemaVersion: z.literal(WORKFLOW_SCHEMA_VERSION),
  name: z.string(),
  description: z.string().default(''),
  graph: WorkflowGraphSchema,
});
export type WorkflowExport = z.infer<typeof WorkflowExportSchema>;

export const ValidationIssueSchema = z.object({
  severity: z.enum(['error', 'warning']),
  code: z.string(),
  message: z.string(),
  nodeId: z.string().optional(),
  edgeId: z.string().optional(),
});
export type ValidationIssue = z.infer<typeof ValidationIssueSchema>;

export const ValidationResultSchema = z.object({
  valid: z.boolean(),
  issues: z.array(ValidationIssueSchema),
});
export type ValidationResult = z.infer<typeof ValidationResultSchema>;
