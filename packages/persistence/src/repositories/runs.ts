import { randomUUID } from 'node:crypto';
import {
  TERMINAL_RUN_STATUSES,
  classifyAgentReport,
  WorkflowGraphSchema,
  type Approval,
  type NodeRun,
  type NodeStatus,
  type RunEvent,
  type RunEventType,
  type RunStatus,
  type WorkflowGraph,
  type WorkflowRun,
} from '@bonsai-agent-studio/contracts';
import { NotFoundError, json, nowIso, numOrNull, strOrNull, type Row, type Sql } from '../sql';

function toRun(r: Row): WorkflowRun {
  return {
    id: String(r.id),
    workflowId: String(r.workflow_id),
    workflowName: String(r.workflow_name),
    graph: WorkflowGraphSchema.parse(json(r.graph_json, {})),
    projectId: String(r.project_id),
    taskId: strOrNull(r.task_id),
    status: r.status as RunStatus,
    input: json<Record<string, unknown>>(r.input_json, {}),
    error: strOrNull(r.error),
    createdAt: String(r.created_at),
    startedAt: strOrNull(r.started_at),
    finishedAt: strOrNull(r.finished_at),
    displayStatus: r.status as RunStatus,
  };
}

function toNodeRun(r: Row): NodeRun {
  return {
    id: String(r.id),
    runId: String(r.run_id),
    nodeId: String(r.node_id),
    nodeType: String(r.node_type),
    status: r.status as NodeStatus,
    attempt: Number(r.attempt),
    output: r.output_json ? json<Record<string, unknown>>(r.output_json, {}) : null,
    error: strOrNull(r.error),
    exitCode: numOrNull(r.exit_code),
    startedAt: strOrNull(r.started_at),
    finishedAt: strOrNull(r.finished_at),
  };
}

function toApproval(r: Row): Approval {
  return {
    id: String(r.id),
    runId: String(r.run_id),
    nodeId: String(r.node_id),
    kind: r.kind as Approval['kind'],
    message: String(r.message),
    details: json<Record<string, unknown>>(r.details_json, {}),
    status: r.status as Approval['status'],
    requestedAt: String(r.requested_at),
    decidedAt: strOrNull(r.decided_at),
    comment: strOrNull(r.comment),
  };
}

function toEvent(r: Row): RunEvent {
  return {
    id: Number(r.id),
    runId: String(r.run_id),
    nodeId: strOrNull(r.node_id),
    seq: Number(r.seq),
    type: r.type as RunEventType,
    payload: json<Record<string, unknown>>(r.payload_json, {}),
    createdAt: String(r.created_at),
  };
}

export interface CreateRunParams {
  workflowId: string;
  workflowName: string;
  graph: WorkflowGraph;
  projectId: string;
  taskId: string | null;
  input: Record<string, unknown>;
}

export interface NodeSnapshotRecord {
  status: NodeStatus;
  attempt: number;
  output: Record<string, unknown> | null;
  error: string | null;
  exitCode: number | null;
  startedAt: string | null;
  finishedAt: string | null;
}

export class RunsRepository {
  private readonly seqCache = new Map<string, number>();

  constructor(private readonly sql: Sql) {}

  create(p: CreateRunParams): WorkflowRun {
    const id = randomUUID();
    this.sql.run(
      `INSERT INTO workflow_runs (id, workflow_id, workflow_name, graph_json, project_id, task_id, status, input_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 'PENDING', ?, ?)`,
      id,
      p.workflowId,
      p.workflowName,
      JSON.stringify(p.graph),
      p.projectId,
      p.taskId,
      JSON.stringify(p.input),
      nowIso(),
    );
    return this.get(id);
  }

  find(id: string): WorkflowRun | null {
    const r = this.sql.get('SELECT * FROM workflow_runs WHERE id = ?', id);
    return r ? toRun(r) : null;
  }

  get(id: string): WorkflowRun {
    const r = this.find(id);
    if (!r) throw new NotFoundError('Execução', id);
    return this.withDisplayStatus([r])[0]!;
  }

  list(limit = 100): WorkflowRun[] {
    return this.withDisplayStatus(this.sql.all('SELECT * FROM workflow_runs ORDER BY created_at DESC LIMIT ?', limit).map(toRun));
  }

