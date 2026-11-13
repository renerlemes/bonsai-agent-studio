import type { AdapterStatus } from '@agent-studio/contracts';
import { ASSISTANT_MODELS, assistantConfigured } from './assistant-models';
import { listedAssistants } from './listed-assistants';
import type { MenuSelectOption } from './ui';

const SETUP_LABEL = 'Necessário configuração';

/** Mesma lista do chat: assistente e modelo, no formato `adapterId:modelId`. */
export function modelChoices(statuses: readonly AdapterStatus[] | undefined): MenuSelectOption[] {
  return listedAssistants(statuses).flatMap((assistant) => {
    const models = assistant.models.length > 0 ? assistant.models : (ASSISTANT_MODELS[assistant.adapterId] ?? []);
    if (!assistantConfigured(assistant) || models.length === 0) {
      return [{ id: `${assistant.adapterId}:setup`, label: SETUP_LABEL, group: assistant.displayName, disabled: true }];
    }
    return models.map((item) => ({
      id: `${assistant.adapterId}:${item.id}`,
      label: item.label,
      closedLabel: `${assistant.displayName} - ${item.label}`,
      description: item.description,
      group: assistant.displayName,
    }));
  });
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
