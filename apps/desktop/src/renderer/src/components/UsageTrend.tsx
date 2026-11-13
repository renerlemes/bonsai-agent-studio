import { useState } from 'react';
import { UsageAmount, formatAxisMoney, formatTokens } from './usage-format';

export type UsageDay = { date: Date; usd: number; tokens: number };
type TrendMode = 'cost' | 'tokens';

/** Série diária do período. A média desenhada é a dos últimos 7 dias. */
export function UsageTrend({ period, days }: { period: number; days: readonly UsageDay[] }) {
  const [mode, setMode] = useState<TrendMode>('cost');
  const totalUsd = days.reduce((sum, day) => sum + day.usd, 0);
  const totalTokens = days.reduce((sum, day) => sum + day.tokens, 0);
  const values = days.map((day) => (mode === 'cost' ? day.usd : day.tokens));
  const peak = peakDay(days, mode);
  const idle = days.filter((day) => day.tokens === 0).length;
  const perDay = mode === 'cost' ? totalUsd / Math.max(period, 1) : totalTokens / Math.max(period, 1);
  return (
    <article className="usage-panel">
      <header className="usage-panel-head">
        <div>
          <h2>Tendência</h2>
          <p className="usage-trend-range">{rangeLabel(days)}</p>
        </div>
        <div className="theme-segment" role="radiogroup" aria-label="Medida da tendência">
          <button type="button" role="radio" aria-checked={mode === 'cost'} className={mode === 'cost' ? 'on' : ''} onClick={() => setMode('cost')}>
            Custo
          </button>
          <button type="button" role="radio" aria-checked={mode === 'tokens'} className={mode === 'tokens' ? 'on' : ''} onClick={() => setMode('tokens')}>
            Tokens
          </button>
        </div>
      </header>
      <p className="usage-metric-value">{mode === 'cost' ? <UsageAmount value={totalUsd} /> : formatTokens(totalTokens)}</p>
      <p className="usage-trend-sub">
        em {period} dias
        <span>{mode === 'cost' ? formatTokens(totalTokens) : <UsageAmount value={totalUsd} />}</span>
      </p>
      <p className="usage-chip">{mode === 'cost' ? <>{formatAxisMoney(perDay)} por dia</> : <>{formatTokens(Math.round(perDay))} por dia</>}</p>
      <TrendChart days={days} values={values} mode={mode} />
      <footer className="usage-trend-foot">
        <p>
          <span>Dia de pico</span>
          <strong>{peak ?? '—'}</strong>
        </p>
        <p>
          <span>Dias sem uso</span>
          <strong>{idle.toLocaleString('pt-BR')}</strong>
        </p>
      </footer>
    </article>
  );
}