  /** Ajusta só o status exibido. O status gravado continua o da máquina de estados. */
  private withDisplayStatus(runs: WorkflowRun[]): WorkflowRun[] {
    if (runs.length === 0) return runs;
    const ids = runs.map((run) => run.id);
    const pending = this.pendingRunIds(ids);
    const done = runs.filter((run) => run.status === 'SUCCEEDED' && !pending.has(run.id));
    const reports = this.lastAgentReports(done.map((run) => run.id));
    const approved = this.approvedRunIds(done.map((run) => run.id));
    return runs.map((run) => {
      if (pending.has(run.id)) return { ...run, displayStatus: 'WAITING_APPROVAL' };
      if (run.status !== 'SUCCEEDED') return run;
      const outcome = classifyAgentReport(reports.get(run.id) ?? '');
      if (outcome === 'error') return { ...run, displayStatus: 'FAILED' };
      if (outcome === 'approval' && !approved.has(run.id)) return { ...run, displayStatus: 'WAITING_APPROVAL' };
      return run;
    });
  }

  private lastAgentReports(ids: string[]): Map<string, string> {
    if (ids.length === 0) return new Map();
    const placeholders = ids.map(() => '?').join(',');
    const rows = this.sql.all<{ run_id: string; payload_json: string }>(
      `SELECT e.run_id, e.payload_json FROM run_events e
       INNER JOIN (
         SELECT run_id, MAX(seq) AS seq FROM run_events
         WHERE type = 'agent.message' AND run_id IN (${placeholders})
           AND COALESCE(json_extract(payload_json, '$.reasoning'), 0) = 0
         GROUP BY run_id
       ) last ON last.run_id = e.run_id AND last.seq = e.seq`,
      ...ids,
    );
    const reports = new Map<string, string>();
    for (const row of rows) {
      try {
        const payload = JSON.parse(String(row.payload_json)) as { text?: unknown };
        if (typeof payload.text === 'string') reports.set(String(row.run_id), payload.text);
      } catch {
        // payload inválido não altera o status exibido
      }
    }
    return reports;
  }

  private pendingRunIds(ids: string[]): Set<string> {
    if (ids.length === 0) return new Set();
    const placeholders = ids.map(() => '?').join(',');
    const rows = this.sql.all<{ run_id: string }>(`SELECT DISTINCT run_id FROM approvals WHERE status = 'pending' AND run_id IN (${placeholders})`, ...ids);
    return new Set(rows.map((row) => String(row.run_id)));
  }

  private approvedRunIds(ids: string[]): Set<string> {
    if (ids.length === 0) return new Set();
    const placeholders = ids.map(() => '?').join(',');
    const rows = this.sql.all<{ run_id: string }>(`SELECT DISTINCT run_id FROM approvals WHERE status = 'approved' AND run_id IN (${placeholders})`, ...ids);
    return new Set(rows.map((row) => String(row.run_id)));
  }

  listByTask(taskId: string, limit = 12): WorkflowRun[] {
    return this.sql.all('SELECT * FROM workflow_runs WHERE task_id = ? ORDER BY created_at DESC LIMIT ?', taskId, limit).map(toRun);
  }

  idsByProject(projectId: string): string[] {
    return this.sql.all<{ id: string }>('SELECT id FROM workflow_runs WHERE project_id = ?', projectId).map((row) => String(row.id));
  }

  /** Apaga as execuções do projeto. Eventos e nós saem em cascata; aprovações saem antes, para o contador não herdar órfãs. */
  deleteByProject(projectId: string): number {
    const ids = this.idsByProject(projectId);
    if (ids.length === 0) return 0;
    const placeholders = ids.map(() => '?').join(',');
    this.sql.run(`DELETE FROM approvals WHERE run_id IN (${placeholders})`, ...ids);
    const result = this.sql.run('DELETE FROM workflow_runs WHERE project_id = ?', projectId);
    for (const id of ids) this.seqCache.delete(id);
    return result.changes;
  }

  listActive(): WorkflowRun[] {
    const placeholders = TERMINAL_RUN_STATUSES.map(() => '?').join(',');
    return this.sql.all(`SELECT * FROM workflow_runs WHERE status NOT IN (${placeholders}) ORDER BY created_at`, ...TERMINAL_RUN_STATUSES).map(toRun);
  }

  listByStatus(statuses: readonly RunStatus[], limit = 20): WorkflowRun[] {
    const placeholders = statuses.map(() => '?').join(',');
    return this.sql.all(`SELECT * FROM workflow_runs WHERE status IN (${placeholders}) ORDER BY created_at DESC LIMIT ?`, ...statuses, limit).map(toRun);
  }

  setStatus(id: string, status: RunStatus, patch: { error?: string | null; startedAt?: string; finishedAt?: string } = {}): void {
    const sets = ['status = ?'];
    const params: (string | null)[] = [status];
    if (patch.error !== undefined) {
      sets.push('error = ?');
      params.push(patch.error);
    }
    if (patch.startedAt) {
      sets.push('started_at = ?');
      params.push(patch.startedAt);
    }
    if (patch.finishedAt) {
      sets.push('finished_at = ?');
      params.push(patch.finishedAt);
    }
    this.sql.run(`UPDATE workflow_runs SET ${sets.join(', ')} WHERE id = ?`, ...params, id);
  }

