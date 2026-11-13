/** Troca o item só com a vizinha. */
export function shiftNeighbor(ids: readonly string[], draggedId: string, direction: -1 | 1): string[] | null {
  const from = ids.indexOf(draggedId);
  const to = from + direction;
  if (from < 0 || to < 0 || to >= ids.length) return null;
  const next = [...ids];
  const current = next[from];
  const neighbor = next[to];
  if (!current || !neighbor) return null;
  next[from] = neighbor;
  next[to] = current;
  return next;
}

/** Troca a coluna só com a vizinha. O Backlog permanece no índice 0 e Arquivadas no fim. */
export function shiftColumn(ids: readonly string[], draggedId: string, direction: -1 | 1, backlogId: string | undefined, archivedId?: string): string[] | null {
  const from = ids.indexOf(draggedId);
  const to = from + direction;
  if (!backlogId || from < 1 || to < 1 || to >= ids.length) return null;
  if (archivedId && (draggedId === archivedId || ids[to] === archivedId)) return null;
  const next = [...ids];
  const current = next[from];
  const neighbor = next[to];
  if (!current || !neighbor || neighbor === backlogId) return null;
  next[from] = neighbor;
  next[to] = current;
  if (next[0] !== backlogId) return null;
  if (archivedId && ids.includes(archivedId) && next[next.length - 1] !== archivedId) return null;
  return next;
}

/** Mantém a ordem local ao chegar coluna nova ou ao sumir uma excluída. Campo sujo não volta para o valor do servidor. */
export function mergeColumnDrafts<T extends { id: string; backlog?: boolean; archived?: boolean }>(latest: readonly T[], drafts: readonly T[], dirtyIds: ReadonlySet<string>): T[] {
  const draftById = new Map(drafts.map((column) => [column.id, column]));
  const latestById = new Map(latest.map((column) => [column.id, column]));
  const orderedIds = [
    ...drafts.map((column) => column.id).filter((id) => latestById.has(id)),
    ...latest.map((column) => column.id).filter((id) => !draftById.has(id)),
  ];
  const merged = orderedIds.flatMap((id) => {
    const server = latestById.get(id);
    if (!server) return [];
    if (!dirtyIds.has(id)) return [server];
    return [draftById.get(id) ?? server];
  });
  const head = merged.filter((column) => column.backlog);
  const tail = merged.filter((column) => column.archived && !column.backlog);
  const middle = merged.filter((column) => !column.backlog && !column.archived);
  return [...head, ...middle, ...tail];
}

export function layoutCenter(element: HTMLElement, root: HTMLElement, axis: 'x' | 'y'): number {
  const origin = axis === 'x' ? root.getBoundingClientRect().left : root.getBoundingClientRect().top;
  const scroll = axis === 'x' ? root.scrollLeft : root.scrollTop;
  const offset = axis === 'x' ? element.offsetLeft : element.offsetTop;
  const size = axis === 'x' ? element.offsetWidth : element.offsetHeight;
  return origin - scroll + offset + size / 2;
}

export function rememberEdges(root: HTMLElement | null, selector: string, attribute: string, axis: 'x' | 'y', target: Map<string, number>) {
  target.clear();
  root?.querySelectorAll<HTMLElement>(selector).forEach((element) => {
    const id = element.getAttribute(attribute);
    if (!id) return;
    const box = element.getBoundingClientRect();
    target.set(id, axis === 'x' ? box.left : box.top);
  });
}

/** A mesma transição do board: 280ms, cubic-bezier(0.22, 1, 0.36, 1). */
export function slide(nodes: NodeListOf<HTMLElement> | undefined, before: Map<string, number>, axis: 'x' | 'y', attribute: string) {
  if (!nodes || before.size === 0) return;
  const snapshot = new Map(before);
  before.clear();
  nodes.forEach((element) => {
    const id = element.getAttribute(attribute);
    const previous = id ? snapshot.get(id) : undefined;
    if (previous == null) return;
    element.getAnimations().forEach((animation) => animation.cancel());
    const now = axis === 'x' ? element.getBoundingClientRect().left : element.getBoundingClientRect().top;
    const delta = previous - now;
    if (Math.abs(delta) < 1) return;
    element.animate(
      [{ transform: axis === 'x' ? `translate3d(${delta}px, 0, 0)` : `translate3d(0, ${delta}px, 0)` }, { transform: 'translate3d(0, 0, 0)' }],
      { duration: 280, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' },
    );
  });
}
