import { z } from 'zod';

/**
 * Política de segurança. Regras de precedência (ver docs/ARCHITECTURE.md):
 * a configuração de projeto só pode tornar a política MAIS restritiva.
 */
export const SecurityPolicySchema = z.object({
  /** Executáveis permitidos para nós de comando (nome base, sem extensão). */
  allowedExecutables: z.array(z.string().min(1).max(120)).default(['git', 'node', 'npm', 'pnpm', 'npx']),
  /** Padrões (substring, case-insensitive, sobre "exe arg1 arg2") que exigem aprovação humana. */
  sensitiveCommandPatterns: z
    .array(z.string().min(1).max(200))
    .default(['git push', 'git reset --hard', 'git clean', 'rm -rf', 'rmdir', 'del ', 'format', 'npm publish', 'pnpm publish']),
  /** Desabilita completamente nós de comando arbitrário. */
  allowCommandNodes: z.boolean().default(true),
  /** Modo máximo de permissão que um agente pode receber. */
  maxAgentPermission: z.enum(['read_only', 'workspace_write', 'full_access']).default('workspace_write'),
  maxConcurrentRuns: z.number().int().min(1).max(16).default(2),
  maxConcurrentProcesses: z.number().int().min(1).max(32).default(4),
  /** Redigir segredos conhecidos e padrões de tokens nos logs. */
  redactSecretsInLogs: z.boolean().default(true),
});
export type SecurityPolicy = z.infer<typeof SecurityPolicySchema>;

export const GlobalSettingsSchema = z.object({
  schemaVersion: z.literal(1).default(1),
  theme: z.enum(['dark', 'light', 'system']).default('light'),
  color: z
    .enum(['gray', 'brown', 'blue'])
    .default('gray')
    .transform((value) => (value === 'blue' ? 'gray' : value)),
  /** A introdução de abertura já foi concluída ou pulada. */
  introCompleted: z.boolean().default(false),
  /** Notificação do sistema quando o chat termina ou pede atenção. */
  chatNotifications: z.boolean().default(true),
  /** Um chat novo cria uma tarefa no quadro do projeto. */
  chatCreatesTask: z.boolean().default(false),
  /** O que o botão X da janela faz. */
  closeAction: z.enum(['quit', 'minimize']).default('minimize'),
  security: SecurityPolicySchema.default(SecurityPolicySchema.parse({})),
  defaultAdapterId: z.string().default('codex-cli'),
  /** Caminhos explícitos de executáveis por adapter (opcional). */
  adapterExecutables: z.record(z.string(), z.string()).default({}),
  /** Assistentes desativados em Configurações. Não aparecem nas escolhas e não executam. */
  disabledAdapters: z.array(z.string()).default([]),
  /** Modelos ativos por assistente, depois que o usuário mexe nos botões. Sem entrada vale o padrão do assistente. */
  enabledModels: z.record(z.string(), z.array(z.string().max(120))).default({}),
});
export type GlobalSettings = z.infer<typeof GlobalSettingsSchema>;

/** Configuração específica do projeto (arquivo `.bonsai-agent-studio/config.json` ou banco). */
export const ProjectSettingsSchema = z.object({
  schemaVersion: z.literal(1).default(1),
  security: z
    .object({
      allowedExecutables: z.array(z.string()).optional(),
      sensitiveCommandPatterns: z.array(z.string()).optional(),
      allowCommandNodes: z.boolean().optional(),
      maxAgentPermission: z.enum(['read_only', 'workspace_write', 'full_access']).optional(),
      maxConcurrentProcesses: z.number().int().min(1).max(32).optional(),
    })
    .default({}),
  defaultWorkflowId: z.string().nullable().default(null),
  /** Coluna do quadro que recebe a tarefa criada por um chat novo. Nulo usa a coluna inicial. */
  chatColumnId: z.string().nullable().default(null),
  /** Chat e workflows esperam a pasta ficar livre. Falso deixa vários agentes ao mesmo tempo. */
  exclusiveWorkspace: z.boolean().default(false),
});
export type ProjectSettings = z.infer<typeof ProjectSettingsSchema>;