  saveNode(runId: string, nodeId: string, nodeType: string, s: NodeSnapshotRecord): void {
    this.sql.run(
      `INSERT INTO node_runs (id, run_id, node_id, node_type, attempt, status, output_json, error, exit_code, started_at, finished_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (run_id, node_id, attempt) DO UPDATE SET
         status = excluded.status, output_json = excluded.output_json, error = excluded.error,
         exit_code = excluded.exit_code, started_at = excluded.started_at, finished_at = excluded.finished_at`,
      randomUUID(),
      runId,
      nodeId,
      nodeType,
      s.attempt,
      s.status,
      s.output ? JSON.stringify(s.output) : null,
      s.error,
      s.exitCode,
      s.startedAt,
      s.finishedAt,
    );
  }

  nodeRuns(runId: string): NodeRun[] {
    return this.sql.all('SELECT * FROM node_runs WHERE run_id = ? ORDER BY started_at IS NULL, started_at, node_id, attempt', runId).map(toNodeRun);
  }

  /** Última tentativa de cada nó (para retomada). */
  latestNodeSnapshots(runId: string): Record<string, NodeSnapshotRecord> {
    const out: Record<string, NodeSnapshotRecord> = {};
    for (const n of this.sql.all('SELECT * FROM node_runs WHERE run_id = ? ORDER BY attempt', runId).map(toNodeRun)) {
      out[n.nodeId] = { status: n.status, attempt: n.attempt, output: n.output, error: n.error, exitCode: n.exitCode, startedAt: n.startedAt, finishedAt: n.finishedAt };
    }
    return out;
  }

  appendEvent(runId: string, nodeId: string | null, type: RunEventType, payload: Record<string, unknown>): RunEvent {
    let seq = this.seqCache.get(runId);
    if (seq === undefined) {
      seq = Number(this.sql.get<{ s: number }>('SELECT COALESCE(MAX(seq), 0) AS s FROM run_events WHERE run_id = ?', runId)?.s ?? 0);
    }
    seq += 1;
    this.seqCache.set(runId, seq);
    const createdAt = nowIso();
    const r = this.sql.run('INSERT INTO run_events (run_id, node_id, seq, type, payload_json, created_at) VALUES (?, ?, ?, ?, ?, ?)', runId, nodeId, seq, type, JSON.stringify(payload), createdAt);
    return { id: r.lastInsertRowid, runId, nodeId, seq, type, payload, createdAt };
  }

  events(runId: string, afterSeq = 0, limit = 2000): RunEvent[] {
    return this.sql.all('SELECT * FROM run_events WHERE run_id = ? AND seq > ? ORDER BY seq LIMIT ?', runId, afterSeq, limit).map(toEvent);
  }

  createApproval(req: { runId: string; nodeId: string; kind: Approval['kind']; message: string; details: Record<string, unknown> }): string {
    const id = randomUUID();
    this.sql.run(
      `INSERT INTO approvals (id, run_id, node_id, kind, message, details_json, status, requested_at) VALUES (?, ?, ?, ?, ?, ?, 'pending', ?)`,
      id,
      req.runId,
      req.nodeId,
      req.kind,
      req.message,
      JSON.stringify(req.details),
      nowIso(),
    );
    return id;
  }

  resolveApproval(id: string, decision: 'approved' | 'rejected' | 'expired', comment: string | null): Approval {
    const r = this.sql.run("UPDATE approvals SET status = ?, decided_at = ?, comment = ? WHERE id = ? AND status = 'pending'", decision, nowIso(), comment, id);
    if (r.changes === 0 && !this.findApproval(id)) throw new NotFoundError('Aprovação', id);
    return this.getApproval(id);
  }

  findApproval(id: string): Approval | null {
    const r = this.sql.get('SELECT * FROM approvals WHERE id = ?', id);
    return r ? toApproval(r) : null;
  }

  getApproval(id: string): Approval {
    const a = this.findApproval(id);
    if (!a) throw new NotFoundError('Aprovação', id);
    return a;
  }

  approvals(runId: string): Approval[] {
    return this.sql.all('SELECT * FROM approvals WHERE run_id = ? ORDER BY requested_at', runId).map(toApproval);
  }

  pendingApprovals(): Approval[] {
    return this.sql
      .all(
        `SELECT approvals.* FROM approvals
         INNER JOIN workflow_runs ON workflow_runs.id = approvals.run_id
         WHERE approvals.status = 'pending'
         ORDER BY approvals.requested_at`,
      )
      .map(toApproval);
  }
}
