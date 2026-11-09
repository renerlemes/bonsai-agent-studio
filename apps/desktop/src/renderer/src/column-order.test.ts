import { describe, expect, it } from 'vitest';
import { mergeColumnDrafts, shiftColumn, shiftNeighbor } from './column-order';

const ids = ['backlog', 'planejamento', 'executando', 'testes'];

describe('shiftColumn', () => {
  it('troca a coluna com a vizinha e mantém o backlog na frente', () => {
    expect(shiftColumn(ids, 'executando', -1, 'backlog')).toEqual(['backlog', 'executando', 'planejamento', 'testes']);
    expect(shiftColumn(ids, 'planejamento', 1, 'backlog')).toEqual(['backlog', 'executando', 'planejamento', 'testes']);
  });

  it('recusa tirar o backlog da primeira posição ou passar do fim', () => {
    expect(shiftColumn(ids, 'backlog', 1, 'backlog')).toBeNull();
    expect(shiftColumn(ids, 'planejamento', -1, 'backlog')).toBeNull();
    expect(shiftColumn(ids, 'testes', 1, 'backlog')).toBeNull();
    expect(shiftColumn(ids, 'planejamento', 1, undefined)).toBeNull();
  });
});

describe('shiftNeighbor', () => {
  it('troca o item com a vizinha e recusa passar das pontas', () => {
    expect(shiftNeighbor(['a', 'b', 'c'], 'b', -1)).toEqual(['b', 'a', 'c']);
    expect(shiftNeighbor(['a', 'b', 'c'], 'b', 1)).toEqual(['a', 'c', 'b']);
    expect(shiftNeighbor(['a', 'b', 'c'], 'a', -1)).toBeNull();
    expect(shiftNeighbor(['a', 'b', 'c'], 'c', 1)).toBeNull();
  });
});

describe('mergeColumnDrafts', () => {
  const server = [
    { id: 'a', name: 'A' },
    { id: 'b', name: 'B' },
    { id: 'c', name: 'C' },
  ];

  it('preserva a ordem local, acrescenta coluna nova e descarta a excluída', () => {
    const drafts = [
      { id: 'a', name: 'A' },
      { id: 'c', name: 'C' },
      { id: 'b', name: 'B antiga' },
    ];
    const latest = [
      { id: 'a', name: 'A' },
      { id: 'b', name: 'B' },
      { id: 'd', name: 'D' },
    ];
    expect(mergeColumnDrafts(latest, drafts, new Set(['b'])).map((column) => column.name)).toEqual(['A', 'B antiga', 'D']);
  });

  it('usa o servidor quando o campo não está sujo', () => {
    const drafts = [{ id: 'b', name: 'Rascunho' }, ...server.filter((column) => column.id !== 'b')];
    expect(mergeColumnDrafts(server, drafts, new Set()).find((column) => column.id === 'b')?.name).toBe('B');
  });
});
