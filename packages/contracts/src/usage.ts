export interface UsageDayPoint {
  /** Dia local, `AAAA-MM-DD`. */
  date: string;
  usd: number;
  tokens: number;
}

export interface UsageModelPoint {
  id: string;
  label: string;
  usd: number;
  tokens: number;
}

export interface UsageProjectPoint {
  id: string;
  name: string;
  usd: number;
  tokens: number;
}

export interface UsageSourcePoint {
  id: 'chat' | 'agent' | 'workflow';
  label: string;
  usd: number;
  tokens: number;
}

/** Agregado da tabela `usage_events` para a página de Consumo. Sem chamada de rede. */
export interface UsageSummary {
  todayUsd: number;
  todayTokens: number;
  todayDelta: number | null;
  periodUsd: number;
  periodTokens: number;
  periodDelta: number | null;
  projectionUsd: number;
  peakLabel: string | null;
  peakShare: number | null;
  days: UsageDayPoint[];
  models: UsageModelPoint[];
  sources: UsageSourcePoint[];
  /** Tokens por hora do dia, no período escolhido. */
  hours: number[];
  projects: UsageProjectPoint[];
}