function TrendChart({ days, values, mode }: { days: readonly UsageDay[]; values: readonly number[]; mode: TrendMode }) {
  const [hover, setHover] = useState<number | null>(null);
  const width = 640;
  const height = 68;
  const pad = { left: 8, right: 56, top: 6, bottom: 16 };
  const plotWidth = width - pad.left - pad.right;
  const plotHeight = height - pad.top - pad.bottom;
  const max = Math.max(...values, 0);
  const scale = max === 0 ? 1 : max;
  const average = movingAverage(values, 7);
  const mean = values.length === 0 ? 0 : values.reduce((sum, value) => sum + value, 0) / values.length;
  const y = (value: number) => pad.top + plotHeight - (value / scale) * plotHeight;
  const slot = values.length === 0 ? plotWidth : plotWidth / values.length;
  const labels = labelIndexes(values.length);
  const line = average
    .map((value, index) => {
      const x = pad.left + slot * index + slot / 2;
      return `${x},${y(value)}`;
    })
    .join(' ');
  const hoverX = hover == null ? 0 : pad.left + slot * hover + slot / 2;
  const hoverDay = hover == null ? null : days[hover];
  const hoverValue = hover == null ? 0 : (values[hover] ?? 0);
  return (
    <div className="usage-trend-chart">
      <div className="usage-legend">
        <span>
          <i className="usage-legend-bar" /> Por dia
        </span>
        <span>
          <i className="usage-legend-line" /> Média de 7 dias
        </span>
      </div>
      <div className="usage-trend-plot">
        <svg
          viewBox={`0 0 ${width} ${height}`}
          role="img"
          aria-label="Tendência do período"
          onMouseMove={(event) => {
            if (values.length === 0) return;
            const rect = event.currentTarget.getBoundingClientRect();
            const x = ((event.clientX - rect.left) / rect.width) * width;
            const index = Math.floor((x - pad.left) / slot);
            setHover(index >= 0 && index < values.length ? index : null);
          }}
          onMouseLeave={() => setHover(null)}
        >
          {max > 0 ? <line className="usage-grid" x1={pad.left} x2={pad.left + plotWidth} y1={y(max / 2)} y2={y(max / 2)} /> : null}
          <line className="usage-grid is-mean" x1={pad.left} x2={pad.left + plotWidth} y1={y(mean)} y2={y(mean)} />
          {values.map((value, index) => {
            const barWidth = Math.max(3, slot * 0.38);
            const x = pad.left + slot * index + (slot - barWidth) / 2;
            const top = y(value);
            const barHeight = Math.max(0, pad.top + plotHeight - top);
            return <rect key={days[index]?.date.toISOString() ?? index} className="usage-bar" x={x} y={top} width={barWidth} height={barHeight} rx="2" />;
          })}
          {line ? <polyline className="usage-line" points={line} /> : null}
          {hover != null ? <line className="usage-hover" x1={hoverX} x2={hoverX} y1={pad.top} y2={pad.top + plotHeight} /> : null}
          <text className="usage-axis" x={width - 4} y={pad.top + 4} textAnchor="end">
            {mode === 'cost' ? formatAxisMoney(max) : formatTokens(max)}
          </text>
          {max > 0 ? (
            <text className="usage-axis" x={width - 4} y={y(max / 2) + 4} textAnchor="end">
              {mode === 'cost' ? formatAxisMoney(max / 2) : formatTokens(max / 2)}
            </text>
          ) : null}
          {labels.map((index) => {
            const day = days[index];
            if (!day) return null;
            const x = pad.left + slot * index + slot / 2;
            const last = index === values.length - 1;
            return (
              <text key={day.date.toISOString()} className="usage-axis usage-axis-date" x={x} y={height - 2} textAnchor="middle">
                {last ? 'hoje' : shortDate(day.date)}
              </text>
            );
          })}
        </svg>
        {hoverDay ? (
          <div className="usage-trend-tip" style={{ left: `${(hoverX / width) * 100}%` }}>
            <strong>{hover === values.length - 1 ? 'hoje' : shortDate(hoverDay.date)}</strong>
            <span>{mode === 'cost' ? formatAxisMoney(hoverValue) : formatTokens(hoverValue)}</span>
          </div>
        ) : null}
      </div>
    </div>
  );
}

function peakDay(days: readonly UsageDay[], mode: TrendMode): string | null {
  let best: UsageDay | null = null;
  for (const day of days) {
    const value = mode === 'cost' ? day.usd : day.tokens;
    const bestValue = best == null ? -1 : mode === 'cost' ? best.usd : best.tokens;
    if (value > 0 && value >= bestValue) best = day;
  }
  if (!best) return null;
  const amount = mode === 'cost' ? formatAxisMoney(best.usd) : formatTokens(best.tokens);
  return `${shortDate(best.date)}, ${amount}`;
}

function movingAverage(values: readonly number[], window: number): number[] {
  return values.map((_, index) => {
    const from = Math.max(0, index - window + 1);
    const slice = values.slice(from, index + 1);
    return slice.reduce((sum, value) => sum + value, 0) / slice.length;
  });
}

function labelIndexes(count: number): number[] {
  if (count <= 7) return Array.from({ length: count }, (_, index) => index);
  const steps = 6;
  const indexes = new Set<number>([count - 1]);
  for (let step = 0; step < steps; step += 1) indexes.add(Math.round((step * (count - 1)) / (steps - 1)));
  return [...indexes].sort((a, b) => a - b);
}

function rangeLabel(days: readonly UsageDay[]): string {
  const first = days[0]?.date;
  const last = days[days.length - 1]?.date;
  if (!first || !last) return '';
  return `de ${shortDate(first)} a ${shortDate(last)}`;
}

function shortDate(date: Date): string {
  const day = String(date.getDate()).padStart(2, '0');
  const month = String(date.getMonth() + 1).padStart(2, '0');
  return `${day}/${month}`;
}
