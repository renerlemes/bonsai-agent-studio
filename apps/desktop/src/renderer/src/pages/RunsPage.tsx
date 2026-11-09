import { useEffect, useMemo, useRef, useState } from 'react';
import { TERMINAL_RUN_STATUSES, RunStatusSchema, type Approval, type RunEvent, type RunStatus, type Task, type WorkflowRun } from '@agent-studio/contracts';
import { call, subscribe } from '../api';
import { useApp } from '../app-context';
import { useAction, useAsync } from '../hooks';
import { Badge, Button, Empty, EmptySelectOption, ErrorBanner, Field, InfoBanner, Loading, PageHeader, StatusBadge, Tabs, confirmAction, formatDate, formatDuration, formatRelative, statusLabel } from '../ui';
import { processCommandLine } from '../components/task-session';
import { ChangesReview } from './ProjectsPage';

export function RunsPage({ embedded = false }: { embedded?: boolean } = {}) {
  const { target, currentProject, groups } = useApp();
  const runs = useAsync(() => (currentProject ? call('runs.list', { limit: 500 }) : Promise.resolve([] as WorkflowRun[])), [currentProject?.id]);
  const tasks = useAsync(() => (currentProject ? call('tasks.list', { projectId: currentProject.id }) : Promise.resolve([] as Task[])), [currentProject?.id]);
  const agents = useAsync(() => call('agents.list', {}), []);
  const [status, setStatus] = useState<RunStatus | ''>('');
  const [search, setSearch] = useState('');
  const [openId, setOpenId] = useState<string | null>(target.id ?? null);
  const seenProject = useRef(currentProject?.id);
  const action = useAction();

  useEffect(() => subscribe('run.updated', () => runs.reload()), [runs.reload]);
  useEffect(() => {
    if (seenProject.current === currentProject?.id) return;
    seenProject.current = currentProject?.id;
    setOpenId(null);
  }, [currentProject?.id]);

  if (!currentProject) {
    return (
      <div className={embedded ? 'settings-embed' : 'page'}>
        <PageHeader title="Execuções" subtitle="Selecione um projeto na árvore à esquerda." />
        <Empty title="Nenhum projeto selecionado">Clique em um projeto na árvore para ver as execuções dele.</Empty>
      </div>
    );
  }

  const groupName = groups.find((group) => group.id === currentProject.groupId)?.name ?? 'Sem grupo';
  const projectRuns = (runs.data ?? []).filter((run) => run.projectId === currentProject.id);
  const clearRuns = () => {
    void (async () => {
      const ok = await confirmAction('O histórico de execuções deste projeto será apagado. Execuções em andamento serão encerradas.', {
        title: 'Limpar execuções',
        confirmLabel: 'Limpar',
      });
      if (!ok) return;
      await action.run(async () => {
        await call('runs.clear', { projectId: currentProject.id });
        setOpenId(null);
        runs.reload();
      });
    })();
  };
  const taskTitles = new Map((tasks.data ?? []).map((task) => [task.id, task.title]));
  const agentNames = new Map((agents.data ?? []).map((agent) => [agent.id, agent.name]));
  const query = search.trim().toLowerCase();
  const visible = projectRuns
    .filter((run) => !status || (run.displayStatus ?? run.status) === status)
    .filter((run) => {
      if (!query) return true;
      const haystack = [isDirectRun(run) ? '' : run.workflowName, run.error ?? '', taskLabel(run, taskTitles) ?? '', agentsLabel(run, agentNames)].join(' ').toLowerCase();
      return haystack.includes(query);
    })
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));

  return (
    <div className={embedded ? 'settings-embed' : 'page'}>
      <PageHeader
        title="Execuções"
        subtitle={`${groupName} · ${currentProject.name}`}
        actions={
          <Button variant="danger" onClick={clearRuns} disabled={action.busy || projectRuns.length === 0}>
            <TrashIcon />
            Limpar
          </Button>
        }
      />
      <div className="toolbar">
        <input placeholder="Buscar por tarefa, agente ou workflow…" value={search} onChange={(e) => setSearch(e.target.value)} />
        <select value={status} onChange={(e) => setStatus(e.target.value as RunStatus | '')} aria-label="Status">
          <option value="">Todos os status</option>
          {RunStatusSchema.options.map((id) => (
            <option key={id} value={id}>
              {statusLabel(id)}
            </option>
          ))}
        </select>
      </div>
      <ErrorBanner message={runs.error ?? action.error} onClose={action.clear} />
      {runs.loading && !runs.data ? <Loading /> : null}
      {runs.data && visible.length === 0 ? <Empty title="Nenhuma execução encontrada">Inicie uma execução a partir de um workflow ou de uma tarefa.</Empty> : null}
      {visible.length > 0 ? (
        <div className="task-table run-table">
          <div className="task-table-head">
            <span>Tarefa</span>
            <span>Agente</span>
            <span>Workflow</span>
            <span>Status</span>
            <span>Início</span>
            <span>Duração</span>
            <span />
          </div>
          {visible.map((run) => {
            const errorText = runErrorText(run);
            return (
            <div key={run.id} className="task-row" onClick={() => setOpenId(run.id)}>
              <span className="ellipsis">{taskLabel(run, taskTitles) ?? <span className="muted">—</span>}</span>
              <span className="ellipsis">{agentsLabel(run, agentNames) || <span className="muted">—</span>}</span>
              <div className="task-main">
                {isDirectRun(run) ? (
                  <span className="muted">—</span>
                ) : (
                  <strong className="task-title ellipsis">{run.workflowName}</strong>
                )}
                {errorText ? <div className="task-desc">{errorText}</div> : null}
              </div>
              <span>
                <StatusBadge status={run.displayStatus ?? run.status} />
              </span>
              <span className="muted small">{formatRelative(run.startedAt ?? run.createdAt)}</span>
              <span className="muted small">{formatDuration(run.startedAt, run.finishedAt)}</span>
              <div className="task-actions">
                <button
                  type="button"
                  className="task-icon"
                  aria-label={`Abrir ${run.workflowName}`}
                  title="Abrir"
                  onClick={(event) => {
                    event.stopPropagation();
                    setOpenId(run.id);
                  }}
                >
                  <EyeIcon />
                </button>
              </div>
            </div>
            );
          })}
        </div>
      ) : null}
      {openId ? <RunDetail key={openId} runId={openId} onChanged={runs.reload} onClose={() => setOpenId(null)} /> : null}
    </div>
  );
}

