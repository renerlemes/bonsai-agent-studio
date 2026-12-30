export interface PromptParts {
  agentName: string;
  role: string;
  instructions: string;
  skills: Array<{ name: string; contentMd: string }>;
  task: string;
}

/**
 * Monta o prompt enviado à CLI. As instruções do agente NÃO concedem permissões:
 * permissões efetivas são aplicadas pelas flags da CLI e pela política do Bonsai Agent Studio.
 */
export function composePrompt(p: PromptParts): string {
  const sections: string[] = [];
  const header = [`Você é o agente "${p.agentName}"`, p.role ? ` (${p.role})` : '', '.'].join('');
  sections.push(header);
  if (p.instructions.trim()) sections.push(`## Instruções\n\n${p.instructions.trim()}`);
  for (const s of p.skills) {
    if (s.contentMd.trim()) sections.push(`## Skill: ${s.name}\n\n${s.contentMd.trim()}`);
  }
  sections.push(`## Tarefa\n\n${p.task.trim()}`);
  return sections.join('\n\n');
}
