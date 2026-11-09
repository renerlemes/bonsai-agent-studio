import type { SaveAgentInput, SaveSkillInput, TemplateInfo, WorkflowExport } from '@agent-studio/contracts';
import type { AgentStudioDatabase } from '@agent-studio/persistence';

/**
 * Templates iniciais (pontos de partida editáveis, não dados reais).
 * Cópias exportadas ficam em /templates; `orchestrator.test.ts` garante que estão sincronizadas.
 */

export const SKILL_TEMPLATES: Record<string, Omit<SaveSkillInput, 'scope' | 'projectId'>> = {
  'code-review': {
    name: 'Revisão de código',
    description: 'Checklist de revisão aplicado antes de concluir uma alteração.',
    contentMd: [
      '# Revisão de código',
      '',
      'Antes de concluir, revise suas alterações:',
      '',
      '- As mudanças atendem aos critérios de aceite da tarefa?',
      '- Há testes cobrindo o comportamento alterado?',
      '- Nenhum segredo, token ou dado pessoal foi adicionado.',
      '- Não foram feitas alterações fora do escopo da tarefa.',
      '- Resuma no final: arquivos alterados, motivo e como validar.',
    ].join('\n'),
  },
};

export const AGENT_TEMPLATES: Record<string, Omit<SaveAgentInput, 'skillIds'> & { skillTemplates: string[] }> = {
  'codex-developer': {
    name: 'Desenvolvedor (Codex)',
    role: 'Implementa tarefas no repositório',
    instructions: 'Implemente a tarefa descrita com alterações mínimas e focadas. Execute os testes do projeto quando existirem.',
    provider: 'openai',
    model: '',
    adapterId: 'codex-cli',
    toolIds: ['fs.read', 'fs.write', 'shell'],
    limits: { timeoutMs: 30 * 60 * 1000, maxRetries: 0, maxOutputBytes: 20 * 1024 * 1024 },
    permissions: { mode: 'workspace_write', requireApprovalForSensitive: true, allowNetwork: false },
    projectId: null,
    skillTemplates: ['code-review'],
  },
  'codex-reviewer': {
    name: 'Revisor (Codex, somente leitura)',
    role: 'Revisa alterações sem modificar arquivos',
    instructions: 'Revise as alterações não commitadas do repositório (git diff). Aponte problemas concretos e riscos. Não modifique arquivos.',
    provider: 'openai',
    model: '',
    adapterId: 'codex-cli',
    toolIds: ['fs.read', 'git.diff'],
    limits: { timeoutMs: 15 * 60 * 1000, maxRetries: 0, maxOutputBytes: 20 * 1024 * 1024 },
    permissions: { mode: 'read_only', requireApprovalForSensitive: true, allowNetwork: false },
    projectId: null,
    skillTemplates: ['code-review'],
  },
};

/** Workflow inicial: implementar → revisar → aprovação humana → saída. `agentId` é preenchido na instalação. */
export const WORKFLOW_TEMPLATES: Record<string, WorkflowExport & { agentTemplates: Record<string, string> }> = {
  'implement-review-approve': {
    kind: 'agent-studio/workflow',
    schemaVersion: 1,
    name: 'Implementar, revisar e aprovar',
    description: 'Um agente implementa a tarefa, outro revisa em modo somente leitura e uma pessoa aprova o resultado.',
    agentTemplates: { implement: 'codex-developer', review: 'codex-reviewer' },
    graph: {
      schemaVersion: 1,
      settings: { maxParallel: 2 },
      nodes: [
        { id: 'input', type: 'task_input', label: 'Tarefa', position: { x: 0, y: 120 }, config: { requiredFields: ['title'] } },
        {
          id: 'implement',
          type: 'agent',
          label: 'Implementar',
          position: { x: 220, y: 120 },
          config: { agentId: '', prompt: '{{task.title}}\n\n{{task.description}}\n\nCritérios de aceite:\n{{task.acceptanceCriteria}}', timeoutMs: null, retry: { maxRetries: 0, backoffMs: 1000 }, onInterrupt: 'fail' },
        },
        {
          id: 'review',
          type: 'agent',
          label: 'Revisar',
          position: { x: 440, y: 120 },
          config: { agentId: '', prompt: 'Revise as alterações feitas para a tarefa: {{task.title}}\n\nResumo do implementador:\n{{nodes.implement.output.text}}', timeoutMs: null, retry: { maxRetries: 0, backoffMs: 1000 }, onInterrupt: 'fail' },
        },
        { id: 'approve', type: 'approval', label: 'Aprovação humana', position: { x: 660, y: 120 }, config: { message: 'Revise o diff e aprove as alterações.', showDiff: true } },
        { id: 'output', type: 'output', label: 'Concluído', position: { x: 880, y: 120 }, config: { requireAllInputsSucceeded: true } },
      ],
      edges: [
        { id: 'e1', source: 'input', target: 'implement', sourceHandle: null },
        { id: 'e2', source: 'implement', target: 'review', sourceHandle: null },
        { id: 'e3', source: 'review', target: 'approve', sourceHandle: null },
        { id: 'e4', source: 'approve', target: 'output', sourceHandle: null },
      ],
    },
  },
};

