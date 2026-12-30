/** O adapter existe, mas a tela de Assistentes não o oferece (sem instalação nem login no aplicativo). */
const HIDDEN_ASSISTANTS = new Set(['opencode']);

export function isListedAssistant(adapterId: string): boolean {
  return !HIDDEN_ASSISTANTS.has(adapterId);
}

/** Assistentes que podem ser escolhidos: os listados que não foram desativados em Configurações. */
export function enabledAssistants<T extends { adapterId: string; displayName: string; enabled?: boolean }>(items: readonly T[] | undefined): T[] {
  return listedAssistants(items).filter((item) => item.enabled !== false);
}

export function listedAssistants<T extends { adapterId: string; displayName: string }>(items: readonly T[] | undefined): T[] {
  return (items ?? []).filter((item) => isListedAssistant(item.adapterId)).sort((a, b) => a.displayName.localeCompare(b.displayName, 'pt-BR'));
}
