export interface TreeGroupRef {
  id: string;
  name: string;
}

export interface TreeProjectRef {
  name: string;
  groupId: string | null;
}

const fold = (value: string): string => value.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();

export interface FilteredTree<G extends TreeGroupRef, P extends TreeProjectRef> {
  groups: { group: G; projects: P[] }[];
  ungrouped: P[];
}

/**
 * Filtra a árvore pelo texto digitado.
 * Grupo cujo nome casa mostra todos os projetos dele; caso contrário, só os projetos cujo nome casa.
 */
export function filterProjectTree<G extends TreeGroupRef, P extends TreeProjectRef>(groups: readonly G[], projects: readonly P[], query: string): FilteredTree<G, P> {
  const q = fold(query.trim());
  const matches = (name: string): boolean => fold(name).includes(q);
  const visibleGroups = groups
    .map((group) => {
      const children = projects.filter((p) => p.groupId === group.id);
      if (!q || matches(group.name)) return { group, projects: children };
      return { group, projects: children.filter((p) => matches(p.name)) };
    })
    .filter((entry) => !q || matches(entry.group.name) || entry.projects.length > 0);
  const ungrouped = projects.filter((p) => !p.groupId && (!q || matches(p.name)));
  return { groups: visibleGroups, ungrouped };
}
