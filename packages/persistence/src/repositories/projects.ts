import { randomUUID } from 'node:crypto';
import path from 'node:path';
import {
  CreateProjectInputSchema,
  ProjectSettingsSchema,
  UpdateProjectInputSchema,
  type CreateProjectInput,
  type Project,
  type ProjectSettings,
  type UpdateProjectInput,
} from '@bonsai-agent-studio/contracts';
import { ConflictError, NotFoundError, json, nowIso, strOrNull, type Row, type Sql } from '../sql';
import { ensureBoardColumns } from './columns';

function toProject(r: Row): Project {
  return {
    id: String(r.id),
    name: String(r.name),
    path: String(r.path),
    description: String(r.description ?? ''),
    groupId: strOrNull(r.group_id),
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
    lastOpenedAt: strOrNull(r.last_opened_at),
  };
}

export class ProjectsRepository {
  constructor(private readonly sql: Sql) {}

  list(): Project[] {
    return this.sql
      .all('SELECT * FROM projects ORDER BY last_opened_at IS NULL, last_opened_at DESC, name COLLATE NOCASE')
      .map(toProject);
  }

  find(id: string): Project | null {
    const r = this.sql.get('SELECT * FROM projects WHERE id = ?', id);
    return r ? toProject(r) : null;
  }

  get(id: string): Project {
    const p = this.find(id);
    if (!p) throw new NotFoundError('Projeto', id);
    return p;
  }

  create(input: CreateProjectInput): Project {
    const data = CreateProjectInputSchema.parse(input);
    const normalized = path.resolve(data.path);
    if (this.sql.get('SELECT id FROM projects WHERE path = ?', normalized)) {
      throw new ConflictError(`Já existe um projeto para a pasta ${normalized}`);
    }
    const groupId = data.groupId ?? null;
    this.assertGroup(groupId, true);
    const id = randomUUID();
    const now = nowIso();
    this.sql.run(
      'INSERT INTO projects (id, name, path, description, group_id, created_at, updated_at, last_opened_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      id,
      data.name,
      normalized,
      data.description ?? '',
      groupId,
      now,
      now,
      now,
    );
    ensureBoardColumns(this.sql, id);
    return this.get(id);
  }

  private assertGroup(groupId: string | null, required = false): void {
    if (!groupId) {
      if (required) throw new ConflictError('O projeto precisa pertencer a um grupo.');
      return;
    }
    if (!this.sql.get('SELECT id FROM project_groups WHERE id = ?', groupId)) {
      throw new NotFoundError('Grupo', groupId);
    }
  }

  update(input: UpdateProjectInput): Project {
    const data = UpdateProjectInputSchema.parse(input);
    const current = this.get(data.id);
    const groupId = data.groupId === undefined ? current.groupId : data.groupId;
    this.assertGroup(groupId, data.groupId !== undefined);
    this.sql.run(
      'UPDATE projects SET name = ?, description = ?, group_id = ?, updated_at = ? WHERE id = ?',
      data.name ?? current.name,
      data.description ?? current.description,
      groupId,
      nowIso(),
      data.id,
    );
    return this.get(data.id);
  }

  touchOpened(id: string): Project {
    this.sql.run('UPDATE projects SET last_opened_at = ? WHERE id = ?', nowIso(), id);
    return this.get(id);
  }

  delete(id: string): boolean {
    return this.sql.run('DELETE FROM projects WHERE id = ?', id).changes > 0;
  }

  getSettings(id: string): ProjectSettings {
    const r = this.sql.get<{ settings_json: string }>('SELECT settings_json FROM projects WHERE id = ?', id);
    if (!r) throw new NotFoundError('Projeto', id);
    return ProjectSettingsSchema.parse(json(r.settings_json, {}));
  }

  saveSettings(id: string, settings: ProjectSettings): ProjectSettings {
    const data = ProjectSettingsSchema.parse(settings);
    const r = this.sql.run('UPDATE projects SET settings_json = ?, updated_at = ? WHERE id = ?', JSON.stringify(data), nowIso(), id);
    if (r.changes === 0) throw new NotFoundError('Projeto', id);
    return data;
  }
}