export function listTemplates(): TemplateInfo[] {
  return [...Object.entries(WORKFLOW_TEMPLATES).map(([id, t]) => ({ id, kind: 'workflow' as const, name: t.name, description: t.description }))];
}

function installSkill(db: AgentStudioDatabase, id: string): string {
  const t = SKILL_TEMPLATES[id];
  if (!t) throw new Error(`Template de skill desconhecido: ${id}`);
  const byId = db.skills.find(id);
  if (byId) return byId.id;
  const byName = db.skills.list().find((s) => s.name === t.name && s.scope === 'global');
  if (byName) return byName.id;
  return db.skills.save({ ...t, id, scope: 'global', projectId: null }).id;
}

function installAgent(db: AgentStudioDatabase, id: string): string {
  const t = AGENT_TEMPLATES[id];
  if (!t) throw new Error(`Template de agente desconhecido: ${id}`);
  const byId = db.agents.find(id);
  if (byId) return byId.id;
  const byName = db.agents.list().find((agent) => agent.projectId === null && agent.name === t.name);
  if (byName) return byName.id;
  const { skillTemplates, ...agent } = t;
  return db.agents.save({ ...agent, id, skillIds: skillTemplates.map((skill) => installSkill(db, skill)) }).id;
}

/** Garante as skills globais de partida. Não altera uma skill já existente com o mesmo id ou nome. */
export function ensureDefaultSkills(db: AgentStudioDatabase): void {
  for (const id of Object.keys(SKILL_TEMPLATES)) installSkill(db, id);
}

/** Garante os agentes globais de partida. Não altera um agente já existente com o mesmo id ou nome. */
export function ensureDefaultAgents(db: AgentStudioDatabase): void {
  ensureDefaultSkills(db);
  for (const id of Object.keys(AGENT_TEMPLATES)) installAgent(db, id);
}

/** Instala um template (e suas dependências) e retorna o ID criado. */
export function installTemplate(db: AgentStudioDatabase, kind: TemplateInfo['kind'], id: string, projectId: string | null = null): { id: string } {
  if (kind === 'skill') return { id: installSkill(db, id) };
  if (kind === 'agent') return { id: installAgent(db, id) };
  const t = WORKFLOW_TEMPLATES[id];
  if (!t) throw new Error(`Template de workflow desconhecido: ${id}`);
  ensureDefaultAgents(db);
  const agents = db.agents.list().filter((agent) => agent.projectId === null);
  const agentIds = Object.fromEntries(
    Object.entries(t.agentTemplates).map(([nodeId, templateId]) => {
      const template = AGENT_TEMPLATES[templateId];
      const listed = agents.find((agent) => agent.id === templateId) ?? agents.find((agent) => agent.name === template?.name);
      return [nodeId, listed?.id ?? installAgent(db, templateId)];
    }),
  );
  const graph = {
    ...t.graph,
    nodes: t.graph.nodes.map((n) => (agentIds[n.id] ? { ...n, config: { ...n.config, agentId: agentIds[n.id] } } : n)),
  };
  return { id: db.workflows.save({ name: t.name, description: t.description, projectId, graph }).id };
}
