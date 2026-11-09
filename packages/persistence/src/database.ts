import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { runMigrations } from './migrations';
import { Sql } from './sql';
import { AgentsRepository } from './repositories/agents';
import { ColumnsRepository } from './repositories/columns';
import { GroupsRepository } from './repositories/groups';
import { AuditRepository } from './repositories/audit';
import { IntegrationsRepository } from './repositories/integrations';
import { ProjectsRepository } from './repositories/projects';
import { RunsRepository } from './repositories/runs';
import { SecretStore, type SecretCipher } from './repositories/secrets';
import { SettingsRepository } from './repositories/settings';
import { McpsRepository } from './repositories/mcps';
import { SkillsRepository } from './repositories/skills';
import { TasksRepository } from './repositories/tasks';
import { WorkflowsRepository } from './repositories/workflows';

export interface OpenDatabaseOptions {
  /** Caminho do arquivo ou ':memory:'. */
  filename: string;
  cipher?: SecretCipher | null;
}

export class AgentStudioDatabase {
  readonly sql: Sql;
  readonly projects: ProjectsRepository;
  readonly groups: GroupsRepository;
  readonly agents: AgentsRepository;
  readonly skills: SkillsRepository;
  readonly mcps: McpsRepository;
  readonly workflows: WorkflowsRepository;
  readonly tasks: TasksRepository;
  readonly columns: ColumnsRepository;
  readonly runs: RunsRepository;
  readonly integrations: IntegrationsRepository;
  readonly settings: SettingsRepository;
  readonly secrets: SecretStore;
  readonly audit: AuditRepository;
  readonly appliedMigrations: number[];

  private constructor(
    private readonly db: DatabaseSync,
    readonly filename: string,
    cipher: SecretCipher | null,
  ) {
    this.sql = new Sql(db);
    this.appliedMigrations = runMigrations(db);
    this.projects = new ProjectsRepository(this.sql);
    this.groups = new GroupsRepository(this.sql);
    this.agents = new AgentsRepository(this.sql);
    this.skills = new SkillsRepository(this.sql);
    this.secrets = new SecretStore(this.sql, cipher);
    this.mcps = new McpsRepository(this.sql, this.secrets);
    this.workflows = new WorkflowsRepository(this.sql);
    this.tasks = new TasksRepository(this.sql);
    this.columns = new ColumnsRepository(this.sql);
    this.runs = new RunsRepository(this.sql);
    this.integrations = new IntegrationsRepository(this.sql);
    this.settings = new SettingsRepository(this.sql);
    this.audit = new AuditRepository(this.sql);
  }

  static open(opts: OpenDatabaseOptions): AgentStudioDatabase {
    if (opts.filename !== ':memory:') mkdirSync(path.dirname(opts.filename), { recursive: true });
    const db = new DatabaseSync(opts.filename);
    db.exec('PRAGMA foreign_keys = ON');
    db.exec('PRAGMA busy_timeout = 5000');
    if (opts.filename !== ':memory:') db.exec('PRAGMA journal_mode = WAL');
    db.exec('PRAGMA synchronous = NORMAL');
    return new AgentStudioDatabase(db, opts.filename, opts.cipher ?? null);
  }

  /**
   * Remove projetos, grupos e o que está ligado a eles (tarefas, colunas, workflows,
   * execuções, agentes, skills e MCP do projeto). Configurações, biblioteca global e integrações ficam.
   * Não apaga pastas no disco.
   */
  clearProjectData(): void {
    this.sql.tx(() => {
      this.mcps.forgetAllProjectSecrets();
      this.sql.run(
        `DELETE FROM tasks
         WHERE project_id IS NOT NULL
            OR column_id IN (SELECT id FROM board_columns)
            OR workflow_id IN (SELECT id FROM workflow_definitions WHERE project_id IS NOT NULL)`,
      );
      this.sql.run(
        `DELETE FROM workflow_runs
         WHERE project_id IN (SELECT id FROM projects)
            OR workflow_id IN (SELECT id FROM workflow_definitions WHERE project_id IS NOT NULL)`,
      );
      this.sql.run('DELETE FROM audit_log WHERE project_id IS NOT NULL');
      this.sql.run('DELETE FROM workflow_definitions WHERE project_id IS NOT NULL');
      this.sql.run('DELETE FROM projects');
      this.sql.run('DELETE FROM project_groups');
    });
  }

  sqliteVersion(): string {
    return String(this.sql.get<{ v: string }>('SELECT sqlite_version() AS v')?.v ?? 'desconhecida');
  }

  foreignKeysEnabled(): boolean {
    return Number(this.sql.get<{ foreign_keys: number }>('PRAGMA foreign_keys')?.foreign_keys) === 1;
  }

  close(): void {
    this.db.close();
  }
}
