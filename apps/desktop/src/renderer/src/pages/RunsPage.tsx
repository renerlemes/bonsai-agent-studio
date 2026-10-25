import { useEffect, useMemo, useRef, useState } from 'react';
import { TERMINAL_RUN_STATUSES, type Approval, type RunEvent } from '@agent-studio/contracts';
import { call, subscribe } from '../api';
import { useApp } from '../app-context';
import { useAction, useAsync } from '../hooks';
import { Badge, Button, Empty, ErrorBanner, Field, InfoBanner, Loading, PageHeader, StatusBadge, Tabs, confirmAction, formatDate, formatDuration } from '../ui';
import { ChangesReview } from './ProjectsPage';

export function RunsPage() {
  const { target, projects } = useApp();
  const runs = useAsync(() => call('runs.list', { limit: 200 }), []);
  const [selectedId, setSelectedId] = useState<string | null>(target.id ?? null);

  useEffect(() => subscribe('run.updated', () => runs.reload()), [runs.reload]);

  return (
    <div className="page">
      <PageHeader title="Execuções" subtitle="Histórico e acompanhamento em tempo real das execuções de workflows." actions={<Button onClick={runs.reload}>Atualizar</Button>} />
      <ErrorBanner message={runs.error} />
      <div className="split">
        <section className="card list-pane">
          {runs.loading && !runs.data ? <Loading /> : null}
          {runs.data?.length === 0 ? <Empty title="Nenhuma execução">Inicie uma execução a partir de um workflow ou de uma tarefa.</Empty> : null}
          <ul className="select-list">
            {runs.data?.map((r) => (
              <li key={r.id}>
                <button type="button" className={`select-item ${r.id === selectedId ? 'active' : ''}`} onClick={() => setSelectedId(r.id)}>
                  <span className="row between">
                    <strong className="ellipsis">{r.workflowName}</strong>
                    <StatusBadge status={r.status} />
                  </span>
                  <span className="muted small">
                    v{r.workflowVersion} · {projects.find((p) => p.id === r.projectId)?.name ?? 'projeto removido'} · {formatDate(r.createdAt)}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </section>
        <section className="detail-pane">{selectedId ? <RunDetail key={selectedId} runId={selectedId} onChanged={runs.reload} /> : <Empty title="Selecione uma execução" />}</section>
      </div>
    </div>
  );
}

type Tab = 'timeline' | 'logs' | 'nodes' | 'changes';

function RunDetail({ runId, onChanged }: { runId: string; onChanged(): void }) {
  const details = useAsync(() => call('runs.get', { id: runId }), [runId]);
  const [events, setEvents] = useState<RunEvent[]>([]);
  const [tab, setTab] = useState<Tab>('timeline');
  const action = useAction();
  const lastSeq = useRef(0);

  useEffect(() => {
    let alive = true;
    lastSeq.current = 0;
    setEvents([]);
    const load = async () => {
      const page = await call('runs.events', { id: runId, afterSeq: lastSeq.current, limit: 5000 });
      if (!alive || page.length === 0) return;
      lastSeq.current = page[page.length - 1]!.seq;
      setEvents((prev) => [...prev, ...page]);
    };
    void load();
    const offEvent = subscribe('run.event', (e) => {
      if (e.runId !== runId || e.seq <= lastSeq.current) return;
      if (e.seq !== lastSeq.current + 1) {
        void load();
        return;
      }
      lastSeq.current = e.seq;
      setEvents((prev) => [...prev, e]);
    });
    const offUpdate = subscribe('run.updated', (u) => {
      if (u.runId === runId) details.reload();
    });
    return () => {
      alive = false;
      offEvent();
      offUpdate();
    };
  }, [runId, details.reload]);

  useEffect(() => {
    const last = events[events.length - 1];
    if (last && (last.type.startsWith('node.') || last.type.startsWith('approval.'))) details.reload();
  }, [events, details.reload]);

  const d = details.data;
  if (!d) return details.error ? <ErrorBanner message={details.error} /> : <Loading />;
  const { run } = d;
  const finished = TERMINAL_RUN_STATUSES.includes(run.status);
  const interrupted = !finished && !d.active;
  const pending = d.approvals.filter((a) => a.status === 'pending');

  const cancel = () => {
    if (!confirmAction('Cancelar esta execução? Processos em andamento serão encerrados.')) return;
    void action.run(async () => {
      await call('runs.cancel', { id: run.id });
      details.reload();
      onChanged();
    });
  };
  const resume = () =>
    action.run(async () => {
      await call('runs.resume', { id: run.id });
      details.reload();
      onChanged();
    });

  return (
    <div className="card stack">
      <div className="row between">
        <div>
          <h2>
            {run.workflowName} <span className="muted">v{run.workflowVersion}</span>
          </h2>
          <div className="row gap small">
            <StatusBadge status={run.status} />
            <span className="muted">Início {formatDate(run.startedAt ?? run.createdAt)}</span>
            <span className="muted">Duração {formatDuration(run.startedAt, run.finishedAt)}</span>
          </div>
        </div>
        <div className="row gap">
          {interrupted ? (
            <Button variant="primary" onClick={() => void resume()} disabled={action.busy}>
              Retomar
            </Button>
          ) : null}
          {!finished ? (
            <Button variant="danger" onClick={cancel} disabled={action.busy}>
              Cancelar
            </Button>
          ) : null}
        </div>
      </div>
      {run.error ? <ErrorBanner message={run.error} /> : null}
      {interrupted ? <InfoBanner tone="warn">O aplicativo foi encerrado durante esta execução. Retome para continuar dos nós concluídos ou cancele.</InfoBanner> : null}
      <ErrorBanner message={action.error} onClose={action.clear} />
      {pending.map((a) => (
        <ApprovalCard key={a.id} approval={a} onResolved={details.reload} />
      ))}
      <Tabs
        value={tab}
        onChange={setTab}
        options={[
          { id: 'timeline', label: `Linha do tempo (${events.length})` },
          { id: 'logs', label: 'Logs' },
          { id: 'nodes', label: 'Nós e tentativas' },
          { id: 'changes', label: 'Arquivos alterados' },
        ]}
      />
      {tab === 'timeline' ? <Timeline events={events.filter((e) => e.type !== 'process.output')} labels={nodeLabels(run.graph.nodes)} /> : null}
      {tab === 'logs' ? <Logs events={events} labels={nodeLabels(run.graph.nodes)} /> : null}
      {tab === 'nodes' ? (
        <table className="table">
          <thead>
            <tr>
              <th>Nó</th>
              <th>Tipo</th>
              <th>Tentativa</th>
              <th>Status</th>
              <th>Código</th>
              <th>Duração</th>
              <th>Erro</th>
            </tr>
          </thead>
          <tbody>
            {d.nodes.map((n) => (
              <tr key={n.id}>
                <td>{nodeLabels(run.graph.nodes)[n.nodeId] ?? n.nodeId}</td>
                <td className="mono small">{n.nodeType}</td>
                <td>{n.attempt}</td>
                <td>
                  <StatusBadge status={n.status} />
                </td>
                <td className="mono">{n.exitCode ?? '—'}</td>
                <td>{formatDuration(n.startedAt, n.finishedAt)}</td>
                <td className="small">{n.error ?? ''}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
      {tab === 'changes' ? <ChangesReview projectId={run.projectId} /> : null}
    </div>
  );
}

const nodeLabels = (nodes: { id: string; label: string }[]): Record<string, string> => Object.fromEntries(nodes.map((n) => [n.id, n.label || n.id]));

function ApprovalCard({ approval, onResolved }: { approval: Approval; onResolved(): void }) {
  const [comment, setComment] = useState('');
  const action = useAction();
  const decide = (decision: 'approved' | 'rejected') =>
    action.run(async () => {
      await call('approvals.resolve', { approvalId: approval.id, decision, comment: comment || undefined });
      onResolved();
    });
  return (
    <div className="card inset stack approval">
      <div className="row between">
        <strong>{approval.message}</strong>
        <Badge tone="warn">{approval.kind === 'sensitive_command' ? 'comando sensível' : approval.kind === 'workflow_node' ? 'aprovação do workflow' : 'pedido do agente'}</Badge>
      </div>
      {Object.keys(approval.details).length > 0 ? <pre className="prose mono small">{JSON.stringify(approval.details, null, 2)}</pre> : null}
      <Field label="Comentário (opcional)">
        <input value={comment} onChange={(e) => setComment(e.target.value)} maxLength={4000} />
      </Field>
      <ErrorBanner message={action.error} onClose={action.clear} />
      <div className="row gap">
        <Button variant="primary" onClick={() => void decide('approved')} disabled={action.busy}>
          Aprovar
        </Button>
        <Button variant="danger" onClick={() => void decide('rejected')} disabled={action.busy}>
          Rejeitar
        </Button>
      </div>
    </div>
  );
}

const EVENT_LABEL: Partial<Record<RunEvent['type'], string>> = {
  'run.created': 'Execução criada',
  'run.status_changed': 'Status da execução',
  'run.completed': 'Execução concluída',
  'run.failed': 'Execução falhou',
  'run.cancelled': 'Execução cancelada',
  'run.interrupted': 'Execução interrompida',
  'run.resumed': 'Execução retomada',
  'node.status_changed': 'Status do nó',
  'node.retry_scheduled': 'Nova tentativa agendada',
  'node.skipped': 'Nó pulado',
  'process.started': 'Processo iniciado',
  'process.exited': 'Processo encerrado',
  'process.cancelled': 'Processo cancelado',
  'agent.message': 'Mensagem do agente',
  'tool.started': 'Ferramenta iniciada',
  'tool.completed': 'Ferramenta concluída',
  'input.requested': 'Entrada solicitada',
  'approval.requested': 'Aprovação solicitada',
  'approval.resolved': 'Aprovação decidida',
  'files.changed': 'Arquivos alterados',
  log: 'Log',
};

function summarize(e: RunEvent): string {
  const p = e.payload;
  const s = (k: string) => (typeof p[k] === 'string' || typeof p[k] === 'number' || typeof p[k] === 'boolean' ? String(p[k]) : null);
  switch (e.type) {
    case 'run.status_changed':
    case 'node.status_changed':
      return [s('from'), s('to')].filter(Boolean).join(' → ') || (s('status') ?? '');
    case 'process.started':
      return `${s('command') ?? ''} ${Array.isArray(p.args) ? (p.args as unknown[]).join(' ') : ''}`.trim();
    case 'process.exited':
      return `estado ${s('state') ?? '?'} · código ${s('exitCode') ?? '—'} · ${s('durationMs') ?? '?'} ms${s('reason') ? ` · ${s('reason')}` : ''}`;
    case 'agent.message':
    case 'log':
    case 'approval.requested':
    case 'input.requested':
      return s('text') ?? s('message') ?? '';
    case 'tool.started':
    case 'tool.completed':
      return `${s('tool') ?? ''} ${s('detail') ?? ''}`.trim();
    case 'files.changed':
      return Array.isArray(p.files) ? (p.files as unknown[]).slice(0, 10).join(', ') : '';
    default:
      return s('error') ?? s('reason') ?? s('message') ?? '';
  }
}

function Timeline({ events, labels }: { events: RunEvent[]; labels: Record<string, string> }) {
  const [open, setOpen] = useState<number | null>(null);
  if (events.length === 0) return <Empty title="Sem eventos ainda" />;
  return (
    <ol className="timeline">
      {events.map((e) => (
        <li key={e.seq} className={`tl-${e.type.split('.')[0]} ${e.type.endsWith('failed') || (e.type === 'log' && e.payload.level === 'error') ? 'tl-error' : ''}`}>
          <button type="button" className="tl-row" onClick={() => setOpen(open === e.seq ? null : e.seq)}>
            <span className="mono small muted">{new Date(e.createdAt).toLocaleTimeString('pt-BR')}</span>
            <span className="tl-type">{EVENT_LABEL[e.type] ?? e.type}</span>
            {e.nodeId ? <Badge>{labels[e.nodeId] ?? e.nodeId}</Badge> : null}
            <span className="tl-summary ellipsis">{summarize(e)}</span>
          </button>
          {open === e.seq ? <pre className="prose mono small">{JSON.stringify(e.payload, null, 2)}</pre> : null}
        </li>
      ))}
    </ol>
  );
}

function Logs({ events, labels }: { events: RunEvent[]; labels: Record<string, string> }) {
  const [node, setNode] = useState('');
  const [query, setQuery] = useState('');
  const [follow, setFollow] = useState(true);
  const ref = useRef<HTMLPreElement>(null);
  const lines = useMemo(
    () =>
      events
        .filter((e) => e.type === 'process.output' || e.type === 'agent.message' || e.type === 'log')
        .filter((e) => !node || e.nodeId === node)
        .map((e) => {
          const text = typeof e.payload.text === 'string' ? e.payload.text : typeof e.payload.message === 'string' ? e.payload.message : '';
          const stream = e.type === 'process.output' ? (e.payload.stream === 'stderr' ? 'stderr' : 'stdout') : e.type === 'log' ? 'log' : 'agent';
          return { seq: e.seq, node: e.nodeId ? (labels[e.nodeId] ?? e.nodeId) : '', stream, text };
        })
        .filter((l) => !query || l.text.toLowerCase().includes(query.toLowerCase())),
    [events, node, query, labels],
  );
  useEffect(() => {
    if (follow && ref.current) ref.current.scrollTop = ref.current.scrollHeight;
  }, [lines, follow]);
  return (
    <div className="stack">
      <div className="toolbar">
        <select value={node} onChange={(e) => setNode(e.target.value)} aria-label="Nó">
          <option value="">Todos os nós</option>
          {Object.entries(labels).map(([id, label]) => (
            <option key={id} value={id}>
              {label}
            </option>
          ))}
        </select>
        <input placeholder="Filtrar texto…" value={query} onChange={(e) => setQuery(e.target.value)} />
        <label className="check">
          <input type="checkbox" checked={follow} onChange={(e) => setFollow(e.target.checked)} />
          Acompanhar
        </label>
      </div>
      <pre className="logs" ref={ref}>
        {lines.length === 0 ? <span className="muted">Sem saída.</span> : null}
        {lines.map((l) => (
          <div key={l.seq} className={`log-line log-${l.stream}`}>
            {l.node ? <span className="log-node">[{l.node}]</span> : null} {l.text}
          </div>
        ))}
      </pre>
    </div>
  );
}
