import type { ConnectionTestResult, NormalizedExternalTask, TaskProviderId } from '@bonsai-agent-studio/contracts';

export type FetchLike = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<{
  ok: boolean;
  status: number;
  statusText: string;
  json(): Promise<unknown>;
  text(): Promise<string>;
}>;

export interface ProviderContext {
  config: Record<string, string>;
  /** Segredo decifrado em memória (token/PAT/API key). Nunca deve ser logado. */
  secret: string;
  fetch: FetchLike;
  signal?: AbortSignal;
}

export interface ExternalProjectInfo {
  externalId: string;
  key: string | null;
  name: string;
  url: string | null;
  raw: unknown;
}

export interface ExternalTaskWithRaw {
  task: NormalizedExternalTask;
  raw: unknown;
}

export interface ConfigField {
  key: string;
  label: string;
  placeholder: string;
  required: boolean;
}

/** Adapter de plataforma de tarefas. Leitura apenas nesta fase. */
export interface TaskProvider {
  id: TaskProviderId;
  displayName: string;
  docsUrl: string;
  configFields: ConfigField[];
  secretLabel: string;
  /** Validado contra a API real com credenciais? */
  verifiedAgainstRealApi: boolean;
  testConnection(ctx: ProviderContext): Promise<ConnectionTestResult>;
  listProjects(ctx: ProviderContext): Promise<ExternalProjectInfo[]>;
  listTasks(ctx: ProviderContext, opts: { projectExternalId?: string; iterationPath?: string; limit: number }): Promise<ExternalTaskWithRaw[]>;
}

export class ProviderError extends Error {
  readonly code = 'PROVIDER_ERROR';
  constructor(
    message: string,
    readonly status: number | null = null,
  ) {
    super(message);
    this.name = 'ProviderError';
  }
}

export async function requestJson(ctx: ProviderContext, url: string, init: { method?: string; headers: Record<string, string>; body?: string }): Promise<unknown> {
  const res = await ctx.fetch(url, { ...init, signal: ctx.signal });
  if (!res.ok) {
    let detail = '';
    try {
      detail = (await res.text()).slice(0, 300);
    } catch {
      detail = '';
    }
    if (res.status === 401 || res.status === 403) throw new ProviderError(`Autenticação recusada (${res.status}). Verifique o token e as permissões.`, res.status);
    throw new ProviderError(`Requisição falhou: ${res.status} ${res.statusText}${detail ? ` — ${detail}` : ''}`, res.status);
  }
  return res.json();
}

export function requireConfig(config: Record<string, string>, key: string, label: string): string {
  const v = (config[key] ?? '').trim();
  if (!v) throw new ProviderError(`Configuração obrigatória ausente: ${label}`);
  return v;
}

export const asObj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
export const asArr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
export const asStr = (v: unknown): string | null => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : null);

/** Remove tags HTML simples (descrições do Azure DevOps são HTML). */
export function htmlToText(html: string | null): string {
  if (!html) return '';
  return html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h\d)>/gi, '\n')
    .replace(/<li[^>]*>/gi, '- ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
