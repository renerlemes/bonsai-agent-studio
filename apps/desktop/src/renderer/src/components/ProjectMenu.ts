export interface NamedGroup {
  id: string;
  name: string;
}

export const PROJECT_MENU_ACTIONS = [
  { id: 'open', label: 'Abrir pasta', danger: false },
  { id: 'settings', label: 'Configurações', danger: false },
  { id: 'rename', label: 'Renomear', danger: false },
  { id: 'delete', label: 'Excluir', danger: true },
] as const;

const byName = (a: NamedGroup, b: NamedGroup): number => a.name.localeCompare(b.name, 'pt-BR');

/** Grupos para os quais o projeto pode ir. O grupo atual não entra na lista. */
export function projectMoveTargets(groups: readonly NamedGroup[], currentGroupId: string | null): NamedGroup[] {
  return groups.filter((group) => group.id !== currentGroupId).sort(byName);
}

export function projectMenuHasMove(currentGroupId: string | null, destinations: readonly NamedGroup[]): boolean {
  return destinations.length > 0 || currentGroupId != null;
}
