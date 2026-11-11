const TOKEN_PATTERNS: readonly RegExp[] = [
  /\bsk-(?:proj-|ant-)?[A-Za-z0-9_-]{16,}\b/g,
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/g,
  /\blin_(?:api|oauth)_[A-Za-z0-9]{20,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bAIza[0-9A-Za-z_-]{30,}\b/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
  /(\bBearer\s+)[A-Za-z0-9._~+/-]{16,}=*/gi,
  /(\b(?:api[_-]?key|token|secret|password|passwd|authorization)\b\s*[:=]\s*["']?)[^\s"']{8,}/gi,
];

export const REDACTED = '[REDACTED]';

/** Remove segredos conhecidos e padrões comuns de tokens de textos destinados a logs. */
export class SecretRedactor {
  private readonly known = new Set<string>();
  /** Quando falso, os logs ficam como foram emitidos. */
  enabled = true;

  addSecret(value: string | null | undefined): void {
    if (value && value.length >= 6) this.known.add(value);
  }

  redact(text: string): string {
    if (!this.enabled) return text;
    let out = text;
    for (const secret of this.known) {
      if (out.includes(secret)) out = out.split(secret).join(REDACTED);
    }
    for (const pattern of TOKEN_PATTERNS) {
      out = out.replace(pattern, (match, prefix: unknown) => (typeof prefix === 'string' && match.startsWith(prefix) ? `${prefix}${REDACTED}` : REDACTED));
    }
    return out;
  }

  redactValue<T>(value: T): T {
    if (typeof value === 'string') return this.redact(value) as T;
    if (Array.isArray(value)) return value.map((v) => this.redactValue(v)) as T;
    if (value && typeof value === 'object') {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(value)) out[k] = this.redactValue(v);
      return out as T;
    }
    return value;
  }
}

const SECRET_ENV_PATTERN = /(TOKEN|SECRET|PASSWORD|PASSWD|PRIVATE_KEY|API_KEY|APIKEY|CREDENTIAL|_PAT$|^AWS_|^AZURE_|^GH_|^GITHUB_|^NPM_)/i;

/**
 * Monta o ambiente do processo filho removendo variáveis com aparência de segredo,
 * exceto as explicitamente permitidas pelo adapter.
 */
export function buildChildEnv(base: NodeJS.ProcessEnv, allow: readonly string[] = [], extra: Record<string, string> = {}): Record<string, string> {
  const allowSet = new Set(allow.map((a) => a.toUpperCase()));
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(base)) {
    if (v === undefined) continue;
    if (SECRET_ENV_PATTERN.test(k) && !allowSet.has(k.toUpperCase())) continue;
    env[k] = v;
  }
  return { ...env, ...extra };
}
