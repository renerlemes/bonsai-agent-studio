import type { Approval, RunEventType, RunStatus, WorkflowNode } from '@bonsai-agent-studio/contracts';
import type { NodeSnapshot, RunStore } from './executor';

export interface MemoryEvent {
  runId: string;
  nodeId: string | null;
  type: RunEventType;
  payload: Record<string, unknown>;
}

/** Implementação em memória de RunStore (testes e execução headless sem persistência). */
export class MemoryRunStore implements RunStore {
  readonly runStatuses: RunStatus[] = [];
  readonly events: MemoryEvent[] = [];
  readonly nodes = new Map<string, NodeSnapshot[]>();
  readonly approvals = new Map<string, { nodeId: string; kind: Approval['kind']; message: string; status: string; comment: string | null }>();
  private approvalSeq = 0;

  setRunStatus(_runId: string, status: RunStatus): void {
    this.runStatuses.push(status);
  }

  saveNode(_runId: string, node: WorkflowNode, snapshot: NodeSnapshot): void {
    const list = this.nodes.get(node.id) ?? [];
    const idx = list.findIndex((s) => s.attempt === snapshot.attempt);
    if (idx >= 0) list[idx] = { ...snapshot };
    else list.push({ ...snapshot });
    this.nodes.set(node.id, list);
  }

  appendEvent(runId: string, nodeId: string | null, type: RunEventType, payload: Record<string, unknown>): void {
    this.events.push({ runId, nodeId, type, payload });
  }

  createApproval(req: { runId: string; nodeId: string; kind: Approval['kind']; message: string }): string {
    const id = `approval-${++this.approvalSeq}`;
    this.approvals.set(id, { nodeId: req.nodeId, kind: req.kind, message: req.message, status: 'pending', comment: null });
    return id;
  }

  resolveApproval(approvalId: string, decision: 'approved' | 'rejected', comment: string | null): void {
    const a = this.approvals.get(approvalId);
    if (a) {
      a.status = decision;
      a.comment = comment;
    }
  }

  latest(nodeId: string): NodeSnapshot | undefined {
    const list = this.nodes.get(nodeId);
    return list?.[list.length - 1];
  }
}
