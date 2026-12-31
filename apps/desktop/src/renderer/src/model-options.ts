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

/** Todos os modelos conhecidos do assistente, ativos ou não, sem a opção Auto. Alimenta a lista de Assistentes. */
export function assistantModels(assistant: AdapterStatus): readonly AssistantModel[] {
  return catalog(assistant);
}

export function isModelEnabled(assistant: AdapterStatus, modelId: string): boolean {
  return assistant.enabledModels === null || assistant.enabledModels.includes(modelId);
}

/** Só os modelos ativos aparecem nas escolhas do chat, das tarefas e dos agentes. */
function offered(assistant: AdapterStatus): readonly AssistantModel[] {
  return catalog(assistant).filter((item) => isModelEnabled(assistant, item.id));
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
    return withAuto(offered(assistant)).map((item) => ({
      id: `${assistant.adapterId}:${item.id}`,
      label: item.label,
      closedLabel: `${assistant.displayName} - ${item.label}`,
      description: item.description,
      group: assistant.displayName,
    }));
  });
}

/** Contas autenticadas agrupadas pelo assistente. Assistente sem conta autenticada não aparece. O id é o da conta. */
export function accountChoices(statuses: readonly AdapterStatus[] | undefined, accounts: readonly AssistantAccount[] | undefined): MenuSelectOption[] {
  const list = accounts ?? [];
  const options = enabledAssistants(statuses).flatMap((assistant) => {
    if (!assistant.installed) return [];
    return list
      .filter((account) => account.adapterId === assistant.adapterId && account.auth === 'authenticated')
      .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'))
      .map((account) => ({
        id: account.id,
        label: account.name,
        closedLabel: `${assistant.displayName} · ${account.name}`,
        group: assistant.displayName,
      }));
  });
  if (options.length > 0 || !statuses) return options;
  return [{ id: 'setup', label: SETUP_LABEL, group: 'Assistentes', disabled: true }];
}

/** Modelos do assistente da conta escolhida. Auto fica sempre no topo. */
export function adapterModelChoices(statuses: readonly AdapterStatus[] | undefined, adapterId: string | undefined): MenuSelectOption[] {
  const assistant = enabledAssistants(statuses).find((item) => item.adapterId === adapterId);
  if (!assistant?.installed) return [];
  return withAuto(offered(assistant)).map((item) => ({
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
