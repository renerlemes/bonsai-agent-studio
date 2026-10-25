import { randomUUID } from 'node:crypto';
import {
  SaveWorkflowInputSchema,
  WorkflowGraphSchema,
  type SaveWorkflowInput,
  type WorkflowDefinition,
  type WorkflowGraph,
  type WorkflowVersionSummary,
} from '@agent-studio/contracts';
import { NotFoundError, json, nowIso, strOrNull, type Row, type Sql } from '../sql';

export class WorkflowsRepository {
  constructor(private readonly sql: Sql) {}

  private toDefinition(r: Row, graphJson: unknown, version: number): WorkflowDefinition {
    return {
      id: String(r.id),
      name: String(r.name),
      description: String(r.description ?? ''),
      projectId: strOrNull(r.project_id),
      currentVersion: version,
      graph: WorkflowGraphSchema.parse(json(graphJson, {})),
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    };
  }

  list(): WorkflowDefinition[] {
    return this.sql
      .all(
        `SELECT w.*, v.graph_json FROM workflow_definitions w
         JOIN workflow_versions v ON v.workflow_id = w.id AND v.version = w.current_version
         ORDER BY w.updated_at DESC`,
      )
      .map((r) => this.toDefinition(r, r.graph_json, Number(r.current_version)));
  }

  find(id: string, version?: number): WorkflowDefinition | null {
    const w = this.sql.get('SELECT * FROM workflow_definitions WHERE id = ?', id);
    if (!w) return null;
    const v = version ?? Number(w.current_version);
    const row = this.sql.get<{ graph_json: string }>('SELECT graph_json FROM workflow_versions WHERE workflow_id = ? AND version = ?', id, v);
    if (!row) return null;
    return this.toDefinition(w, row.graph_json, v);
  }

  get(id: string, version?: number): WorkflowDefinition {
    const w = this.find(id, version);
    if (!w) throw new NotFoundError('Workflow', version ? `${id}@v${version}` : id);
    return w;
  }

  /** Salva; cria uma nova versão imutável sempre que o grafo muda. */
  save(input: SaveWorkflowInput): WorkflowDefinition {
    const data = SaveWorkflowInputSchema.parse(input);
    const now = nowIso();
    const graphJson = JSON.stringify(data.graph);
    return this.sql.tx(() => {
      const current = data.id ? this.find(data.id) : null;
      if (!current) {
        const id = data.id ?? randomUUID();
        this.sql.run(
          'INSERT INTO workflow_definitions (id, name, description, project_id, current_version, created_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, ?)',
          id,
          data.name,
          data.description,
          data.projectId,
          now,
          now,
        );
        this.sql.run('INSERT INTO workflow_versions (workflow_id, version, graph_json, created_at) VALUES (?, 1, ?, ?)', id, graphJson, now);
        return this.get(id);
      }
      const changed = JSON.stringify(current.graph) !== graphJson;
      const version = changed ? current.currentVersion + 1 : current.currentVersion;
      if (changed) {
        this.sql.run('INSERT INTO workflow_versions (workflow_id, version, graph_json, created_at) VALUES (?, ?, ?, ?)', current.id, version, graphJson, now);
      }
      this.sql.run(
        'UPDATE workflow_definitions SET name = ?, description = ?, project_id = ?, current_version = ?, updated_at = ? WHERE id = ?',
        data.name,
        data.description,
        data.projectId,
        version,
        now,
        current.id,
      );
      return this.get(current.id);
    });
  }

  versions(id: string): WorkflowVersionSummary[] {
    return this.sql
      .all('SELECT workflow_id, version, created_at FROM workflow_versions WHERE workflow_id = ? ORDER BY version DESC', id)
      .map((r) => ({ workflowId: String(r.workflow_id), version: Number(r.version), createdAt: String(r.created_at) }));
  }

  delete(id: string): boolean {
    return this.sql.run('DELETE FROM workflow_definitions WHERE id = ?', id).changes > 0;
  }

  graphOf(id: string, version: number): WorkflowGraph {
    return this.get(id, version).graph;
  }
}
