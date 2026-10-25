import { randomUUID } from 'node:crypto';
import { SaveSkillInputSchema, type SaveSkillInput, type SkillDefinition, type SkillVersion } from '@agent-studio/contracts';
import { NotFoundError, json, nowIso, strOrNull, type Row, type Sql } from '../sql';

function toSkill(r: Row): SkillDefinition {
  return {
    id: String(r.id),
    name: String(r.name),
    description: String(r.description ?? ''),
    contentMd: String(r.content_md ?? ''),
    tags: json<string[]>(r.tags_json, []),
    version: Number(r.version),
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

  /** Cria a skill ou, se o conteúdo mudou, registra uma nova versão. */
  save(input: SaveSkillInput): SkillDefinition {
    const data = SaveSkillInputSchema.parse(input);
    const now = nowIso();
    return this.sql.tx(() => {
      const current = data.id ? this.find(data.id) : null;
      if (!current) {
        const id = data.id ?? randomUUID();
        this.sql.run(
          `INSERT INTO skill_definitions (id, name, description, content_md, tags_json, version, scope, project_id, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`,
          id,
          data.name,
          data.description,
          data.contentMd,
          JSON.stringify(data.tags),
          data.scope,
          data.projectId,
          now,
          now,
        );
        this.sql.run('INSERT INTO skill_versions (skill_id, version, description, content_md, created_at) VALUES (?, 1, ?, ?, ?)', id, data.description, data.contentMd, now);
        return this.get(id);
      }
      const contentChanged = current.contentMd !== data.contentMd || current.description !== data.description;
      const version = contentChanged ? current.version + 1 : current.version;
      this.sql.run(
        `UPDATE skill_definitions SET name = ?, description = ?, content_md = ?, tags_json = ?, version = ?, scope = ?, project_id = ?, updated_at = ? WHERE id = ?`,
        data.name,
        data.description,
        data.contentMd,
        JSON.stringify(data.tags),
        version,
        data.scope,
        data.projectId,
        now,
        current.id,
      );
      if (contentChanged) {
        this.sql.run('INSERT INTO skill_versions (skill_id, version, description, content_md, created_at) VALUES (?, ?, ?, ?, ?)', current.id, version, data.description, data.contentMd, now);
      }
      return this.get(current.id);
    });
  }

  versions(id: string): SkillVersion[] {
    return this.sql
      .all('SELECT * FROM skill_versions WHERE skill_id = ? ORDER BY version DESC', id)
      .map((r) => ({
        skillId: String(r.skill_id),
        version: Number(r.version),
        contentMd: String(r.content_md),
        description: String(r.description ?? ''),
        createdAt: String(r.created_at),
      }));
  }

  delete(id: string): boolean {
    return this.sql.run('DELETE FROM skill_definitions WHERE id = ?', id).changes > 0;
  }
}
