import { randomUUID } from 'node:crypto';
import { SaveWorkflowInputSchema, WorkflowGraphSchema, type SaveWorkflowInput, type WorkflowDefinition } from '@bonsai-agent-studio/contracts';
import { NotFoundError, json, nowIso, strOrNull, type Row, type Sql } from '../sql';

export class WorkflowsRepository {
  constructor(private readonly sql: Sql) {}

  private toDefinition(r: Row): WorkflowDefinition {
    return {
      id: String(r.id),
      name: String(r.name),
      description: String(r.description ?? ''),
      projectId: strOrNull(r.project_id),
      graph: WorkflowGraphSchema.parse(json(r.graph_json, {})),
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    };
  }

  list(): WorkflowDefinition[] {
    return this.sql.all('SELECT * FROM workflow_definitions WHERE hidden = 0 ORDER BY updated_at DESC').map((r) => this.toDefinition(r));
  }

  find(id: string): WorkflowDefinition | null {
    const row = this.sql.get('SELECT * FROM workflow_definitions WHERE id = ?', id);
    return row ? this.toDefinition(row) : null;
  }

  get(id: string): WorkflowDefinition {
    const workflow = this.find(id);
    if (!workflow) throw new NotFoundError('Workflow', id);
    return workflow;
  }

  save(input: SaveWorkflowInput, options?: { hidden?: boolean }): WorkflowDefinition {
    const data = SaveWorkflowInputSchema.parse(input);
    const now = nowIso();
    const graphJson = JSON.stringify(data.graph);
    const hidden = options?.hidden ? 1 : 0;
    return this.sql.tx(() => {
      const current = data.id ? this.find(data.id) : null;
      if (!current) {
        const id = data.id ?? randomUUID();
        this.sql.run(
          'INSERT INTO workflow_definitions (id, name, description, project_id, hidden, graph_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
          id,
          data.name,
          data.description,
          data.projectId,
          hidden,
          graphJson,
          now,
          now,
        );
        return this.get(id);
      }
      this.sql.run(
        'UPDATE workflow_definitions SET name = ?, description = ?, project_id = ?, graph_json = ?, hidden = CASE WHEN ? = 1 THEN 1 ELSE hidden END, updated_at = ? WHERE id = ?',
        data.name,
        data.description,
        data.projectId,
        graphJson,
        hidden,
        now,
        current.id,
      );
      return this.get(current.id);
    });
  }

  delete(id: string): boolean {
    return this.sql.run('DELETE FROM workflow_definitions WHERE id = ?', id).changes > 0;
  }
}
