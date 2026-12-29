import { z } from 'zod';
import { IdSchema, IsoDateSchema } from './entities';
import { WorkflowGraphSchema } from './workflow';

/** Estado de execução (run e nó). Distinto do estado do processo do SO e do estado de negócio da tarefa. */
export const RunStatusSchema = z.enum([
  'PENDING',
  'STARTING',
  'RUNNING',
  'WAITING_INPUT',
  'WAITING_APPROVAL',
  'SUCCEEDED',
  'FAILED',
  'CANCELLED',
  'TIMED_OUT',
]);
export type RunStatus = z.infer<typeof RunStatusSchema>;

/** Nós podem ainda ser pulados (ramo de condição não tomado ou falha a montante). */
export const NodeStatusSchema = z.enum([...RunStatusSchema.options, 'SKIPPED']);
export type NodeStatus = z.infer<typeof NodeStatusSchema>;

export const TERMINAL_RUN_STATUSES: readonly RunStatus[] = ['SUCCEEDED', 'FAILED', 'CANCELLED', 'TIMED_OUT'];
export const TERMINAL_NODE_STATUSES: readonly NodeStatus[] = [...TERMINAL_RUN_STATUSES, 'SKIPPED'];

/** Transições permitidas da máquina de estados de execução. */
export const RUN_TRANSITIONS: Readonly<Record<RunStatus, readonly RunStatus[]>> = {
  PENDING: ['STARTING', 'CANCELLED', 'FAILED'],
  STARTING: ['RUNNING', 'FAILED', 'CANCELLED', 'TIMED_OUT'],
  RUNNING: ['WAITING_INPUT', 'WAITING_APPROVAL', 'SUCCEEDED', 'FAILED', 'CANCELLED', 'TIMED_OUT'],
  WAITING_INPUT: ['RUNNING', 'FAILED', 'CANCELLED', 'TIMED_OUT'],
  WAITING_APPROVAL: ['RUNNING', 'FAILED', 'CANCELLED', 'TIMED_OUT'],
  SUCCEEDED: [],
  FAILED: [],
  CANCELLED: [],
  TIMED_OUT: [],
};

export const NODE_TRANSITIONS: Readonly<Record<NodeStatus, readonly NodeStatus[]>> = {
  PENDING: ['STARTING', 'SKIPPED', 'CANCELLED', 'FAILED'],
  STARTING: ['RUNNING', 'FAILED', 'CANCELLED', 'TIMED_OUT'],
  RUNNING: ['WAITING_INPUT', 'WAITING_APPROVAL', 'SUCCEEDED', 'FAILED', 'CANCELLED', 'TIMED_OUT'],
  WAITING_INPUT: ['RUNNING', 'FAILED', 'CANCELLED', 'TIMED_OUT'],
  WAITING_APPROVAL: ['RUNNING', 'SUCCEEDED', 'FAILED', 'CANCELLED', 'TIMED_OUT'],
  SUCCEEDED: [],
  FAILED: [],
  CANCELLED: [],
  TIMED_OUT: [],
  SKIPPED: [],
};

/** Estado operacional de um processo do SO supervisionado. */
export const ProcessStateSchema = z.enum(['starting', 'running', 'exited', 'killed', 'failed_to_start', 'timed_out']);
export type ProcessState = z.infer<typeof ProcessStateSchema>;

export const RunEventTypeSchema = z.enum([
  'run.created',
  'run.status_changed',
  'run.completed',
  'run.failed',
  'run.cancelled',
  'run.interrupted',
  'run.resumed',
  'node.status_changed',
  'node.retry_scheduled',
  'node.skipped',
  'process.started',
  'process.output',
  'process.exited',
  'process.cancelled',
  'agent.message',
  'tool.started',
  'tool.completed',
  'input.requested',
  'approval.requested',
  'approval.resolved',
  'files.changed',
  'log',
]);
export type RunEventType = z.infer<typeof RunEventTypeSchema>;

export const RunEventSchema = z.object({
  id: z.number().int(),
  runId: IdSchema,
  nodeId: z.string().nullable(),
  seq: z.number().int(),
  type: RunEventTypeSchema,
  payload: z.record(z.string(), z.unknown()),
  createdAt: IsoDateSchema,
});
export type RunEvent = z.infer<typeof RunEventSchema>;

