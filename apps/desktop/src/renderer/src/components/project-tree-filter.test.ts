import { describe, expect, it } from 'vitest';
import { filterProjectTree } from './project-tree-filter';

const groups = [
  { id: 'g1', name: 'Contoso' },
  { id: 'g2', name: 'Outro produto' },
];
const projects = [
  { name: 'contoso-web', groupId: 'g1' },
  { name: 'contoso-api', groupId: 'g1' },
  { name: 'avulso', groupId: null },
];

describe('filterProjectTree', () => {
  it('sem texto mostra todos os grupos e projetos', () => {
    const result = filterProjectTree(groups, projects, '  ');
    expect(result.groups.map((g) => g.group.name)).toEqual(['Contoso', 'Outro produto']);
    expect(result.groups[0]?.projects.map((p) => p.name)).toEqual(['contoso-web', 'contoso-api']);
    expect(result.ungrouped.map((p) => p.name)).toEqual(['avulso']);
  });

  it('filtra pelo nome do projeto e esconde grupos sem correspondência', () => {
    const result = filterProjectTree(groups, projects, 'API');
    expect(result.groups.map((g) => g.group.name)).toEqual(['Contoso']);
    expect(result.groups[0]?.projects.map((p) => p.name)).toEqual(['contoso-api']);
    expect(result.ungrouped).toEqual([]);
  });

  it('nome do grupo mostra todos os projetos dele, ignorando acento', () => {
    const result = filterProjectTree([{ id: 'g', name: 'Ação' }], [{ name: 'site', groupId: 'g' }], 'acao');
    expect(result.groups[0]?.projects.map((p) => p.name)).toEqual(['site']);
  });
});
