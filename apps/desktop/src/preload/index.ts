import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import { IPC_CHANNELS, IPC_EVENT_CHANNEL_PREFIX, IPC_EVENT_NAMES, IPC_INVOKE_CHANNEL } from '@bonsai-agent-studio/contracts/ipc-constants';

const channels = new Set<string>(IPC_CHANNELS);
const events = new Set<string>(IPC_EVENT_NAMES);

/**
 * Ponte mínima: apenas `invoke` em canais da allowlist e assinatura de eventos conhecidos.
 * Nenhuma API do Node/Electron é exposta ao renderer.
 */
contextBridge.exposeInMainWorld('bonsaiAgentStudio', {
  invoke(channel: string, input?: unknown): Promise<unknown> {
    if (!channels.has(channel)) return Promise.reject(new Error(`Canal IPC não permitido: ${channel}`));
    return ipcRenderer.invoke(IPC_INVOKE_CHANNEL, channel, input);
  },
  on(event: string, listener: (payload: unknown) => void): () => void {
    if (!events.has(event)) throw new Error(`Evento IPC não permitido: ${event}`);
    const wrapped = (_e: IpcRendererEvent, payload: unknown): void => listener(payload);
    const name = `${IPC_EVENT_CHANNEL_PREFIX}${event}`;
    ipcRenderer.on(name, wrapped);
    return () => {
      ipcRenderer.removeListener(name, wrapped);
    };
  },
});
