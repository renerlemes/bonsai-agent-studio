import { randomUUID } from 'node:crypto';
import { SaveSkillInputSchema, type SaveSkillInput, type SkillDefinition } from '@bonsai-agent-studio/contracts';
import { NotFoundError, nowIso, strOrNull, type Row, type Sql } from '../sql';

function toSkill(r: Row): SkillDefinition {
  return {
    id: String(r.id),
    name: String(r.name),
    description: String(r.description ?? ''),
    contentMd: String(r.content_md ?? ''),
    scope: r.scope === 'project' ? 'project' : 'global',
    projectId: strOrNull(r.project_id),
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
  };
}

export class SkillsRepository {
  constructor(private readonly sql: Sql) {}

  /** Skills globais + skills do projeto informado (ou todas, se omitido). */
  list(projectId?: string): SkillDefinition[] {
    const rows = projectId
      ? this.sql.all("SELECT * FROM skill_definitions WHERE scope = 'global' OR project_id = ? ORDER BY name COLLATE NOCASE", projectId)
      : this.sql.all('SELECT * FROM skill_definitions ORDER BY name COLLATE NOCASE');
    return rows.map(toSkill);
  }

  find(id: string): SkillDefinition | null {
    const r = this.sql.get('SELECT * FROM skill_definitions WHERE id = ?', id);
    return r ? toSkill(r) : null;
  }

  get(id: string): SkillDefinition {
    const s = this.find(id);
    if (!s) throw new NotFoundError('Skill', id);
    return s;
  }

  getMany(ids: readonly string[]): SkillDefinition[] {
    return ids.map((id) => this.find(id)).filter((s): s is SkillDefinition => s !== null);
  }

  /** Cria a skill ou atualiza a existente. */
  save(input: SaveSkillInput): SkillDefinition {
    const data = SaveSkillInputSchema.parse(input);
    const now = nowIso();
    return this.sql.tx(() => {
      const current = data.id ? this.find(data.id) : null;
      if (!current) {
        const id = data.id ?? randomUUID();
        this.sql.run(
          `INSERT INTO skill_definitions (id, name, description, content_md, scope, project_id, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          id,
          data.name,
          data.description,
          data.contentMd,
          data.scope,
          data.projectId,
          now,
          now,
        );
        return this.get(id);
      }
      this.sql.run(
        `UPDATE skill_definitions SET name = ?, description = ?, content_md = ?, scope = ?, project_id = ?, updated_at = ? WHERE id = ?`,
        data.name,
        data.description,
        data.contentMd,
        data.scope,
        data.projectId,
        now,
        current.id,
      );
      return this.get(current.id);
    });
  }

  delete(id: string): boolean {
    const current = this.find(id);
    if (!current) return false;
    if (current.scope === 'global') {
      const copies = this.sql.all<{ id: string }>("SELECT id FROM skill_definitions WHERE scope = 'project' AND name = ?", current.name);
      for (const copy of copies) this.delete(copy.id);
    }
    return this.sql.run('DELETE FROM skill_definitions WHERE id = ?', id).changes > 0;
  }
}
