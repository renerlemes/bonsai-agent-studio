/** Anel do uso do plano no mês. Sem dado, o anel fica vazio e o centro mostra um traço. */
export function UsagePlanLimit({ assistant, percent, resetsAt }: { assistant: string; percent: number | null; resetsAt: string | null }) {
  return (
    <article className="usage-panel usage-plan-card">
      <header className="usage-panel-head">
        <div>
          <h2>Limites do plano</h2>
          <p>{assistant}</p>
        </div>
      </header>
      <div className="usage-plan-body">
        <PlanGauge percent={percent} />
        <div>
          <p className="usage-plan-period">Mês</p>
          <p className="usage-plan-reset">{resetsAt ?? 'Sem data de renovação'}</p>
        </div>
      </div>
    </article>
  );
}

function PlanGauge({ percent }: { percent: number | null }) {
  const size = 72;
  const stroke = 5;
  const radius = (size - stroke) / 2;
  const length = 2 * Math.PI * radius;
  const value = percent == null ? 0 : Math.min(100, Math.max(0, percent));
  const dash = (value / 100) * length;
  const center = size / 2;
  return (
    <div className="usage-plan-gauge">
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
        <circle cx={center} cy={center} r={radius} fill="none" stroke="var(--border)" strokeWidth={stroke} />
        {dash > 0 ? (
          <circle
            cx={center}
            cy={center}
            r={radius}
            fill="none"
            stroke="var(--accent)"
            strokeWidth={stroke}
            strokeLinecap="round"
            strokeDasharray={`${dash} ${length - dash}`}
            transform={`rotate(-90 ${center} ${center})`}
          />
        ) : null}
      </svg>
      <span>{percent == null ? '—' : `${Math.round(percent).toLocaleString('pt-BR')}%`}</span>
    </div>
  );
}
