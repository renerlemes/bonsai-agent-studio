/** Tokens por hora do dia. A hora mais alta fica destacada; hora sem uso vira um ponto. */
export function UsageHours({ hours = [], period }: { hours?: readonly number[]; period: number }) {
  const values = Array.from({ length: 24 }, (_, hour) => hours[hour] ?? 0);
  const total = values.reduce((sum, value) => sum + value, 0);
  const focus = values.slice(9, 19).reduce((sum, value) => sum + value, 0);
  const focusShare = total === 0 ? null : Math.round((focus / total) * 100);
  const peak = values.reduce((best, value, index) => (value > values[best]! ? index : best), 0);
  return (
    <article className="usage-panel">
      <header className="usage-panel-head">
        <div>
          <h2>Por hora do dia</h2>
          <p>tokens, {period} dias</p>
        </div>
        <p className="usage-panel-aside">{focusShare == null ? 'Sem concentração' : `Das 9h às 18h ${focusShare.toLocaleString('pt-BR')}%`}</p>
      </header>
      <HourChart values={values} peak={total === 0 ? null : peak} />
    </article>
  );
}

function HourChart({ values, peak }: { values: readonly number[]; peak: number | null }) {
  const width = 640;
  const height = 150;
  const pad = { left: 16, right: 16, top: 12, bottom: 26 };
  const plotWidth = width - pad.left - pad.right;
  const plotHeight = height - pad.top - pad.bottom;
  const max = Math.max(...values, 0);
  const slot = plotWidth / values.length;
  const baseline = pad.top + plotHeight;
  return (
    <svg className="usage-chart" viewBox={`0 0 ${width} ${height}`} role="img" aria-label="Tokens por hora do dia">
      {values.map((value, hour) => {
        const x = pad.left + slot * hour + slot / 2;
        if (value <= 0 || max === 0) return <circle key={hour} className="usage-hour-dot" cx={x} cy={baseline} r="3.5" />;
        const barWidth = Math.max(6, slot * 0.42);
        const barHeight = (value / max) * plotHeight;
        return <rect key={hour} className={hour === peak ? 'usage-hour-bar is-peak' : 'usage-hour-bar'} x={x - barWidth / 2} y={baseline - barHeight} width={barWidth} height={barHeight} rx="3" />;
      })}
      {[0, 6, 12, 18, 23].map((hour) => (
        <text key={hour} className="usage-axis" x={pad.left + slot * hour + slot / 2} y={height - 6} textAnchor="middle">
          {hour}h
        </text>
      ))}
    </svg>
  );
}
