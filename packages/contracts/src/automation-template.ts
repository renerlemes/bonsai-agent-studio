/** Variáveis de texto das automações de coluna. O valor entra na hora de executar. */
export const AUTOMATION_TEMPLATE_VARIABLES = [
  { name: 'task_title', label: 'Título da tarefa' },
  { name: 'task_id', label: 'Identificador da tarefa' },
  { name: 'task_number', label: 'Número da tarefa' },
  { name: 'task_status', label: 'Status da tarefa' },
  { name: 'project_name', label: 'Nome do projeto' },
] as const;

/** Texto de {{task_status}}. Os mesmos nomes do filtro Status da automação. */
export const AUTOMATION_STATUS_TEXT: Record<'success' | 'error' | 'approval' | 'timed_out' | 'cancelled' | 'waiting_input', string> = {
  success: 'Sucesso',
  error: 'Erro',
  approval: 'Aguardando aprovação',
  timed_out: 'Tempo esgotado',
  cancelled: 'Cancelado',
  waiting_input: 'Aguardando entrada',
};

export type AutomationTemplateName = (typeof AUTOMATION_TEMPLATE_VARIABLES)[number]['name'];
export type AutomationTemplateValues = Record<AutomationTemplateName, string>;

const NAMES = new Set<string>(AUTOMATION_TEMPLATE_VARIABLES.map((item) => item.name));

export function automationTemplateToken(name: AutomationTemplateName): string {
  return `{{${name}}}`;
}

/** Troca `{{task_title}}` e as demais variáveis conhecidas. Um nome desconhecido permanece no texto. */
export function renderAutomationTemplate(template: string, values: AutomationTemplateValues): string {
  return template.replace(/\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g, (match, name: string) => {
    if (!NAMES.has(name)) return match;
    return values[name as AutomationTemplateName];
  });
}

export function insertAutomationTemplate(value: string, start: number, end: number, name: AutomationTemplateName): { value: string; caret: number } {
  const token = automationTemplateToken(name);
  const safeStart = Math.max(0, Math.min(start, value.length));
  const safeEnd = Math.max(safeStart, Math.min(end, value.length));
  return { value: value.slice(0, safeStart) + token + value.slice(safeEnd), caret: safeStart + token.length };
}
