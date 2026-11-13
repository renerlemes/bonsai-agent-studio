import type { ReactNode } from 'react';

/** Card de um número do consumo. O detalhe fica abaixo do valor; a variação, quando existe, entra na mesma linha. */
export function UsageMetricCard({ label, value, detail, delta }: { label: string; value: ReactNode; detail: string; delta?: number | null }) {
  return (
    <article className="usage-metric">
      <p className="usage-metric-label">{label}</p>
      <p className="usage-metric-value">{value}</p>
      <p className="usage-metric-detail">
        <span>{detail}</span>
        {delta == null ? null : <span className={delta < 0 ? 'usage-delta is-down' : 'usage-delta'}>{formatDelta(delta)}</span>}
      </p>
    </article>
  );
}

function formatDelta(delta: number): string {
  const rounded = Math.round(delta).toLocaleString('pt-BR');
  return `${delta > 0 ? '+' : ''}${rounded}%`;
}
