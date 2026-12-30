import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import {
  ProjectSettingsSchema,
  type PermissionMode,
  type ProjectSettings,
  type SecurityPolicy,
} from '@bonsai-agent-studio/contracts';

export const PROJECT_CONFIG_RELATIVE_PATH = path.join('.bonsai-agent-studio', 'config.json');

const PERMISSION_RANK: Record<PermissionMode, number> = { read_only: 0, workspace_write: 1, full_access: 2 };

export function minPermission(a: PermissionMode, b: PermissionMode): PermissionMode {
  return PERMISSION_RANK[a] <= PERMISSION_RANK[b] ? a : b;
}

export interface EffectiveSecurity {
  policy: SecurityPolicy;
  /** Tentativas de afrouxar a política global que foram ignoradas. */
  ignored: string[];
}

/**
 * Aplica uma camada de projeto sobre a política global.
 * Regra: camadas de projeto só podem RESTRINGIR. Nunca removem proteções globais.
 * - allowedExecutables: interseção
 * - sensitiveCommandPatterns: união
 * - allowCommandNodes: E lógico
 * - maxAgentPermission: o menor
 * - maxConcurrentProcesses: o menor
 */
export function applyProjectLayer(base: SecurityPolicy, layer: ProjectSettings['security'] | undefined, layerName: string): EffectiveSecurity {
  const ignored: string[] = [];
  if (!layer) return { policy: base, ignored };
  const policy: SecurityPolicy = { ...base };

  if (layer.allowedExecutables) {
    const allowed = new Set(base.allowedExecutables.map((e) => e.toLowerCase()));
    const requested = layer.allowedExecutables.map((e) => e.toLowerCase());
    for (const exe of requested) if (!allowed.has(exe)) ignored.push(`${layerName}: executável "${exe}" não está permitido globalmente`);
    policy.allowedExecutables = requested.filter((e) => allowed.has(e));
  }
  if (layer.sensitiveCommandPatterns) {
    policy.sensitiveCommandPatterns = [...new Set([...base.sensitiveCommandPatterns, ...layer.sensitiveCommandPatterns])];
  }
  if (layer.allowCommandNodes !== undefined) {
    if (layer.allowCommandNodes && !base.allowCommandNodes) ignored.push(`${layerName}: nós de comando estão desabilitados globalmente`);
    policy.allowCommandNodes = base.allowCommandNodes && layer.allowCommandNodes;
  }
  if (layer.maxAgentPermission) {
    if (PERMISSION_RANK[layer.maxAgentPermission] > PERMISSION_RANK[base.maxAgentPermission]) {
      ignored.push(`${layerName}: permissão "${layer.maxAgentPermission}" excede o limite global "${base.maxAgentPermission}"`);
    }
    policy.maxAgentPermission = minPermission(base.maxAgentPermission, layer.maxAgentPermission);
  }
  if (layer.maxConcurrentProcesses !== undefined) {
    if (layer.maxConcurrentProcesses > base.maxConcurrentProcesses) ignored.push(`${layerName}: concorrência acima do limite global`);
    policy.maxConcurrentProcesses = Math.min(base.maxConcurrentProcesses, layer.maxConcurrentProcesses);
  }
  return { policy, ignored };
}

/**
 * Precedência: global (aplicativo) → arquivo do repositório (.bonsai-agent-studio/config.json)
 * → configuração local do projeto (banco). Cada camada só restringe a anterior.
 */
export function resolveEffectiveSecurity(global: SecurityPolicy, fileLayer: ProjectSettings | null, localLayer: ProjectSettings | null): EffectiveSecurity {
  const a = applyProjectLayer(global, fileLayer?.security, 'arquivo do projeto');
  const b = applyProjectLayer(a.policy, localLayer?.security, 'configuração local do projeto');
  return { policy: b.policy, ignored: [...a.ignored, ...b.ignored] };
}

export function effectiveAgentPermission(agentMode: PermissionMode, policy: SecurityPolicy): PermissionMode {
  return minPermission(agentMode, policy.maxAgentPermission);
}

export interface ProjectFileConfigResult {
  settings: ProjectSettings | null;
  error: string | null;
  path: string;
}

/** Lê `.bonsai-agent-studio/config.json` do projeto. Arquivo inválido é reportado e ignorado (nunca afrouxa a política). */
export function loadProjectFileConfig(projectPath: string): ProjectFileConfigResult {
  const file = path.join(projectPath, PROJECT_CONFIG_RELATIVE_PATH);
  if (!existsSync(file)) return { settings: null, error: null, path: file };
  try {
    const parsed = ProjectSettingsSchema.safeParse(JSON.parse(readFileSync(file, 'utf8')));
    if (!parsed.success) return { settings: null, error: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '), path: file };
    return { settings: parsed.data, error: null, path: file };
  } catch (err) {
    return { settings: null, error: err instanceof Error ? err.message : String(err), path: file };
  }
}
