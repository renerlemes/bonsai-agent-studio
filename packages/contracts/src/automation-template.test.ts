import { describe, expect, it } from 'vitest';
import { insertAutomationTemplate, renderAutomationTemplate } from './automation-template';

const values = { task_title: 'Corrigir login', task_id: 'task-1', task_number: '12', task_status: 'Sucesso', project_name: 'Milhas' };

describe('variáveis da automação', () => {
  it('substitui as variáveis conhecidas e conserva o restante', () => {
    expect(renderAutomationTemplate('Olá {{task_title}} #{{task_number}} ({{ task_id }}) em {{project_name}}: {{task_status}}. {{outra}}', values)).toBe(
      'Olá Corrigir login #12 (task-1) em Milhas: Sucesso. {{outra}}',
    );
  });

  it('insere o token na seleção', () => {
    expect(insertAutomationTemplate('antes depois', 6, 6, 'task_title')).toEqual({ value: 'antes {{task_title}} depois', caret: 20 });
    expect(insertAutomationTemplate('abc', 1, 2, 'task_id')).toEqual({ value: 'a{{task_id}}c', caret: 12 });
  });
});
