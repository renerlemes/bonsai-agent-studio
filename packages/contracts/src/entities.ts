import { z } from 'zod';

export const IdSchema = z.string().min(1).max(128);
export const IsoDateSchema = z.string();

// ---------------------------------------------------------------------------
// Projetos
// ---------------------------------------------------------------------------

/** Agrupa projetos de um mesmo produto (ex.: "Contoso" contém contoso-web e contoso-api). */
export const ProjectGroupSchema = z.object({
  id: IdSchema,
  name: z.string().min(1).max(200),
  createdAt: IsoDateSchema,
  updatedAt: IsoDateSchema,
});
export type ProjectGroup = z.infer<typeof ProjectGroupSchema>;

export const SaveProjectGroupInputSchema = z.object({
  id: IdSchema.optional(),
  name: z.string().min(1).max(200),
});
export type SaveProjectGroupInput = z.input<typeof SaveProjectGroupInputSchema>;

export const ProjectSchema = z.object({
  id: IdSchema,
  name: z.string().min(1).max(200),
  path: z.string().min(1),
  description: z.string().max(4000).default(''),
  /** Grupo ao qual o projeto pertence. Todo projeto precisa de um grupo. */
  groupId: IdSchema.nullable(),
  createdAt: IsoDateSchema,
  updatedAt: IsoDateSchema,
  lastOpenedAt: IsoDateSchema.nullable(),
});
export type Project = z.infer<typeof ProjectSchema>;

export const CreateProjectInputSchema = z.object({
  name: z.string().min(1).max(200),
  path: z.string().min(1),
  description: z.string().max(4000).optional(),
  groupId: IdSchema.nullable().optional(),
});
export type CreateProjectInput = z.input<typeof CreateProjectInputSchema>;

export const UpdateProjectInputSchema = z.object({
  id: IdSchema,
  name: z.string().min(1).max(200).optional(),
  description: z.string().max(4000).optional(),
  /** Omitir mantém o grupo atual. Não pode ficar vazio. */
  groupId: IdSchema.nullable().optional(),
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
});
export type AgentPermissionPolicy = z.infer<typeof AgentPermissionPolicySchema>;

export const AgentDefinitionSchema = z.object({
  id: IdSchema,
  name: z.string().min(1).max(120),
  role: z.string().max(200).default(''),
  instructions: z.string().max(200_000).default(''),
  model: z.string().max(120).default(''),
  /** Identificador do adapter de execução (ex.: codex-cli, claude-code). */
  adapterId: z.string().min(1).max(60),
  skillIds: z.array(IdSchema).default([]),
  limits: AgentLimitsSchema,
  permissions: AgentPermissionPolicySchema,
  projectId: IdSchema.nullable().default(null),
  /** Conta isolada usada ao executar este agente. Nula até o usuário escolher. */
  accountId: IdSchema.nullable().default(null),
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
    scope: SkillScopeSchema,
    projectId: IdSchema.nullable().default(null),
  })
  .refine((s) => (s.scope === 'project' ? s.projectId !== null : s.projectId === null), {
    message: 'Skills de projeto exigem projectId; skills globais não podem ter projectId.',
  });
export type SaveSkillInput = z.input<typeof SaveSkillInputSchema>;

// ---------------------------------------------------------------------------
// Servidores MCP
// ---------------------------------------------------------------------------

export const McpTransportSchema = z.enum(['stdio', 'http', 'sse']);
export type McpTransport = z.infer<typeof McpTransportSchema>;

/** HTTP e SSE. STDIO continua nas variáveis de ambiente. https://modelcontextprotocol.io/specification/2025-06-18/basic/authorization */
export const McpAuthSchema = z.enum(['none', 'bearer', 'oauth']);
export type McpAuth = z.infer<typeof McpAuthSchema>;

/** Porta fixa para o Client ID manual poder cadastrar o redirect exato (RFC 8252 aceita loopback). */
export const MCP_OAUTH_REDIRECT_URI = 'http://127.0.0.1:47831/callback';

