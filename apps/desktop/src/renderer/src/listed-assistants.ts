/** O adapter existe, mas a tela de Assistentes não o oferece (sem instalação nem login no aplicativo). */
const HIDDEN_ASSISTANTS = new Set(['opencode']);

export function isListedAssistant(adapterId: string): boolean {
  return !HIDDEN_ASSISTANTS.has(adapterId);
}

export function listedAssistants<T extends { adapterId: string; displayName: string }>(items: readonly T[] | undefined): T[] {
  return (items ?? []).filter((item) => isListedAssistant(item.adapterId)).sort((a, b) => a.displayName.localeCompare(b.displayName, 'pt-BR'));
}
