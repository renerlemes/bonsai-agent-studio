import { describe, expect, it } from 'vitest';
import { PROJECT_MENU_ACTIONS, projectMenuHasMove, projectMoveTargets } from './project-menu';

describe('project menu', () => {
  it('mantém a ordem Renomear, Abrir pasta, Configurações e Excluir', () => {
    expect(PROJECT_MENU_ACTIONS.map((action) => action.label)).toEqual(['Renomear', 'Abrir pasta', 'Configurações', 'Excluir']);
    expect(PROJECT_MENU_ACTIONS.find((action) => action.id === 'delete')?.danger).toBe(true);
  });

  it('lista os outros grupos em ordem e omite o grupo atual', () => {
    const targets = projectMoveTargets(
      [
        { id: 'b', name: 'Beta' },
        { id: 'a', name: 'Alfa' },
        { id: 'c', name: 'Contoso' },
      ],
      'b',
    );
    expect(targets.map((group) => group.name)).toEqual(['Alfa', 'Contoso']);
  });

  it('mostra Mover para quando há destino ou o projeto já está num grupo', () => {
    expect(projectMenuHasMove(null, [])).toBe(false);
    expect(projectMenuHasMove(null, [{ id: 'a', name: 'Alfa' }])).toBe(true);
    expect(projectMenuHasMove('b', [])).toBe(true);
  });
});
