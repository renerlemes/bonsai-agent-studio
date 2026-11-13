import { useEffect, useMemo, useState } from 'react';
import { call } from '../api';
import { assistantConfigured } from '../assistant-models';
import { UsageAmount, formatTokens } from '../components/usage-format';
import { UsageByModel } from '../components/UsageByModel';
import { UsageBySource } from '../components/UsageBySource';
import { UsageHours } from '../components/UsageHours';
import { UsageMetricCard } from '../components/UsageMetricCard';
import { UsagePlanLimit } from '../components/UsagePlanLimit';
import { UsageProjects } from '../components/UsageProjects';
import { UsageTrend, type UsageDay } from '../components/UsageTrend';
import { useAsync } from '../hooks';
import { listedAssistants } from '../listed-assistants';

const ESTIMATE_TIP = 'Estimativa pelo preço da API. No plano de assinatura não há cobrança por token';

type UsagePeriod = 7 | 30;

export function UsagePage() {
  const [period, setPeriod] = useState<UsagePeriod>(7);
  const [assistantId, setAssistantId] = useState<string | null>(null);
  const assistants = useAsync(() => call('adapters.status', {}), []);
  const listed = useMemo(() => listedAssistants(assistants.data), [assistants.data]);
  const summary = useAsync(
    () => (assistantId ? call('usage.summary', { adapterId: assistantId, period }) : Promise.resolve(null)),
    [assistantId, period],
  );
  useEffect(() => {
    const current = listed.find((item) => item.adapterId === assistantId);
    if (current && assistantConfigured(current)) return;
    setAssistantId(listed.find((item) => assistantConfigured(item))?.adapterId ?? null);
  }, [assistantId, listed]);
  const selected = listed.find((item) => item.adapterId === assistantId);
  const report = summary.data && summary.data.days.length === period ? summary.data : null;
  const days = useMemo(() => (report ? report.days.map((day) => ({ date: localDate(day.date), usd: day.usd, tokens: day.tokens })) : emptyDays(period)), [period, report]);
  return (
    <div className="usage-page">
      <header className="usage-head">
        <div>
          <h1>Consumo</h1>
          <p className="usage-lead">
            Todas as sessões neste computador
            <InfoTip text={ESTIMATE_TIP} />
          </p>
          {summary.error ? <p className="usage-model-empty">{summary.error}</p> : null}
        </div>
        <div className="usage-filters">
          <div className="theme-segment" role="radiogroup" aria-label="Assistente">
            {listed.map((item) => {
              const ready = assistantConfigured(item);
              const on = item.adapterId === assistantId;
              return (
                <button
                  key={item.adapterId}
                  type="button"
                  role="radio"
                  aria-checked={on}
                  className={on ? 'on' : ''}
                  disabled={!ready}
                  title={ready ? item.displayName : 'Necessário configuração'}
                  onClick={() => setAssistantId(item.adapterId)}
                >
                  {item.displayName}
                </button>
              );
            })}
          </div>
          <div className="theme-segment" role="radiogroup" aria-label="Período">
            <button type="button" role="radio" aria-checked={period === 7} className={period === 7 ? 'on' : ''} onClick={() => setPeriod(7)}>
              7 dias
            </button>
            <button type="button" role="radio" aria-checked={period === 30} className={period === 30 ? 'on' : ''} onClick={() => setPeriod(30)}>
              30 dias
            </button>
          </div>
        </div>
      </header>
      <div className="usage-metrics">
        <UsageMetricCard label="Hoje" value={<UsageAmount value={report?.todayUsd ?? 0} />} detail={formatTokens(report?.todayTokens ?? 0)} delta={report?.todayDelta} />
        <UsageMetricCard
          label={period === 7 ? 'Últimos 7 dias' : 'Últimos 30 dias'}
          value={<UsageAmount value={report?.periodUsd ?? 0} />}
          detail={formatTokens(report?.periodTokens ?? 0)}
          delta={report?.periodDelta}
        />
        <UsageMetricCard label="Projeção do mês" value={<UsageAmount value={report?.projectionUsd ?? 0} />} detail="no fim do mês, mantendo o ritmo" />
        <UsageMetricCard
          label="Hora de pico"
          value={report?.peakLabel ?? '—'}
          detail={report?.peakShare == null ? 'Sem tokens neste período' : `${report.peakShare.toLocaleString('pt-BR')}% dos tokens`}
        />
      </div>
      <div className="usage-split">
        <UsageTrend period={period} days={days} />
        <UsageHours period={period} hours={report?.hours ?? []} />
      </div>
      <div className="usage-trio">
        <UsageBySource period={period} sources={report?.sources ?? []} />
        <UsageByModel period={period} models={report?.models ?? []} />
        <UsagePlanLimit assistant={selected?.displayName ?? 'Nenhum assistente configurado'} percent={null} resetsAt={null} />
      </div>
      <UsageProjects projects={report?.projects ?? []} />
    </div>
  );
}

function InfoTip({ text }: { text: string }) {
  return (
    <span className="usage-info">
      <button type="button" className="usage-info-btn" aria-label={text}>
        <svg viewBox="0 0 16 16" aria-hidden="true">
          <circle cx="8" cy="8" r="5.3" fill="none" stroke="currentColor" strokeWidth="1.3" />
          <path d="M8 7.3v3.3" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
          <circle cx="8" cy="5.2" r="0.7" fill="currentColor" />
        </svg>
      </button>
      <span className="usage-info-tip" role="tooltip">
        {text}
      </span>
    </span>
  );
}

function emptyDays(period: UsagePeriod): UsageDay[] {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return Array.from({ length: period }, (_, index) => {
    const date = new Date(today);
    date.setDate(today.getDate() - (period - 1 - index));
    return { date, usd: 0, tokens: 0 };
  });
}

function localDate(iso: string): Date {
  const [year, month, day] = iso.split('-').map(Number);
  return new Date(year ?? 0, (month ?? 1) - 1, day ?? 1);
}
