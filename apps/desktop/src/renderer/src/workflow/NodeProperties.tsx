import type { AgentDefinition, ConditionOperator } from '@agent-studio/contracts';
import { EmptySelectOption, Field, InfoBanner } from '../ui';
import { NODE_META, type StudioNode } from './graph';

const OPERATORS: { id: ConditionOperator; label: string }[] = [
  { id: 'eq', label: 'igual a' },
  { id: 'neq', label: 'diferente de' },
  { id: 'contains', label: 'contém' },
  { id: 'not_contains', label: 'não contém' },
  { id: 'exists', label: 'existe' },
  { id: 'not_exists', label: 'não existe' },
  { id: 'gt', label: 'maior que' },
  { id: 'lt', label: 'menor que' },
];

const REQUIRED_FIELDS = [
  { id: 'title', label: 'Título' },
  { id: 'description', label: 'Descrição' },
  { id: 'acceptanceCriteria', label: 'Critérios de aceite' },
] as const;

interface Props {
  node: StudioNode;
  agents: AgentDefinition[];
  onChange(patch: { label?: string; config?: Record<string, unknown> }): void;
}

const num = (v: unknown, fallback: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const retryOf = (c: Record<string, unknown>) => {
  const r = (c.retry ?? {}) as { maxRetries?: number; backoffMs?: number };
  return { maxRetries: num(r.maxRetries, 0), backoffMs: num(r.backoffMs, 1000) };
};

export function NodeProperties({ node, agents, onChange }: Props) {
  const { nodeType, config: c, label } = node.data;
  const set = (patch: Record<string, unknown>) => onChange({ config: { ...c, ...patch } });
  const retry = retryOf(c);

  return (
    <div className="stack">
      <div className="wf-node-intro">
        <h3>{NODE_META[nodeType].label}</h3>
        <p className="muted small">{NODE_META[nodeType].description}</p>
      </div>
      <Field label="Rótulo">
        <input value={label} onChange={(e) => onChange({ label: e.target.value })} maxLength={120} />
      </Field>

      {nodeType === 'task_input' ? (
        <fieldset className="checks checks-col">
          <legend className="field-label">Campos obrigatórios da tarefa</legend>
          {REQUIRED_FIELDS.map((f) => {
            const list = Array.isArray(c.requiredFields) ? (c.requiredFields as string[]) : [];
            return (
              <label key={f.id} className="check">
                <input type="checkbox" checked={list.includes(f.id)} onChange={(e) => set({ requiredFields: e.target.checked ? [...list, f.id] : list.filter((x) => x !== f.id) })} />
                {f.label}
              </label>
            );
          })}
        </fieldset>
      ) : null}

      {nodeType === 'agent' ? (
        <>
          <Field label="Agente" required>
            <select className="wf-agent-select" value={agents.some((agent) => agent.id === str(c.agentId)) ? str(c.agentId) : ''} onChange={(e) => set({ agentId: e.target.value })}>
              <EmptySelectOption empty={agents.length === 0} />
              {agents.length > 0 ? <option value=""></option> : null}
              {agents.map((agent) => (
                <option key={agent.id} value={agent.id}>
                  {agent.name}
                </option>
              ))}
            </select>
          </Field>
          {agents.length === 0 ? <InfoBanner tone="warn">Nenhum agente cadastrado neste projeto. Crie um em Agentes.</InfoBanner> : null}
          <Field
            label="Prompt"
            required
            hint={
              <>
                Variáveis: <span className="mono">{'{{task.title}}'}</span>, <span className="mono">{'{{task.description}}'}</span>,{' '}
                <span className="mono">{'{{task.acceptanceCriteria}}'}</span>, <span className="mono">{'{{nodes.<id>.output.text}}'}</span>
              </>
            }
          >
            <textarea className="mono" rows={8} value={str(c.prompt)} onChange={(e) => set({ prompt: e.target.value })} />
          </Field>
          <Field label="Timeout (minutos)" hint="Vazio = limite do agente.">
            <input
              type="number"
              min={1}
              value={typeof c.timeoutMs === 'number' ? Math.round(c.timeoutMs / 60000) : ''}
              onChange={(e) => set({ timeoutMs: e.target.value ? Math.max(1, Number(e.target.value)) * 60000 : null })}
            />
          </Field>
        </>
      ) : null}

      {nodeType === 'command' ? (
        <>
          <InfoBanner>Executado sem shell. O executável precisa estar na lista de permitidos e o diretório fica restrito ao projeto.</InfoBanner>
          <Field label="Executável" required>
            <input className="mono" value={str(c.executable)} onChange={(e) => set({ executable: e.target.value.trim() })} placeholder="ex.: pnpm" />
          </Field>
          <Field label="Argumentos" hint="Um por linha (cada linha vira um argumento literal).">
            <textarea
              className="mono"
              rows={4}
              value={(Array.isArray(c.args) ? (c.args as string[]) : []).join('\n')}
              onChange={(e) => set({ args: e.target.value === '' ? [] : e.target.value.split(/\r?\n/) })}
            />
          </Field>
          <Field label="Diretório (relativo ao projeto)">
            <input className="mono" value={str(c.cwd) || '.'} onChange={(e) => set({ cwd: e.target.value || '.' })} />
          </Field>
          <div className="grid cols-2">
            <Field label="Timeout (minutos)">
              <input type="number" min={1} value={Math.round(num(c.timeoutMs, 600000) / 60000)} onChange={(e) => set({ timeoutMs: Math.max(1, Number(e.target.value) || 1) * 60000 })} />
            </Field>
            <Field label="Códigos de sucesso" hint="Separados por vírgula">
              <input
                className="mono"
                value={(Array.isArray(c.successExitCodes) ? (c.successExitCodes as number[]) : [0]).join(', ')}
                onChange={(e) => {
                  const codes = e.target.value
                    .split(',')
                    .map((s) => Number.parseInt(s.trim(), 10))
                    .filter((n) => Number.isInteger(n));
                  set({ successExitCodes: codes.length ? codes : [0] });
                }}
              />
            </Field>
          </div>
        </>
      ) : null}

      {nodeType === 'agent' || nodeType === 'command' ? (
        <>
          <div className="grid cols-2">
            <Field label="Tentativas extras">
              <input type="number" min={0} max={10} value={retry.maxRetries} onChange={(e) => set({ retry: { ...retry, maxRetries: Math.min(10, Math.max(0, Number(e.target.value) || 0)) } })} />
            </Field>
            <Field label="Espera inicial (ms)" hint="Dobra a cada tentativa">
              <input type="number" min={0} value={retry.backoffMs} onChange={(e) => set({ retry: { ...retry, backoffMs: Math.max(0, Number(e.target.value) || 0) } })} />
            </Field>
          </div>
          <Field label="Se o aplicativo fechar durante a execução" hint="“Executar de novo” só é seguro para operações idempotentes.">
            <select value={str(c.onInterrupt) || 'fail'} onChange={(e) => set({ onInterrupt: e.target.value })}>
              <option value="fail">Marcar como falho</option>
              <option value="rerun">Executar de novo ao retomar</option>
            </select>
          </Field>
        </>
      ) : null}

      {nodeType === 'condition' ? (
        <>
          <Field label="Valor (caminho no contexto)" required hint="ex.: nodes.build.output.exitCode, task.labels, nodes.revisor.output.text">
            <input className="mono" value={str(c.left)} onChange={(e) => set({ left: e.target.value })} />
          </Field>
          <Field label="Operador">
            <select value={str(c.operator) || 'eq'} onChange={(e) => set({ operator: e.target.value })}>
              {OPERATORS.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.label}
                </option>
              ))}
            </select>
          </Field>
          {c.operator !== 'exists' && c.operator !== 'not_exists' ? (
            <Field label="Comparar com" hint="Números são comparados numericamente quando possível.">
              <input className="mono" value={c.right === null || c.right === undefined ? '' : String(c.right)} onChange={(e) => set({ right: e.target.value })} />
            </Field>
          ) : null}
        </>
      ) : null}

      {nodeType === 'approval' ? (
        <>
          <Field label="Mensagem">
            <textarea rows={3} value={str(c.message)} onChange={(e) => set({ message: e.target.value })} />
          </Field>
          <label className="check">
            <input type="checkbox" checked={c.showDiff !== false} onChange={(e) => set({ showDiff: e.target.checked })} />
            Mostrar arquivos alterados ao aprovar
          </label>
        </>
      ) : null}

      {nodeType === 'output' ? (
        <label className="check">
          <input type="checkbox" checked={c.requireAllInputsSucceeded === true} onChange={(e) => set({ requireAllInputsSucceeded: e.target.checked })} />
          Exigir que todas as entradas tenham sucesso (desmarque para juntar ramos de uma condição)
        </label>
      ) : null}

      {node.data.issues.length > 0 ? (
        <ul className="problems">
          {node.data.issues.map((i, idx) => (
            <li key={idx} className={i.severity}>
              {i.message}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
