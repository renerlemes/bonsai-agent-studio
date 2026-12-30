import { randomUUID } from 'node:crypto';
import {
  AgentLimitsSchema,
  AgentPermissionPolicySchema,
  SaveAgentInputSchema,
  type AgentDefinition,
  type SaveAgentInput,
} from '@bonsai-agent-studio/contracts';
import { NotFoundError, json, nowIso, strOrNull, type Row, type Sql } from '../sql';

export class AgentsRepository {
  constructor(private readonly sql: Sql) {}

  private hydrate(r: Row): AgentDefinition {
    const id = String(r.id);
    const skillIds = this.sql
      .all<{ skill_id: string }>('SELECT skill_id FROM agent_skills WHERE agent_id = ? ORDER BY position', id)
      .map((s) => s.skill_id);
    return {
      id,
      name: String(r.name),
      role: String(r.role ?? ''),
      instructions: String(r.instructions ?? ''),
      model: String(r.model ?? ''),
      adapterId: String(r.adapter_id),
      skillIds,
      limits: AgentLimitsSchema.parse(json(r.limits_json, {})),
      permissions: AgentPermissionPolicySchema.parse(json(r.permissions_json, {})),
      projectId: strOrNull(r.project_id),
      accountId: strOrNull(r.account_id),
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    };
  }

  list(projectId?: string): AgentDefinition[] {
    const rows = projectId
      ? this.sql.all('SELECT * FROM agent_definitions WHERE project_id IS NULL OR project_id = ? ORDER BY name COLLATE NOCASE', projectId)
      : this.sql.all('SELECT * FROM agent_definitions ORDER BY name COLLATE NOCASE');
    return rows.map((r) => this.hydrate(r));
  }

  find(id: string): AgentDefinition | null {
    const r = this.sql.get('SELECT * FROM agent_definitions WHERE id = ?', id);
    return r ? this.hydrate(r) : null;
  }

  get(id: string): AgentDefinition {
    const a = this.find(id);
    if (!a) throw new NotFoundError('Agente', id);
    return a;
  }

  save(input: SaveAgentInput): AgentDefinition {
    const data = SaveAgentInputSchema.parse(input);
    const now = nowIso();
    const id = data.id ?? randomUUID();
    this.sql.tx(() => {
      const exists = data.id ? this.sql.get('SELECT id FROM agent_definitions WHERE id = ?', data.id) : undefined;
      if (exists) {
        this.sql.run(
          `UPDATE agent_definitions SET name = ?, role = ?, instructions = ?, model = ?, adapter_id = ?,
             limits_json = ?, permissions_json = ?, project_id = ?, account_id = ?, updated_at = ? WHERE id = ?`,
          data.name,
          data.role,
          data.instructions,
          data.model,
          data.adapterId,
          JSON.stringify(data.limits),
          JSON.stringify(data.permissions),
          data.projectId,
          data.accountId,
          now,
          id,
        );
      } else {
        this.sql.run(
          `INSERT INTO agent_definitions (id, name, role, instructions, model, adapter_id, limits_json, permissions_json, project_id, account_id, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          id,
          data.name,
          data.role,
          data.instructions,
          data.model,
          data.adapterId,
          JSON.stringify(data.limits),
          JSON.stringify(data.permissions),
          data.projectId,
          data.accountId,
          now,
          now,
        );
      }
      this.sql.run('DELETE FROM agent_skills WHERE agent_id = ?', id);
      [...new Set(data.skillIds)].forEach((skillId, position) => {
        this.sql.run('INSERT INTO agent_skills (agent_id, skill_id, position) VALUES (?, ?, ?)', id, skillId, position);
      });
    });
    return this.get(id);
  }

  duplicate(id: string): AgentDefinition {
    const a = this.get(id);
    const { id: _omit, createdAt: _c, updatedAt: _u, ...rest } = a;
    return this.save({ ...rest, name: `${a.name} (cópia)` });
  }

  delete(id: string): boolean {
    const current = this.find(id);
    if (!current) return false;
    if (current.projectId === null) {
      const copies = this.sql.all<{ id: string }>('SELECT id FROM agent_definitions WHERE project_id IS NOT NULL AND name = ?', current.name);
      for (const copy of copies) this.delete(copy.id);
    }
    return this.sql.run('DELETE FROM agent_definitions WHERE id = ?', id).changes > 0;
  }
}
