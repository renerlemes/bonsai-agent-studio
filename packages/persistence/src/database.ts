import { randomUUID } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, readSync, realpathSync, renameSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';
import { MIGRATIONS, runMigrations } from './migrations';
import { Sql } from './sql';
import { AccountsRepository } from './repositories/accounts';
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
import { ChatThreadsRepository } from './repositories/chat-threads';
import { ConversationsRepository } from './repositories/conversations';
import { TasksRepository } from './repositories/tasks';
import { UsageRepository } from './repositories/usage';
import { WorkflowsRepository } from './repositories/workflows';

export interface OpenDatabaseOptions {
  /** Caminho do arquivo ou ':memory:'. */
  filename: string;
  cipher?: SecretCipher | null;
}

const NEWEST_SCHEMA = Math.max(...MIGRATIONS.map((migration) => migration.version));

function samePath(left: string, right: string): boolean {
  const a = path.resolve(left);
  const b = path.resolve(right);
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}

function sqliteHeader(file: string): boolean {
  try {
    const stat = statSync(file);
    if (!stat.isFile() || stat.size < 100) return false;
  } catch {
    return false;
  }
  const fd = openSync(file, 'r');
  try {
    const buf = Buffer.alloc(16);
    return readSync(fd, buf, 0, 16, 0) === 16 && buf.toString('utf8') === 'SQLite format 3\u0000';
  } finally {
    closeSync(fd);
  }
}

function schemaVersion(raw: DatabaseSync): number {
  try {
    const row = raw.prepare('SELECT MAX(version) AS v FROM schema_migrations').get() as { v: number | bigint | null } | undefined;
    const version = Number(row?.v ?? 0);
    if (!Number.isInteger(version) || version < 1) throw new Error('O arquivo não é um banco do Bonsai Agent Studio.');
    return version;
  } catch (err) {
    if (err instanceof Error && err.message === 'O arquivo não é um banco do Bonsai Agent Studio.') throw err;
    throw new Error('O arquivo não é um banco do Bonsai Agent Studio.');
  }
}

function removeDatabaseFiles(file: string): void {
  rmSync(file, { force: true });
  rmSync(`${file}-wal`, { force: true });
  rmSync(`${file}-shm`, { force: true });
}

function moveDatabase(from: string, to: string): void {
  removeDatabaseFiles(to);
  for (const suffix of ['', '-wal', '-shm']) {
    if (existsSync(from + suffix)) renameSync(from + suffix, to + suffix);
  }
}

export class BonsaiAgentStudioDatabase {
  sql!: Sql;
  projects!: ProjectsRepository;
  groups!: GroupsRepository;
  accounts!: AccountsRepository;
  agents!: AgentsRepository;
  skills!: SkillsRepository;
  mcps!: McpsRepository;
  workflows!: WorkflowsRepository;
  tasks!: TasksRepository;
  conversations!: ConversationsRepository;
  chatThreads!: ChatThreadsRepository;
  columns!: ColumnsRepository;
  runs!: RunsRepository;
  integrations!: IntegrationsRepository;
  settings!: SettingsRepository;
  secrets!: SecretStore;
  audit!: AuditRepository;
  usage!: UsageRepository;
  appliedMigrations!: number[];

  private db!: DatabaseSync;
  private readonly cipher: SecretCipher | null;

  private constructor(
    readonly filename: string,
    cipher: SecretCipher | null,
  ) {
    this.cipher = cipher;
  }

  static open(opts: OpenDatabaseOptions): BonsaiAgentStudioDatabase {
    if (opts.filename !== ':memory:') mkdirSync(path.dirname(opts.filename), { recursive: true });
    const database = new BonsaiAgentStudioDatabase(opts.filename, opts.cipher ?? null);
    database.openAt(opts.filename);
    return database;
  }

  private openAt(filename: string): void {
    const raw = new DatabaseSync(filename);
    raw.exec('PRAGMA foreign_keys = ON');
    raw.exec('PRAGMA busy_timeout = 5000');
    if (filename !== ':memory:') raw.exec('PRAGMA journal_mode = WAL');
    raw.exec('PRAGMA synchronous = NORMAL');
    this.attach(raw);
  }