function isDirectRun(run: WorkflowRun): boolean {
  return run.workflowId.startsWith('column-agent:');
}

/** Execução de agente não tem nó de workflow. O nome do agente já aparece na coluna Agente. */
function runErrorText(run: WorkflowRun): string | null {
  if (!run.error) return null;
  if (!isDirectRun(run)) return run.error;
  const text = run.error.replace(/^Nó "[^"]*":\s*/, '').trim();
  return text || null;
}

function taskLabel(run: WorkflowRun, titles: ReadonlyMap<string, string>): string | null {
  if (run.taskId) {
    const title = titles.get(run.taskId);
    if (title) return title;
  }
  const task = run.input.task;
  if (task && typeof task === 'object' && 'title' in task && typeof task.title === 'string' && task.title.trim()) return task.title;
  return null;
}

function agentsLabel(run: WorkflowRun, names: ReadonlyMap<string, string>): string {
  const found: string[] = [];
  for (const node of run.graph.nodes) {
    if (node.type !== 'agent') continue;
    const agentId = typeof node.config.agentId === 'string' ? node.config.agentId : '';
    const name = (agentId && names.get(agentId)) || node.label || '';
    if (name && !found.includes(name)) found.push(name);
  }
  return found.join(', ');
}

type Tab = 'timeline' | 'logs' | 'nodes' | 'changes';

