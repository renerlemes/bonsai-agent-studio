import type { AdapterStatus, AssistantAccount } from '@bonsai-agent-studio/contracts';
import { ASSISTANT_MODELS, assistantConfigured, type AssistantModel } from './assistant-models';
import { enabledAssistants } from './listed-assistants';
import type { MenuSelectOption } from './ui';

const SETUP_LABEL = 'Necessário configuração';
/** A CLI escolhe o modelo. Este id não vai para a flag `--model`. */
export const AUTO_MODEL_ID = 'auto';
const AUTO_DESCRIPTION = 'Escolhe conforme o contexto';

function catalog(assistant: AdapterStatus): readonly AssistantModel[] {
  return assistant.models.length > 0 ? assistant.models : (ASSISTANT_MODELS[assistant.adapterId] ?? []);
}

/** Modelos que o app oferece para o assistente, sem a opção Auto. */
export function assistantModels(assistant: AdapterStatus): readonly AssistantModel[] {
  return catalog(assistant);
}

function withAuto(models: readonly AssistantModel[]): AssistantModel[] {
  const current = models.find((item) => item.id === AUTO_MODEL_ID);
  return [{ id: AUTO_MODEL_ID, label: 'Auto', description: current?.description ?? AUTO_DESCRIPTION }, ...models.filter((item) => item.id !== AUTO_MODEL_ID)];
}

/** Mesma lista do chat: assistente e modelo, no formato `adapterId:modelId`. */
export function modelChoices(statuses: readonly AdapterStatus[] | undefined): MenuSelectOption[] {
  return enabledAssistants(statuses).flatMap((assistant) => {
    if (!assistantConfigured(assistant)) {
      return [{ id: `${assistant.adapterId}:setup`, label: SETUP_LABEL, group: assistant.displayName, disabled: true }];
    }
    return withAuto(catalog(assistant)).map((item) => ({
      id: `${assistant.adapterId}:${item.id}`,
      label: item.label,
      closedLabel: `${assistant.displayName} - ${item.label}`,
      description: item.description,
      group: assistant.displayName,
    }));
  });
}

/** Contas agrupadas pelo assistente. O id é o da conta. */
export function accountChoices(statuses: readonly AdapterStatus[] | undefined, accounts: readonly AssistantAccount[] | undefined): MenuSelectOption[] {
  const list = accounts ?? [];
  return enabledAssistants(statuses).flatMap((assistant) => {
    const own = list.filter((account) => account.adapterId === assistant.adapterId).sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
    if (!assistant.installed || own.length === 0) {
      return [{ id: `${assistant.adapterId}:setup`, label: SETUP_LABEL, group: assistant.displayName, disabled: true }];
    }
    return own.map((account) => {
      const locked = account.auth === 'unauthenticated';
      return {
        id: account.id,
        label: account.name,
        closedLabel: `${assistant.displayName} · ${account.name}`,
        group: assistant.displayName,
        disabled: locked,
        title: locked ? 'Conta sem autenticação' : undefined,
      };
    });
  });
}

/** Modelos do assistente da conta escolhida. Auto fica sempre no topo. */
export function adapterModelChoices(statuses: readonly AdapterStatus[] | undefined, adapterId: string | undefined): MenuSelectOption[] {
  const assistant = enabledAssistants(statuses).find((item) => item.adapterId === adapterId);
  if (!assistant?.installed) return [];
  return withAuto(catalog(assistant)).map((item) => ({
    id: item.id,
    label: item.label,
    description: item.description,
  }));
}

export function chatModelValue(adapterId: string, model: string): string {
  return adapterId && model ? `${adapterId}:${model}` : '';
}

export function splitChatModel(value: string): { adapterId: string; model: string } | null {
  const separator = value.indexOf(':');
  if (separator <= 0) return null;
  const adapterId = value.slice(0, separator);
  const model = value.slice(separator + 1);
  if (!adapterId || !model || model === 'setup') return null;
  return { adapterId, model };
}
