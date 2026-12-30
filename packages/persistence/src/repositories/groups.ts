import { randomUUID } from 'node:crypto';
import { SaveProjectGroupInputSchema, type ProjectGroup, type SaveProjectGroupInput } from '@bonsai-agent-studio/contracts';
import { NotFoundError, nowIso, type Sql } from '../sql';

function toGroup(r: Record<string, unknown>): ProjectGroup {
  return {
    id: String(r.id),
    name: String(r.name),
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
  };
}

/** Nome do produto que reúne vários projetos (pastas). Excluir o grupo remove esses projetos do cadastro, sem apagar as pastas no disco. */
export class GroupsRepository {
  constructor(private readonly sql: Sql) {}

  list(): ProjectGroup[] {
    return this.sql.all('SELECT * FROM project_groups ORDER BY name COLLATE NOCASE').map(toGroup);
  }

  find(id: string): ProjectGroup | null {
    const r = this.sql.get('SELECT * FROM project_groups WHERE id = ?', id);
    return r ? toGroup(r) : null;
  }

  save(input: SaveProjectGroupInput): ProjectGroup {
    const data = SaveProjectGroupInputSchema.parse(input);
    const now = nowIso();
    if (data.id) {
      const r = this.sql.run('UPDATE project_groups SET name = ?, updated_at = ? WHERE id = ?', data.name, now, data.id);
      if (r.changes === 0) throw new NotFoundError('Grupo', data.id);
      return this.find(data.id)!;
    }
    const id = randomUUID();
    this.sql.run('INSERT INTO project_groups (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)', id, data.name, now, now);
    return this.find(id)!;
  }

  delete(id: string): boolean {
    if (!this.find(id)) return false;
    this.sql.tx(() => {
      this.sql.run('DELETE FROM projects WHERE group_id = ?', id);
      this.sql.run('DELETE FROM project_groups WHERE id = ?', id);
    });
    return true;
  }
}
