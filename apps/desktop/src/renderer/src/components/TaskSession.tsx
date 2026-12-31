import { useEffect, useMemo, useRef, useState } from 'react';
import type { AgentDefinition, RunEvent, Task } from '@bonsai-agent-studio/contracts';
import { call, errorMessage, subscribe } from '../api';
import { useAction, useAsync } from '../hooks';
import { Button, ErrorBanner, statusLabel, statusTone } from '../ui';
import {
  activeAgent,
  currentActivity,
  formatElapsed,
  formatToken,
  formatUsd,
  formatUsdStatus,
  isLiveRun,
  latestPermission,
  pickTaskRun,
  sessionModel,
  summarizeUsage,
  taskVisibleId,
  terminalLines,
} from './TaskSessionData';

const ADAPTER_LABEL: Record<string, string> = {
  'codex-cli': 'Codex',
  'claude-code': 'Claude Code',
  'cursor-agent': 'Cursor CLI',
  opencode: 'OpenCode',
};

const PERMISSION_LABEL: Record<string, string> = {
  read_only: 'Somente leitura',
  workspace_write: 'Leitura e escrita',
  full_access: 'Acesso total',
};

function TokenArrow({ direction }: { direction: 'up' | 'down' }) {
  const down = direction === 'down';
  return (
    <svg className="session-arrow" viewBox="0 0 16 16" aria-hidden="true">
      <path d={down ? 'M8 3.5v9M4.5 9 8 12.5 11.5 9' : 'M8 12.5V3.5M4.5 7 8 3.5 11.5 7'} fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** Acompanhamento da tarefa: terminal da execução e barra com agente, modelo, tokens, valor e tempo. */
export function TaskSession({ task, columnName, embedded = false, onClose, onDelete }: { task: Task; columnName: string | null; embedded?: boolean; onClose(): void; onDelete?(): void }) {
  const runs = useAsync(() => call('runs.list', { limit: 200 }), [task.id]);
  const agents = useAsync(
    () => (task.projectId ? call('agents.list', { projectId: task.projectId }) : Promise.resolve([] as AgentDefinition[])),
    [task.projectId],
  );
  const runId = pickTaskRun(runs.data ?? [], task.id)?.id ?? null;
  const details = useAsync(() => (runId ? call('runs.get', { id: runId }) : Promise.resolve(null)), [runId]);
  const [events, setEvents] = useState<RunEvent[]>([]);
  const [eventsReady, setEventsReady] = useState(false);
  const [eventsError, setEventsError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const action = useAction();
  const scrollRef = useRef<HTMLDivElement>(null);
  const stickRef = useRef(true);

  useEffect(() => subscribe('run.updated', () => runs.reload()), [runs.reload]);

  useEffect(() => {
    if (embedded) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [embedded, onClose]);

  useEffect(() => {
    if (!runId) {
      setEvents([]);
      setEventsReady(true);
      setEventsError(null);
      return;
    }
    let alive = true;
    let lastSeq = 0;
    setEvents([]);
    setEventsReady(false);
    setEventsError(null);
    const load = async () => {
      try {
        const page = await call('runs.events', { id: runId, afterSeq: lastSeq, limit: 5000 });
        if (!alive || page.length === 0) return;
        lastSeq = page[page.length - 1]!.seq;
        setEvents((prev) => [...prev, ...page]);
      } catch (err) {
        if (alive) setEventsError(errorMessage(err));
      } finally {
        if (alive) setEventsReady(true);
      }
    };
    void load();
    const offEvent = subscribe('run.event', (event) => {
      if (event.runId !== runId || event.seq <= lastSeq) return;
      if (event.seq !== lastSeq + 1) {
        void load();
        return;
      }
      lastSeq = event.seq;
      setEvents((prev) => [...prev, event]);
    });
    const offUpdate = subscribe('run.updated', (update) => {
      if (update.runId === runId) details.reload();
    });
    return () => {
      alive = false;
      offEvent();
      offUpdate();
    };
  }, [runId, details.reload]);

  const loaded = details.data && details.data.run.id === runId ? details.data : null;
  const pending = (loaded?.approvals ?? []).filter((approval) => approval.status === 'pending');
  const decide = (approvalId: string, decision: 'approved' | 'rejected') =>
    action.run(async () => {
      await call('approvals.resolve', { approvalId, decision });
      details.reload();
    });
  const run = loaded?.run ?? null;
  const live = run ? isLiveRun(run.status) : false;

  useEffect(() => {
    if (!live) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [live]);

  useEffect(() => {
    const last = events[events.length - 1];
    if (!last || !runId) return;
    if (last.type.startsWith('node.') || last.type.startsWith('run.') || last.type.startsWith('approval.') || last.type === 'process.exited') {
      details.reload();
    }
  }, [events, runId, details.reload]);

  const lines = useMemo(() => terminalLines(events), [events]);
  useEffect(() => {
    const el = scrollRef.current;
    if (stickRef.current && el) el.scrollTop = el.scrollHeight;
  }, [lines, live]);

  const usage = summarizeUsage(events, loaded?.nodes ?? []);
  const agentRef = run ? activeAgent(run, loaded?.nodes ?? []) : null;
  const agent = agentRef?.agentId ? (agents.data?.find((item) => item.id === agentRef.agentId) ?? null) : null;
  const adapter = agent ? (ADAPTER_LABEL[agent.adapterId] ?? agent.adapterId) : null;
  const model = sessionModel(events) || agent?.model.trim() || '—';
  const permission = latestPermission(events);
  const activity = live ? currentActivity(events) : null;
  const tokenTitle = usage.hasUsage
    ? `${usage.input.toLocaleString('pt-BR')} entrada, ${usage.output.toLocaleString('pt-BR')} saída${usage.cache > 0 ? `, ${usage.cache.toLocaleString('pt-BR')} em cache` : ''}`
    : undefined;
  const tone = run ? statusTone(run.status) : 'neutral';
  const detailsTitle = [run?.workflowName, agentRef?.label, permission ? (PERMISSION_LABEL[permission] ?? permission) : null, columnName]
    .filter((item): item is string => Boolean(item))
    .join(' · ');
  const adapterPill = agent ? (adapter ?? agent.name) : null;
  const empty = !runId
    ? runs.loading && !runs.data
      ? 'Carregando…'
      : 'Nenhuma execução desta tarefa'
    : !eventsReady || !loaded
      ? lines.length === 0
        ? 'Carregando…'
        : null
      : lines.length === 0
        ? live
          ? 'Aguardando saída.'
          : 'Esta execução não registrou saída.'
        : null;

  const panel = (
    <>
        <div className="task-session-body">
          <ErrorBanner message={runs.error ?? details.error ?? eventsError} />
          <div
            className="task-terminal"
            ref={scrollRef}
            onScroll={() => {
              const el = scrollRef.current;
              if (!el) return;
              stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
            }}
          >
            {empty ? <div className="term-meta">{empty}</div> : null}
            {lines.map((line) => (
              <div key={line.key} className={`term-line term-${line.tone}`}>
                {line.text}
              </div>
            ))}
            {live ? <div className="term-meta">{run?.status === 'WAITING_APPROVAL' ? 'aguardando aprovação…' : 'em execução…'}</div> : null}
          </div>
        </div>
        {pending.map((approval) => (
          <div key={approval.id} className="task-session-approval">
            <p>{approval.message}</p>
            <ErrorBanner message={action.error} onClose={action.clear} />
            <div className="row gap">
              <Button variant="primary" onClick={() => void decide(approval.id, 'approved')} disabled={action.busy}>
                Aprovar
              </Button>
              <Button variant="danger" onClick={() => void decide(approval.id, 'rejected')} disabled={action.busy}>
                Rejeitar
              </Button>
            </div>
          </div>
        ))}
        <footer className="task-session-status" aria-label="Status da execução">
          <div className="session-pills">
            <span className="session-pill" title={detailsTitle || undefined}>
              <span className="session-dot" data-tone={tone} data-live={live ? 'true' : 'false'} />
              <span>{run ? statusLabel(run.status) : 'Sem execução'}</span>
            </span>
            {adapterPill ? (
              <span className="session-pill" title={agent && adapter && adapter !== agent.name ? agent.name : undefined}>
                <span>{adapterPill}</span>
              </span>
            ) : null}
            {model !== '—' ? (
              <span className="session-pill session-pill-model" title={model}>
                <span>{model}</span>
              </span>
            ) : null}
          </div>
          {usage.hasUsage ? (
            <div className="session-meters" title={tokenTitle}>
              {usage.input > 0 || usage.output > 0 ? (
                <>
                  <span className="session-meter" title="Entrada">
                    <TokenArrow direction="up" />
                    <span>{formatToken(usage.input)}</span>
                  </span>
                  <span className="session-meter" title="Saída">
                    <TokenArrow direction="down" />
                    <span>{formatToken(usage.output)}</span>
                  </span>
                </>
              ) : null}
              {usage.cache > 0 ? (
                <span className="session-cache" title="Cache">
                  {formatToken(usage.cache)} cache
                </span>
              ) : null}
            </div>
          ) : null}
          {run ? (
            <span className="session-cost" title={formatUsd(usage.costUsd ?? 0)}>
              {formatUsdStatus(usage.costUsd ?? 0)}
            </span>
          ) : null}
          <span className="session-aside" title={activity ?? undefined}>
            {activity}
          </span>
          {run ? (
            <span className="session-time">
              <svg viewBox="0 0 16 16" aria-hidden="true">
                <circle cx="8" cy="8" r="5.25" fill="none" stroke="currentColor" strokeWidth="1.3" />
                <path d="M8 4.8V8l2.1 1.4" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
              {formatElapsed(run.startedAt, run.finishedAt, now)}
            </span>
          ) : null}
        </footer>
    </>
  );
  if (embedded) return <div className="task-session-embedded">{panel}</div>;
  return (
    <div className="confirm-backdrop task-session-backdrop" onMouseDown={onClose}>
      <div className="form-dialog task-session" role="dialog" aria-modal="true" aria-labelledby="task-session-title" data-testid="task-session" onMouseDown={(event) => event.stopPropagation()}>
        <div className="form-dialog-head">
          <h2 id="task-session-title">
            <span className="task-session-id">{taskVisibleId(task)}</span>
            <span className="task-session-name">{task.title}</span>
          </h2>
          {onDelete ? (
            <button type="button" className="task-icon danger" aria-label={`Excluir ${task.title}`} title="Excluir" onClick={onDelete}>
              <svg viewBox="0 0 16 16" aria-hidden="true">
                <path d="M3.2 4.2h9.6M6.2 4.2V2.8h3.6v1.4M4.2 4.2l.6 9h6.4l.6-9" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>
          ) : null}
          <button type="button" className="confirm-close" aria-label="Fechar" onClick={onClose}>
            <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
              <path d="M4.5 4.5 11.5 11.5M11.5 4.5 4.5 11.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
            </svg>
          </button>
        </div>
        {panel}
      </div>
    </div>
  );
}

