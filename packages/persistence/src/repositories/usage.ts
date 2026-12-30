import { randomUUID } from 'node:crypto';
import type { UsageProjectPoint, UsageSourcePoint, UsageSummary } from '@bonsai-agent-studio/contracts';
import type { Sql } from '../sql';

export type UsageSource = 'chat' | 'workflow' | 'agent';

export interface UsageEventInput {
  adapterId: string;
  model: string;
  projectId: string | null;
  projectName: string;
  projectPath: string;
  source: UsageSource;
  sessionId: string | null;
  accountId?: string | null;
  inputTokens: number;
  outputTokens: number;
  cacheTokens: number;
  costUsd: number | null;
  costSource: 'reported' | 'estimated' | null;
}

interface UsageRow {
  occurred_at: string;
  model: string;
  project_id: string | null;
  project_name: string;
  project_path: string;
  source: string;
  input_tokens: number;
  output_tokens: number;
  cache_tokens: number;
  cost_usd: number | null;
}

const SOURCE_LABELS: Record<UsageSourcePoint['id'], string> = {
  chat: 'Chat',
  agent: 'Agente',
  workflow: 'Workflow',
};

/** Uso gravado no fim de cada turno. A página só lê daqui. */
export class UsageRepository {
  constructor(private readonly sql: Sql) {}

