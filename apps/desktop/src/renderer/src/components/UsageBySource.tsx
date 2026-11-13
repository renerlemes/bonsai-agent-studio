import { formatAxisMoney, formatTokens } from './usage-format';

export type UsageSourceShare = { id: string; label: string; usd: number; tokens: number };

const ORDER = [
  { id: 'chat', label: 'Chat' },
  { id: 'agent', label: 'Agente' },
  { id: 'workflow', label: 'Workflow' },
] as const;

/** Participação de chat, agente e workflow no período do filtro. */
export function UsageBySource({ period, sources }: { period: number; sources: readonly UsageSourceShare[] }) {
  const rows = ORDER.map((item) => sources.find((source) => source.id === item.id) ?? { ...item, usd: 0, tokens: 0 });
  const totalUsd = rows.reduce((sum, row) => sum + row.usd, 0);
  const totalTokens = rows.reduce((sum, row) => sum + row.tokens, 0);
  const byTokens = totalUsd <= 0 && totalTokens > 0;
  const weight = (row: UsageSourceShare) => (byTokens ? row.tokens : row.usd);
  const total = rows.reduce((sum, row) => sum + weight(row), 0);
  return (
    <article className="usage-panel">
      <header className="usage-panel-head">
        <div>
          <h2>Por tipo de execução</h2>
          <p>{byTokens ? 'tokens' : 'custo'} nos {period} dias</p>
        </div>
      </header>
      <div className="usage-source-list">
        {rows.map((row) => {
          const percent = total === 0 ? 0 : (weight(row) / total) * 100;
          return (
            <div className="usage-source-row" key={row.id}>
              <span>{row.label}</span>
              <span className="usage-share-track">
                <span style={{ width: `${percent}%` }} />
              </span>
              <span>{`${Math.round(percent).toLocaleString('pt-BR')}%`}</span>
              <span>{byTokens ? formatTokens(row.tokens) : formatAxisMoney(row.usd)}</span>
            </div>
          );
        })}
      </div>
    </article>
  );
}