function RunDetail({ runId, onChanged, onClose }: { runId: string; onChanged(): void; onClose(): void }) {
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

  const close = () => {
    if (!action.busy) onClose();
  };

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || document.querySelector('[data-testid="confirm-dialog"]')) return;
      close();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  });

  const d = details.data;
  if (!d) {
    return (
      <div className="confirm-backdrop" onMouseDown={close}>
        <div className="form-dialog run-dialog" role="dialog" aria-modal="true" aria-labelledby="run-detail-title" data-testid="run-detail" onMouseDown={(event) => event.stopPropagation()}>
          <div className="form-dialog-head">
            <h2 id="run-detail-title">Execução</h2>
            <button type="button" className="confirm-close" aria-label="Fechar" onClick={close}>
              <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
                <path d="M4.5 4.5 11.5 11.5M11.5 4.5 4.5 11.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
              </svg>
            </button>
          </div>
          <div className="form-dialog-body">{details.error ? <ErrorBanner message={details.error} /> : <Loading />}</div>
        </div>
      </div>
    );
  }
  const { run } = d;
  const direct = isDirectRun(run);
  const errorText = runErrorText(run);
  const finished = TERMINAL_RUN_STATUSES.includes(run.status);
  const interrupted = !finished && !d.active;
  const pending = d.approvals.filter((a) => a.status === 'pending');
  const timelineEvents = events.filter((e) => e.type !== 'process.output' && !(direct && e.type.startsWith('node.')));

  const cancel = () => {
    void (async () => {
      const ok = await confirmAction('Esta execução será cancelada. Processos em andamento serão encerrados.', {
        title: 'Cancelar execução',
        confirmLabel: 'Cancelar execução',
      });
      if (!ok) return;
      await action.run(async () => {
        await call('runs.cancel', { id: run.id });
        details.reload();
        onChanged();
      });
    })();
  };
  const resume = () =>
    action.run(async () => {
      await call('runs.resume', { id: run.id });
      details.reload();
      onChanged();
    });

  return (
    <div className="confirm-backdrop" onMouseDown={close}>
      <div
        className="form-dialog run-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="run-detail-title"
        data-testid="run-detail"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="form-dialog-head">
          <h2 id="run-detail-title">
            <span className="ellipsis">{isDirectRun(run) ? (taskLabel(run, new Map()) ?? 'Execução') : run.workflowName}</span>
          </h2>
          <StatusBadge status={run.displayStatus ?? run.status} />
          <button type="button" className="confirm-close" aria-label="Fechar" onClick={close}>
            <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
              <path d="M4.5 4.5 11.5 11.5M11.5 4.5 4.5 11.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
            </svg>
          </button>
        </div>
        <div className="form-dialog-body stack">
          <div className="row gap small">
            <span className="muted">Início {formatDate(run.startedAt ?? run.createdAt)}</span>
            <span className="muted">Duração {formatDuration(run.startedAt, run.finishedAt)}</span>
          </div>
          {errorText ? <ErrorBanner message={errorText} /> : null}
          {interrupted ? <InfoBanner tone="warn">{direct ? 'O aplicativo foi encerrado durante esta execução. Retome para continuar ou cancele.' : 'O aplicativo foi encerrado durante esta execução. Retome para continuar dos nós concluídos ou cancele.'}</InfoBanner> : null}
          <ErrorBanner message={action.error} onClose={action.clear} />
          {pending.map((a) => (
            <ApprovalCard key={a.id} approval={a} onResolved={details.reload} />
          ))}
          <Tabs
            value={tab}
            onChange={setTab}
            options={[
              { id: 'timeline', label: `Linha do tempo (${timelineEvents.length})` },
              { id: 'logs', label: 'Logs' },
              { id: 'nodes', label: 'Nós e tentativas' },
              { id: 'changes', label: 'Arquivos alterados' },
            ]}
          />
          {tab === 'timeline' ? <Timeline events={timelineEvents} labels={nodeLabels(direct ? [] : run.graph.nodes)} /> : null}
          {tab === 'logs' ? <Logs events={events} labels={nodeLabels(direct ? [] : run.graph.nodes)} /> : null}
          {tab === 'nodes' && direct ? <Empty title="Nenhum nó" /> : null}
          {tab === 'nodes' && !direct ? (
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
        <div className="form-dialog-actions">
          <Button onClick={close} disabled={action.busy}>
            Fechar
          </Button>
          {interrupted ? (
            <Button variant="primary" onClick={() => void resume()} disabled={action.busy}>
              Retomar
            </Button>
          ) : null}
          {!finished ? (
            <Button variant="danger" onClick={cancel} disabled={action.busy}>
              Cancelar execução
            </Button>
          ) : null}
        </div>
      </div>
    </div>
  );
}

function TrashIcon() {
  return (
    <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
      <path d="M3.2 4.2h9.6M6.2 4.2V2.8h3.6v1.4M4.2 4.2l.6 9h6.4l.6-9" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function EyeIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path d="M1.4 8S3.8 4.2 8 4.2 14.6 8 14.6 8 12.2 11.8 8 11.8 1.4 8 1.4 8z" fill="none" stroke="currentColor" strokeWidth="1.3" />
      <circle cx="8" cy="8" r="1.7" fill="none" stroke="currentColor" strokeWidth="1.3" />
    </svg>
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
        <Badge tone="warn">
          {approval.kind === 'sensitive_command' ? 'Comando sensível' : approval.kind === 'workflow_node' ? 'Aprovação do workflow' : approval.kind === 'directory_trust' ? 'Pasta do projeto' : 'Pedido do agente'}
        </Badge>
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
      return processCommandLine(s('command'), Array.isArray(p.args) ? p.args.filter((item): item is string => typeof item === 'string') : []);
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
            {e.nodeId && labels[e.nodeId] ? <Badge>{labels[e.nodeId]}</Badge> : null}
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
          return { seq: e.seq, node: e.nodeId && labels[e.nodeId] ? labels[e.nodeId] : '', stream, text };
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
          <EmptySelectOption empty={Object.keys(labels).length === 0} />
          {Object.keys(labels).length > 0 ? <option value="">Todos os nós</option> : null}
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
