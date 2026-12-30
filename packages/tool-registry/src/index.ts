import { z } from 'zod';
import type { PermissionMode, SecurityPolicy } from '@bonsai-agent-studio/contracts';

export type ToolRisk = 'low' | 'medium' | 'high';

export interface ToolDefinition {
  id: string;
  name: string;
  description: string;
  risk: ToolRisk;
  /** Permissão mínima de agente necessária. */
  requires: PermissionMode;
  /**
   * Como a restrição é aplicada. Para CLIs externas o Bonsai Agent Studio não intercepta chamadas internas;
   * a restrição é feita via flags/modo de permissão da própria CLI.
   */
  enforcement: 'cli_permission_mode' | 'bonsai_agent_studio';
}

export const TOOL_CATALOG: readonly ToolDefinition[] = [
  { id: 'fs.read', name: 'Ler arquivos', description: 'Ler arquivos do projeto.', risk: 'low', requires: 'read_only', enforcement: 'cli_permission_mode' },
  { id: 'fs.write', name: 'Editar arquivos', description: 'Criar e modificar arquivos no diretório do projeto.', risk: 'medium', requires: 'workspace_write', enforcement: 'cli_permission_mode' },
  { id: 'shell', name: 'Executar comandos', description: 'Executar comandos de terminal gerados pelo modelo (dentro da sandbox da CLI, quando existir).', risk: 'high', requires: 'workspace_write', enforcement: 'cli_permission_mode' },
  { id: 'network', name: 'Acesso à rede', description: 'Acesso à internet a partir de comandos do agente.', risk: 'high', requires: 'full_access', enforcement: 'cli_permission_mode' },
  { id: 'git.diff', name: 'Diff do Git', description: 'Consultar alterações via git status/diff (executado pelo Bonsai Agent Studio).', risk: 'low', requires: 'read_only', enforcement: 'bonsai_agent_studio' },
];

export function getTool(id: string): ToolDefinition | undefined {
  return TOOL_CATALOG.find((t) => t.id === id);
}

/** Validação de parâmetros de um comando explícito (nó de comando). */
export const CommandInvocationSchema = z.object({
  executable: z
    .string()
    .min(1)
    .max(260)
    .refine((v) => !/[|&;<>`$\r\n]/.test(v), 'Executável contém caracteres de shell não permitidos'),
  args: z.array(z.string().max(8000).refine((v) => !v.includes('\0'), 'Argumento contém byte nulo')).max(200),
  cwd: z.string().min(1),
});
export type CommandInvocation = z.infer<typeof CommandInvocationSchema>;

export function executableBaseName(executable: string): string {
  const base = executable.split(/[\\/]/).pop() ?? executable;
  return base.replace(/\.(exe|cmd|bat|com)$/i, '').toLowerCase();
}

export interface CommandDecision {
  allowed: boolean;
  requiresApproval: boolean;
  reasons: string[];
  commandLine: string;
}

/** Decide se um comando explícito pode rodar e se exige aprovação humana. */
export function evaluateCommand(policy: SecurityPolicy, invocation: CommandInvocation): CommandDecision {
  const reasons: string[] = [];
  const parsed = CommandInvocationSchema.safeParse(invocation);
  const commandLine = [invocation.executable, ...invocation.args].join(' ');
  if (!parsed.success) {
    return { allowed: false, requiresApproval: false, reasons: parsed.error.issues.map((i) => i.message), commandLine };
  }
  if (!policy.allowCommandNodes) {
    return { allowed: false, requiresApproval: false, reasons: ['Nós de comando estão desabilitados pela política de segurança.'], commandLine };
  }
  const base = executableBaseName(invocation.executable);
  const allowed = policy.allowedExecutables.map((e) => e.toLowerCase());
  if (!allowed.includes(base)) {
    return { allowed: false, requiresApproval: false, reasons: [`Executável "${base}" não está na lista de permitidos (${allowed.join(', ') || 'vazia'}).`], commandLine };
  }
  const normalized = `${base} ${invocation.args.join(' ')}`.toLowerCase();
  for (const pattern of policy.sensitiveCommandPatterns) {
    if (normalized.includes(pattern.toLowerCase())) reasons.push(`Corresponde ao padrão sensível "${pattern}"`);
  }
  return { allowed: true, requiresApproval: reasons.length > 0, reasons, commandLine };
}
