import { ZodError } from 'zod';
import { ipcContract, type IpcChannel, type IpcResult } from '@bonsai-agent-studio/contracts';
import type { SecretRedactor } from '@bonsai-agent-studio/agent-runtime';
import type { Handlers } from './handlers';

const isChannel = (value: unknown): value is IpcChannel => typeof value === 'string' && Object.hasOwn(ipcContract, value);

/** Código de erro estável para a interface, sem expor stack traces. */
function errorCode(err: unknown): string {
  if (err instanceof ZodError) return 'VALIDATION';
  if (err && typeof err === 'object' && 'code' in err && typeof err.code === 'string') return err.code;
  if (err instanceof Error) {
    switch (err.name) {
      case 'NotFoundError':
        return 'NOT_FOUND';
      case 'ConflictError':
        return 'CONFLICT';
      case 'SecretStorageUnavailableError':
        return 'SECRET_STORAGE_UNAVAILABLE';
      case 'PathAccessError':
        return 'PATH_DENIED';
    }
  }
  return 'INTERNAL';
}

/**
 * Valida o canal e a entrada (zod) e executa o handler.
 * Mensagens de erro passam pelo redator de segredos antes de chegar à interface.
 */
export async function dispatch(handlers: Handlers, redactor: SecretRedactor, channel: unknown, rawInput: unknown): Promise<IpcResult<unknown>> {
  if (!isChannel(channel)) return { ok: false, error: { message: 'Canal IPC desconhecido.', code: 'UNKNOWN_CHANNEL' } };
  try {
    const input: unknown = ipcContract[channel].parse(rawInput ?? undefined);
    const handler = handlers[channel] as (i: unknown) => unknown;
    const data = await handler(input);
    return { ok: true, data };
  } catch (err) {
    if (err instanceof ZodError) {
      return {
        ok: false,
        error: {
          message: `Dados inválidos: ${err.issues.map((i) => `${i.path.join('.') || '(raiz)'}: ${i.message}`).join('; ')}`,
          code: 'VALIDATION',
          issues: err.issues.map((i) => ({ path: i.path.map(String), message: i.message })),
        },
      };
    }
    const message = err instanceof Error ? err.message : String(err);
    return { ok: false, error: { message: redactor.redact(message), code: errorCode(err) } };
  }
}
