import type { IpcChannel, IpcEventName, IpcEvents, IpcInput, IpcOutputs } from '@bonsai-agent-studio/contracts';

export class ApiError extends Error {
  constructor(
    message: string,
    readonly code: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

/** Chama o processo principal; lança ApiError quando o resultado não é ok. */
export async function call<C extends IpcChannel>(channel: C, input?: IpcInput<C>): Promise<IpcOutputs[C]> {
  const result = await window.bonsaiAgentStudio.invoke(channel, input);
  if (!result.ok) throw new ApiError(result.error.message, result.error.code);
  return result.data;
}

export function subscribe<E extends IpcEventName>(event: E, listener: (payload: IpcEvents[E]) => void): () => void {
  return window.bonsaiAgentStudio.on(event, listener);
}

export const errorMessage = (err: unknown): string => (err instanceof Error ? err.message : String(err));