  /** Troca a conexão aberta. Quem guarda este objeto passa a ver os repositórios novos. */
  private attach(raw: DatabaseSync): void {
    this.db = raw;
    this.sql = new Sql(raw);
    this.appliedMigrations = runMigrations(raw);
    this.projects = new ProjectsRepository(this.sql);
    this.groups = new GroupsRepository(this.sql);
    this.accounts = new AccountsRepository(this.sql);
    this.agents = new AgentsRepository(this.sql);
    this.skills = new SkillsRepository(this.sql);
    this.secrets = new SecretStore(this.sql, this.cipher);
    this.mcps = new McpsRepository(this.sql, this.secrets);
    this.workflows = new WorkflowsRepository(this.sql);
    this.tasks = new TasksRepository(this.sql);
    this.conversations = new ConversationsRepository(this.sql);
    this.chatThreads = new ChatThreadsRepository(this.sql);
    this.columns = new ColumnsRepository(this.sql);
    this.runs = new RunsRepository(this.sql);
    this.integrations = new IntegrationsRepository(this.sql);
    this.settings = new SettingsRepository(this.sql);
    this.audit = new AuditRepository(this.sql);
    this.usage = new UsageRepository(this.sql);
  }

  private assertOutsideLive(target: string): void {
    if (this.filename === ':memory:') return;
    const live = path.resolve(this.filename);
    if ([live, `${live}-wal`, `${live}-shm`].some((item) => samePath(item, target))) {
      throw new Error('Escolha um arquivo diferente do banco em uso.');
    }
  }

  /** Cópia consistente do banco aberto. O arquivo de destino é sobrescrito. */
  async exportTo(destination: string): Promise<void> {
    if (destination.includes('\0')) throw new Error('O caminho do arquivo é inválido.');
    const target = path.resolve(destination);
    this.assertOutsideLive(target);
    mkdirSync(path.dirname(target), { recursive: true });
    await backup(this.db, target);
  }

  /**
   * Substitui o arquivo em uso pela cópia escolhida.
   * A origem é lida sem gravação, para incluir o WAL sem alterar o arquivo do usuário.
   * Um banco de versão mais nova é recusado. Migrações que faltam rodam ao reabrir.
   */
  async replaceWith(sourcePath: string): Promise<void> {
    if (this.filename === ':memory:') throw new Error('Este banco não pode ser substituído por um arquivo.');
    if (sourcePath.includes('\0')) throw new Error('O caminho do arquivo é inválido.');
    const source = path.resolve(sourcePath);
    if (!sqliteHeader(source)) throw new Error('O arquivo não é um banco do Bonsai Agent Studio.');
    const live = path.resolve(this.filename);
    const sourceReal = realpathSync(source);
    const liveReal = existsSync(live) ? realpathSync(live) : live;
    if (samePath(sourceReal, liveReal)) throw new Error('Esse arquivo já é o banco em uso.');
    this.assertOutsideLive(sourceReal);

    const staging = path.join(path.dirname(live), `.bonsai-agent-studio-import-${randomUUID()}.db`);
    let sourceDb: DatabaseSync | null = null;
    try {
      try {
        sourceDb = new DatabaseSync(sourceReal, { readOnly: true });
      } catch {
        throw new Error('O arquivo não é um banco do Bonsai Agent Studio.');
      }
      const version = schemaVersion(sourceDb);
      if (version > NEWEST_SCHEMA) throw new Error('Esse banco foi criado por uma versão mais nova do Bonsai Agent Studio.');
      await backup(sourceDb, staging);
    } finally {
      sourceDb?.close();
    }

    const previous = `${live}.previous`;
    let closed = false;
    let moved = false;
    try {
      this.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
      this.db.close();
      closed = true;
      moveDatabase(live, previous);
      moved = true;
      moveDatabase(staging, live);
      this.openAt(live);
      closed = false;
      this.settings.getGlobal();
    } catch (err) {
      try {
        if (!closed) {
          try {
            this.db.close();
          } catch {
            // A conexão já pode ter sido fechada no meio da troca.
          }
          closed = true;
        }
        if (moved) {
          removeDatabaseFiles(live);
          if (existsSync(previous)) moveDatabase(previous, live);
        }
        if (closed) this.openAt(this.filename);
      } catch {
        const reason = err instanceof Error ? err.message : 'Não foi possível importar o banco.';
        throw new Error(`${reason} A cópia anterior ficou em ${previous}.`);
      }
      throw err;
    } finally {
      removeDatabaseFiles(staging);
    }
    removeDatabaseFiles(previous);
  }

  /**
   * Remove projetos, grupos e o que está ligado a eles (tarefas, colunas, workflows,
   * execuções, agentes, skills, MCP do projeto e o consumo gravado). Configurações, biblioteca global e integrações ficam.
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
      this.sql.run('DELETE FROM usage_events');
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
