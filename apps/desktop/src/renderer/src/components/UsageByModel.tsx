import type { ReactNode } from 'react';
import { UsageAmount, formatAxisMoney, formatTokens } from './usage-format';

export type UsageModelShare = { id: string; label: string; usd: number; tokens: number };

const SLICE_COLORS = ['var(--accent)', 'var(--success)', 'var(--warn)', 'var(--muted)'];

/** Participação de cada modelo no período. Sem uso, o anel fica vazio. */
export function UsageByModel({ period, models }: { period: number; models: readonly UsageModelShare[] }) {
  const totalUsd = models.reduce((sum, model) => sum + model.usd, 0);
  const totalTokens = models.reduce((sum, model) => sum + model.tokens, 0);
  const byTokens = totalUsd <= 0 && totalTokens > 0;
  const amount = (model: UsageModelShare) => (byTokens ? model.tokens : model.usd);
  const total = byTokens ? totalTokens : totalUsd;
  const shares = models.filter((model) => amount(model) > 0);
  return (
    <article className="usage-panel">
      <header className="usage-panel-head">
        <div>
          <h2>Por modelo</h2>
          <p>{byTokens ? 'tokens' : 'custo'} nos {period} dias</p>
        </div>
      </header>
      <div className={shares.length === 0 ? 'usage-model is-empty' : 'usage-model'}>
        <Donut total={total} shares={shares} amount={amount} center={byTokens ? formatTokens(totalTokens) : <UsageAmount value={totalUsd} />} />
        {shares.length === 0 ? (
          <p className="usage-model-empty">Nenhum modelo no período</p>
        ) : (
          <ul className="usage-model-list">
            {shares.map((model, index) => {
              const percent = total === 0 ? 0 : (amount(model) / total) * 100;
              return (
                <li key={model.id}>
                  <span className="usage-model-name">
                    <i style={{ background: SLICE_COLORS[index % SLICE_COLORS.length] }} />
                    {model.label}
                  </span>
                  <span className="usage-model-share">
                    {byTokens ? formatTokens(model.tokens) : formatAxisMoney(model.usd)}
                    <strong>{`${Math.round(percent).toLocaleString('pt-BR')}%`}</strong>
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </article>
  );
}

function Donut({
  total,
  shares,
  amount,
  center: label,
}: {
  total: number;
  shares: readonly UsageModelShare[];
  amount: (model: UsageModelShare) => number;
  center: ReactNode;
}) {
  const size = 112;
  const stroke = 13;
  const radius = (size - stroke) / 2;
  const length = 2 * Math.PI * radius;
  const middle = size / 2;
  let cursor = 0;
  return (
    <div className="usage-donut">
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
        <circle cx={middle} cy={middle} r={radius} fill="none" stroke="var(--border)" strokeWidth={stroke} />
        {shares.map((model, index) => {
          const portion = total === 0 ? 0 : (amount(model) / total) * length;
          const gap = shares.length > 1 ? 3 : 0;
          const dash = Math.max(0, portion - gap);
          const rotation = -90 + (cursor / length) * 360;
          cursor += portion;
          if (dash <= 0) return null;
          return (
            <circle
              key={model.id}
              cx={middle}
              cy={middle}
              r={radius}
              fill="none"
              stroke={SLICE_COLORS[index % SLICE_COLORS.length]}
              strokeWidth={stroke}
              strokeLinecap="butt"
              strokeDasharray={`${dash} ${length - dash}`}
              transform={`rotate(${rotation} ${middle} ${middle})`}
            />
          );
        })}
      </svg>
      <div className="usage-donut-label">
        <strong>{label}</strong>
        <span>em {shares.length.toLocaleString('pt-BR')} {shares.length === 1 ? 'modelo' : 'modelos'}</span>
      </div>
    </div>
  );
}