  record(events: readonly UsageEventInput[], occurredAt = new Date().toISOString()): void {
    if (events.length === 0) return;
    this.sql.tx(() => {
      for (const event of events) {
        this.sql.run(
          `INSERT INTO usage_events (
             id, occurred_at, adapter_id, model, project_id, project_name, project_path, source, session_id,
             account_id, input_tokens, output_tokens, cache_tokens, cost_usd, cost_source
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          randomUUID(),
          occurredAt,
          event.adapterId,
          event.model,
          event.projectId,
          event.projectName,
          event.projectPath,
          event.source,
          event.sessionId,
          event.accountId ?? null,
          event.inputTokens,
          event.outputTokens,
          event.cacheTokens,
          event.costUsd,
          event.costSource,
        );
      }
    });
  }

  /** Soma o assistente no relógio local. `period` é 7 ou 30 dias, incluindo hoje. */
  summary(adapterId: string, period: number, now = new Date()): UsageSummary {
    const today = startOfDay(now);
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
    const periodStart = addDays(today, -(period - 1));
    const previousStart = addDays(periodStart, -period);
    const since = previousStart < monthStart ? previousStart : monthStart;
    const rows = this.sql.all<UsageRow>(
      `SELECT occurred_at, model, project_id, project_name, project_path, source, input_tokens, output_tokens, cache_tokens, cost_usd
       FROM usage_events
       WHERE adapter_id = ? AND occurred_at >= ?
       ORDER BY occurred_at`,
      adapterId,
      since.toISOString(),
    );
    return buildSummary(rows, period, now);
  }
}

function buildSummary(rows: readonly UsageRow[], period: number, now: Date): UsageSummary {
  const today = startOfDay(now);
  const todayKey = dayKey(today);
  const yesterdayKey = dayKey(addDays(today, -1));
  const periodStart = addDays(today, -(period - 1));
  const previousStart = addDays(periodStart, -period);
  const daysInMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  const monthKey = `${now.getFullYear()}-${now.getMonth()}`;
  const dayUsd = new Map<string, number>();
  const dayTokens = new Map<string, number>();
  const models = new Map<string, { usd: number; tokens: number }>();
  const sources = new Map<UsageSourcePoint['id'], { usd: number; tokens: number }>();
  const projects = new Map<string, UsageProjectPoint>();
  const hours = Array.from({ length: 24 }, () => 0);
  let todayUsd = 0;
  let todayTokens = 0;
  let yesterdayUsd = 0;
  let periodUsd = 0;
  let periodTokens = 0;
  let previousUsd = 0;
  let monthUsd = 0;

  for (const row of rows) {
    const when = new Date(row.occurred_at);
    if (Number.isNaN(when.getTime())) continue;
    const key = dayKey(when);
    const tokens = Number(row.input_tokens) + Number(row.output_tokens) + Number(row.cache_tokens);
    const usd = row.cost_usd == null ? 0 : Number(row.cost_usd);
    const inPeriod = when >= periodStart && when < addDays(today, 1);
    const inPrevious = when >= previousStart && when < periodStart;
    if (key === todayKey) {
      todayUsd += usd;
      todayTokens += tokens;
    } else if (key === yesterdayKey) yesterdayUsd += usd;
    if (inPeriod) {
      periodUsd += usd;
      periodTokens += tokens;
      dayUsd.set(key, (dayUsd.get(key) ?? 0) + usd);
      dayTokens.set(key, (dayTokens.get(key) ?? 0) + tokens);
      hours[when.getHours()] = (hours[when.getHours()] ?? 0) + tokens;
      const model = row.model.trim() || 'Modelo não informado';
      const current = models.get(model) ?? { usd: 0, tokens: 0 };
      current.usd += usd;
      current.tokens += tokens;
      models.set(model, current);
      const source = sourceId(row.source);
      const kind = sources.get(source) ?? { usd: 0, tokens: 0 };
      kind.usd += usd;
      kind.tokens += tokens;
      sources.set(source, kind);
      const projectId = row.project_id || row.project_path || row.project_name;
      const project = projects.get(projectId) ?? {
        id: projectId,
        name: row.project_name.trim() || row.project_path || 'Projeto sem nome',
        usd: 0,
        tokens: 0,
      };
      project.usd += usd;
      project.tokens += tokens;
      projects.set(projectId, project);
    }
    if (inPrevious) previousUsd += usd;
    if (`${when.getFullYear()}-${when.getMonth()}` === monthKey && when.getDate() <= now.getDate()) monthUsd += usd;
  }

  const days = Array.from({ length: period }, (_, index) => {
    const date = addDays(periodStart, index);
    const key = dayKey(date);
    return { date: key, usd: dayUsd.get(key) ?? 0, tokens: dayTokens.get(key) ?? 0 };
  });
  let peakHour = -1;
  let peakTokens = 0;
  hours.forEach((value, hour) => {
    if (value > peakTokens) {
      peakTokens = value;
      peakHour = hour;
    }
  });
  const dayOfMonth = now.getDate();
  return {
    todayUsd,
    todayTokens,
    todayDelta: percentChange(todayUsd, yesterdayUsd),
    periodUsd,
    periodTokens,
    periodDelta: percentChange(periodUsd, previousUsd),
    projectionUsd: dayOfMonth === 0 ? 0 : (monthUsd / dayOfMonth) * daysInMonth,
    peakLabel: peakHour < 0 ? null : `${peakHour}h às ${peakHour === 23 ? 0 : peakHour + 1}h`,
    peakShare: peakHour < 0 || periodTokens === 0 ? null : Math.round((peakTokens / periodTokens) * 100),
    days,
    models: [...models.entries()]
      .map(([id, value]) => ({ id, label: id, usd: value.usd, tokens: value.tokens }))
      .sort((a, b) => b.usd - a.usd || b.tokens - a.tokens),
    sources: (Object.keys(SOURCE_LABELS) as UsageSourcePoint['id'][]).map((id) => ({
      id,
      label: SOURCE_LABELS[id],
      usd: sources.get(id)?.usd ?? 0,
      tokens: sources.get(id)?.tokens ?? 0,
    })),
    hours,
    projects: [...projects.values()].filter((project) => project.usd > 0 || project.tokens > 0).sort((a, b) => b.usd - a.usd || b.tokens - a.tokens),
  };
}

function sourceId(value: string): UsageSourcePoint['id'] {
  if (value === 'agent' || value === 'workflow') return value;
  return 'chat';
}

function percentChange(current: number, previous: number): number | null {
  if (previous === 0) return null;
  return ((current - previous) / previous) * 100;
}

function startOfDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

function addDays(date: Date, days: number): Date {
  const next = new Date(date);
  next.setDate(next.getDate() + days);
  return next;
}

function dayKey(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${month}-${day}`;
}