export const McpScopeSchema = z.enum(['global', 'project']);
export type McpScope = z.infer<typeof McpScopeSchema>;

const McpEnvSchema = z.record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/), z.string().max(16_000)).default({});
const McpHeaderSchema = z.record(z.string().regex(/^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/), z.string().max(16_000)).default({});

export const McpServerSchema = z.object({
  id: IdSchema,
  name: z.string().min(1).max(120),
  description: z.string().max(2000).default(''),
  transport: McpTransportSchema,
  command: z.string().max(2000).default(''),
  args: z.array(z.string().max(2000)).max(64).default([]),
  env: McpEnvSchema,
  url: z.string().max(2000).default(''),
  headers: McpHeaderSchema,
  auth: McpAuthSchema.default('none'),
  /** Só vem preenchido quando a autenticação é Bearer. OAuth não devolve o access token. */
  bearerToken: z.string().max(16_000).default(''),
  oauthClientId: z.string().max(2000).default(''),
  oauthConnected: z.boolean().default(false),
  scope: McpScopeSchema,
  projectId: IdSchema.nullable(),
  createdAt: IsoDateSchema,
  updatedAt: IsoDateSchema,
});
export type McpServer = z.infer<typeof McpServerSchema>;

export const SaveMcpInputSchema = z
  .object({
    id: IdSchema.optional(),
    name: z.string().trim().min(1).max(120),
    description: z.string().max(2000).default(''),
    transport: McpTransportSchema,
    command: z.string().max(2000).default(''),
    args: z.array(z.string().max(2000)).max(64).default([]),
    env: McpEnvSchema,
    url: z.string().max(2000).default(''),
    headers: McpHeaderSchema,
    auth: McpAuthSchema.default('none'),
    bearerToken: z.string().max(16_000).default(''),
    oauthClientId: z.string().max(2000).default(''),
    /** Concessão em memória do processo principal, depois que o navegador autorizou. Não vai para o banco. */
    oauthGrantId: z.string().min(1).max(80).optional(),
    scope: McpScopeSchema,
    projectId: IdSchema.nullable().default(null),
  })
  .refine((server) => (server.scope === 'project' ? server.projectId !== null : server.projectId === null), 'MCP de projeto exige projectId; MCP global não pode ter projectId.')
  .refine((server) => server.transport !== 'stdio' || server.command.trim() !== '', 'Informe o executável.')
  .refine((server) => server.transport === 'stdio' || /^https?:\/\//i.test(server.url.trim()), 'Informe uma URL http ou https.')
  .refine((server) => server.transport !== 'stdio' || server.auth === 'none', 'STDIO usa variáveis de ambiente.')
  .refine((server) => server.transport === 'stdio' || server.auth !== 'bearer' || server.bearerToken.trim() !== '', 'Informe o token.')
  .refine((server) => !/[\r\n]/.test(server.bearerToken), 'O token não pode ter quebra de linha.');
export type SaveMcpInput = z.input<typeof SaveMcpInputSchema>;

export const McpToolInfoSchema = z.object({
  name: z.string().min(1).max(200),
  description: z.string().max(2000).default(''),
});
export type McpToolInfo = z.infer<typeof McpToolInfoSchema>;

/** Configuração usada só para o teste de conexão, sem gravar o servidor. */
export const McpTestInputSchema = z
  .object({
    transport: McpTransportSchema,
    command: z.string().max(2000).default(''),
    args: z.array(z.string().max(2000)).max(64).default([]),
    env: McpEnvSchema,
    url: z.string().max(2000).default(''),
    headers: McpHeaderSchema,
    auth: McpAuthSchema.default('none'),
    bearerToken: z.string().max(16_000).default(''),
    serverId: IdSchema.optional(),
    oauthGrantId: z.string().min(1).max(80).optional(),
  })
  .refine((server) => server.transport !== 'stdio' || server.command.trim() !== '', 'Informe o executável.')
  .refine((server) => server.transport === 'stdio' || /^https?:\/\//i.test(server.url.trim()), 'Informe uma URL http ou https.')
  .refine((server) => server.transport !== 'stdio' || server.auth === 'none', 'STDIO usa variáveis de ambiente.')
  .refine((server) => server.transport === 'stdio' || server.auth !== 'bearer' || server.bearerToken.trim() !== '', 'Informe o token.')
  .refine((server) => !/[\r\n]/.test(server.bearerToken), 'O token não pode ter quebra de linha.');
export type McpTestInput = z.infer<typeof McpTestInputSchema>;

export const McpTestResultSchema = z.object({
  ok: z.boolean(),
  message: z.string(),
  tools: z.array(McpToolInfoSchema),
});
export type McpTestResult = z.infer<typeof McpTestResultSchema>;

export const McpAuthorizeInputSchema = z
  .object({
    url: z.string().trim().min(1).max(2000),
    clientId: z.string().trim().max(2000).default(''),
  })
  .refine((input) => /^https?:\/\//i.test(input.url), 'Informe uma URL http ou https.');
export type McpAuthorizeInput = z.infer<typeof McpAuthorizeInputSchema>;

/** O access token fica no processo principal. A interface só recebe o identificador da concessão. */
export const McpAuthorizeResultSchema = z.object({
  grantId: z.string().min(1).max(80),
  clientId: z.string().min(1).max(2000),
});
export type McpAuthorizeResult = z.infer<typeof McpAuthorizeResultSchema>;

// ---------------------------------------------------------------------------
// Tarefas (modelo interno normalizado)
// ---------------------------------------------------------------------------

export const TaskStatusSchema = z.enum(['todo', 'in_progress', 'in_review', 'done', 'blocked', 'cancelled']);
export type TaskStatus = z.infer<typeof TaskStatusSchema>;

export const TaskSourceSchema = z.enum(['local', 'azure_devops', 'linear', 'jira']);
export type TaskSource = z.infer<typeof TaskSourceSchema>;

/** Como a tarefa é executada quando uma automação pede para executá-la. */
export const TaskExecutionKindSchema = z.enum(['workflow', 'agent', 'chat']);
export type TaskExecutionKind = z.infer<typeof TaskExecutionKindSchema>;

/** Colunas iniciais de cada projeto. Outras colunas são criadas no board. */
export const DEFAULT_BOARD_COLUMNS = ['Backlog', 'Planejamento', 'Executando', 'Testes', 'Concluída', 'Arquivadas'] as const;

export function isBacklogColumn(name: string): boolean {
  return name.trim().toLocaleLowerCase('pt-BR') === 'backlog';
}

export function isArchivedColumn(name: string): boolean {
  return name.trim().toLocaleLowerCase('pt-BR') === 'arquivadas';
}

export const COLUMN_ICONS = ['circle', 'circle-dot', 'square', 'terminal', 'code', 'bug', 'git-merge', 'check', 'flag', 'list', 'eye', 'play'] as const;
export const ColumnIconSchema = z.enum(COLUMN_ICONS);
export type ColumnIcon = z.infer<typeof ColumnIconSchema>;

/** Cores oferecidas no gerenciamento. Uma cor fora da lista também é aceita, se for #rrggbb. */
export const COLUMN_COLORS = ['#8b98a8', '#ef5d5d', '#f97316', '#e3a33b', '#eab308', '#3fb97a', '#14b8a6', '#4fb3e8', '#5b8cff', '#a78bfa', '#ec4899'] as const;

export const HexColorSchema = z.string().regex(/^#[0-9a-fA-F]{6}$/);

/** `auto` usa a permissão gravada no agente. Os outros valores substituem essa permissão. */
export const ColumnPermissionModeSchema = z.enum(['auto', 'read_only', 'workspace_write', 'full_access']);

/** Destino especial: a coluna que vem depois desta no quadro. */
export const NEXT_COLUMN_TARGET = 'next';

/** Casa com qualquer resultado da execução. */
export const ANY_AUTOMATION_STATUS = 'any';

/** Resultado da execução que dispara a automação. */
export const COLUMN_AUTOMATION_STATUSES = ['success', 'error', 'approval', 'timed_out', 'cancelled', 'waiting_input'] as const;
export const ColumnAutomationStatusSchema = z.enum(COLUMN_AUTOMATION_STATUSES);
export type ColumnAutomationStatus = z.infer<typeof ColumnAutomationStatusSchema>;
export const ColumnAutomationMatchSchema = z.union([z.literal(ANY_AUTOMATION_STATUS), ColumnAutomationStatusSchema]);
export type ColumnAutomationMatch = z.infer<typeof ColumnAutomationMatchSchema>;

export const COLUMN_AUTOMATION_TRIGGERS = ['task_entered', 'task_completed', 'task_left'] as const;
export const COLUMN_AUTOMATION_ACTIONS = ['execute_task', 'send_agent_message', 'desktop_notification', 'move_to_column'] as const;

/**
 * Automação da coluna. Automações antigas não tinham o interruptor de status nem título da notificação:
 * o status gravado continua valendo, e a notificação sem texto ganha um título padrão.
 */
export const ColumnAutomationSchema = z.preprocess((input) => {
  if (!input || typeof input !== 'object') return input;
  const row = { ...(input as Record<string, unknown>) };
  if (!Object.prototype.hasOwnProperty.call(row, 'statusEnabled')) row.statusEnabled = typeof row.status === 'string';
  if (row.action === 'desktop_notification' && typeof row.title !== 'string') {
    row.title = row.trigger === 'task_left' ? 'Tarefa saiu da coluna' : 'Tarefa entrou na coluna';
    if (typeof row.body !== 'string') row.body = 'A tarefa mudou de coluna.';
  }
  return row;
}, z.object({
  id: IdSchema,
  enabled: z.boolean().default(true),
  trigger: z.enum(COLUMN_AUTOMATION_TRIGGERS),
  statusEnabled: z.boolean().default(false),
  status: ColumnAutomationMatchSchema.default('any'),
  action: z.enum(COLUMN_AUTOMATION_ACTIONS),
  message: z.string().max(20_000).default(''),
  title: z.string().max(120).default(''),
  body: z.string().max(4_000).default(''),
  /** `next` move para a coluna seguinte. Os outros valores são o id de uma coluna do projeto. */
  targetColumnId: z.union([z.literal(NEXT_COLUMN_TARGET), IdSchema]).default(NEXT_COLUMN_TARGET),
}));
export type ColumnAutomation = z.infer<typeof ColumnAutomationSchema>;
export type ColumnPermissionMode = z.infer<typeof ColumnPermissionModeSchema>;

export const DEFAULT_COLUMN_APPEARANCE: Record<(typeof DEFAULT_BOARD_COLUMNS)[number], { icon: ColumnIcon; color: string }> = {
  Backlog: { icon: 'circle', color: '#8b98a8' },
  Planejamento: { icon: 'list', color: '#5b8cff' },
  Executando: { icon: 'terminal', color: '#f97316' },
  Testes: { icon: 'bug', color: '#3fb97a' },
  Concluída: { icon: 'check', color: '#14b8a6' },
  Arquivadas: { icon: 'flag', color: '#8b98a8' },
};

export const BoardColumnSchema = z.object({
  id: IdSchema,
  projectId: IdSchema,
  name: z.string().min(1).max(80),
  description: z.string().max(500).default(''),
  icon: ColumnIconSchema.default('circle'),
  color: HexColorSchema,
  position: z.number().int().nonnegative(),
  /** Coluna inicial do quadro. Continua protegida mesmo se o nome deixar de ser Backlog. */
  backlog: z.boolean().default(false),
  /** Coluna de tarefas arquivadas. Continua protegida e no fim, mesmo se o nome mudar. */
  archived: z.boolean().default(false),
  /**
   * Nome padrão usado para ligar a coluna a um estado da tarefa.
   * Não muda quando a coluna é renomeada. Nulo nas colunas criadas pelo usuário.
   */
  statusKey: z.string().max(80).nullable().default(null),
  handoffContext: z.boolean().default(false),
  /** Ao entrar nesta coluna, esconde o indicador da execução anterior. */
  clearStatus: z.boolean().default(false),
  automations: z.array(ColumnAutomationSchema).max(8).default([]),
});
export type BoardColumn = z.infer<typeof BoardColumnSchema>;

export const UpdateBoardColumnInputSchema = z.object({
  id: IdSchema,
  name: z.string().trim().min(1).max(80),
  description: z.string().trim().max(500).default(''),
  icon: ColumnIconSchema,
  color: HexColorSchema,
  handoffContext: z.boolean().default(false),
  clearStatus: z.boolean().default(false),
  automations: z.array(ColumnAutomationSchema).max(8).default([]),
});
export type UpdateBoardColumnInput = z.output<typeof UpdateBoardColumnInputSchema>;

export const TaskSchema = z.object({
  id: IdSchema,
  source: TaskSourceSchema,
  /** Número visível das tarefas locais. Nulo nas tarefas importadas. */
  localNumber: z.number().int().positive().nullable(),
  externalTaskId: IdSchema.nullable(),
  externalKey: z.string().nullable(),
  title: z.string().min(1).max(500),
  description: z.string().max(200_000).default(''),
  status: TaskStatusSchema,
  /** Coluna do board do projeto. Nulo quando a tarefa ainda não está num projeto. */
  columnId: IdSchema.nullable(),
  externalState: z.string().nullable(),
  assignee: z.string().nullable(),
  labels: z.array(z.string()).default([]),
  acceptanceCriteria: z.string().default(''),
  url: z.string().nullable(),
  projectId: IdSchema.nullable(),
  workflowId: IdSchema.nullable(),
  /** Workflow ou agente. Nulo em tarefas antigas, até serem editadas. */
  executionKind: TaskExecutionKindSchema.nullable().default(null),
  agentId: IdSchema.nullable().default(null),
  /** Assistente e modelo do chat. Vazios nos outros tipos. */
  adapterId: z.string().max(80).default(''),
  model: z.string().max(120).default(''),
  /** Conta isolada do chat. Nula até o usuário escolher. */
  accountId: IdSchema.nullable().default(null),
  /** Ordem do cartão dentro da coluna. */
  boardPosition: z.number().int().min(0),
  /** Execuções anteriores a este instante deixam de aparecer no cartão. */
  statusResetAt: IsoDateSchema.nullable(),
  createdAt: IsoDateSchema,
  updatedAt: IsoDateSchema,
});
export type Task = z.infer<typeof TaskSchema>;

export const SaveTaskInputSchema = z.object({
  id: IdSchema.optional(),
  title: z.string().min(1).max(500),
  description: z.string().max(200_000).default(''),
  status: TaskStatusSchema.default('todo'),
  columnId: IdSchema.nullable().optional(),
  labels: z.array(z.string()).default([]),
  acceptanceCriteria: z.string().default(''),
  projectId: IdSchema.nullable().default(null),
  workflowId: IdSchema.nullable().default(null),
  executionKind: TaskExecutionKindSchema.nullable().default(null),
  agentId: IdSchema.nullable().default(null),
  /** Omitir mantém o modelo já gravado. Vazio só quando o formulário envia vazio. */
  adapterId: z.string().max(80).optional(),
  model: z.string().max(120).optional(),
  /** Omitir mantém a conta já gravada. */
  accountId: IdSchema.nullable().optional(),
  /** Posição entre os cartões da coluna. Omitir mantém a ordem atual. */
  boardIndex: z.number().int().min(0).max(5000).optional(),
});
export type SaveTaskInput = z.input<typeof SaveTaskInputSchema>;

export const TaskFilterSchema = z.object({
  source: TaskSourceSchema.optional(),
  status: TaskStatusSchema.optional(),
  projectId: IdSchema.optional(),
  search: z.string().max(200).optional(),
});
export type TaskFilter = z.input<typeof TaskFilterSchema>;