export const WorkflowRunSchema = z.object({
  id: IdSchema,
  workflowId: IdSchema,
  workflowName: z.string(),
  graph: WorkflowGraphSchema,
  projectId: IdSchema,
  taskId: IdSchema.nullable(),
  status: RunStatusSchema,
  input: z.record(z.string(), z.unknown()),
  error: z.string().nullable(),
  createdAt: IsoDateSchema,
  startedAt: IsoDateSchema.nullable(),
  finishedAt: IsoDateSchema.nullable(),
  /**
   * Status mostrado na interface. Pode divergir do gravado quando o agente
   * concluiu o processo com sucesso, mas o texto final reporta erro ou aprovação.
   */
  displayStatus: RunStatusSchema,
});
export type WorkflowRun = z.infer<typeof WorkflowRunSchema>;

export const NodeRunSchema = z.object({
  id: IdSchema,
  runId: IdSchema,
  nodeId: z.string(),
  nodeType: z.string(),
  status: NodeStatusSchema,
  attempt: z.number().int(),
  output: z.record(z.string(), z.unknown()).nullable(),
  error: z.string().nullable(),
  exitCode: z.number().int().nullable(),
  startedAt: IsoDateSchema.nullable(),
  finishedAt: IsoDateSchema.nullable(),
});
export type NodeRun = z.infer<typeof NodeRunSchema>;

export const ApprovalStatusSchema = z.enum(['pending', 'approved', 'rejected', 'expired']);
export type ApprovalStatus = z.infer<typeof ApprovalStatusSchema>;

export const ApprovalSchema = z.object({
  id: IdSchema,
  runId: IdSchema,
  nodeId: z.string(),
  kind: z.enum(['workflow_node', 'sensitive_command', 'agent_request', 'directory_trust']),
  message: z.string(),
  details: z.record(z.string(), z.unknown()),
  status: ApprovalStatusSchema,
  requestedAt: IsoDateSchema,
  decidedAt: IsoDateSchema.nullable(),
  comment: z.string().nullable(),
});
export type Approval = z.infer<typeof ApprovalSchema>;

export const StartRunInputSchema = z.object({
  workflowId: IdSchema,
  projectId: IdSchema,
  taskId: IdSchema.nullable().default(null),
});
export type StartRunInput = z.input<typeof StartRunInputSchema>;

export const ResolveApprovalInputSchema = z.object({
  approvalId: IdSchema,
  decision: z.enum(['approved', 'rejected']),
  comment: z.string().max(4000).optional(),
});
export type ResolveApprovalInput = z.infer<typeof ResolveApprovalInputSchema>;

export const RunDetailsSchema = z.object({
  run: WorkflowRunSchema,
  nodes: z.array(NodeRunSchema),
  approvals: z.array(ApprovalSchema),
});
export type RunDetails = z.infer<typeof RunDetailsSchema>;

export const ChangedFileSchema = z.object({
  path: z.string(),
  /** Código de duas letras do `git status --porcelain` (índice + árvore de trabalho), sem espaços. */
  status: z.string(),
  /** Caminho original em renomeações/cópias. */
  fromPath: z.string().nullable(),
  /** Já adicionado ao índice e sem alterações adicionais na árvore de trabalho. */
  staged: z.boolean(),
});
export type ChangedFile = z.infer<typeof ChangedFileSchema>;

/** Arquivo em um dos lados do Git (staged ou unstaged). `status` é a letra do `git status --porcelain`; `?` é não rastreado. */
export interface GitFileChange {
  path: string;
  fromPath: string | null;
  status: string;
}

export type AgentReportOutcome = 'ok' | 'error' | 'approval';

const REPORTED_ERROR = /(ocorreu um erro|deu( um)? erro|erro durante a execução|execução falhou|a execução falhou|falha na execução|não foi possível (concluir|executar)|não está disponível nesta sessão|execution failed)/i;

function negated(sample: string, index: number): boolean {
  return /\bn[aã]o\s*$/i.test(sample.slice(Math.max(0, index - 12), index));
}

/** Lê o trecho final da resposta do agente. Não interpreta o meio de uma resposta longa. */
export function classifyAgentReport(text: string): AgentReportOutcome {
  const sample = text.trim().slice(-800).replace(/\s+/g, ' ');
  if (!sample) return 'ok';
  const approvalRequest = /(precis\w*|necessit\w*|aguard\w*|solicit\w*|pede|pedindo|pedido|waiting|needs?|required).{0,60}aprova/gi;
  for (const match of sample.matchAll(approvalRequest)) {
    if (match.index != null && !negated(sample, match.index)) return 'approval';
  }
  if (REPORTED_ERROR.test(sample)) return 'error';
  return 'ok';
}

export const AuditEntrySchema = z.object({
  id: z.number().int(),
  action: z.string(),
  projectId: z.string().nullable(),
  target: z.string(),
  outcome: z.enum(['ok', 'error']),
  details: z.record(z.string(), z.unknown()),
  createdAt: z.string(),
});
export type AuditEntry = z.infer<typeof AuditEntrySchema>;
