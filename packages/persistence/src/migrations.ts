import type { DatabaseSync } from 'node:sqlite';
import { forkExistingProjectLinks } from './repositories/integrations';

export interface Migration {
  version: number;
  name: string;
  sql: string;
  /** Recria uma tabela referenciada por outras. O pragma fica fora da transação. */
  foreignKeys?: false;
  /** Roda antes do SQL. Serve para um campo acrescentado numa migration que o banco já tinha aplicado. */
  apply?: (db: DatabaseSync) => void;
}

export const MIGRATIONS: readonly Migration[] = [
  {
    version: 1,
    name: 'initial_schema',
    sql: `
CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE projects (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  path TEXT NOT NULL UNIQUE COLLATE NOCASE,
  description TEXT NOT NULL DEFAULT '',
  settings_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  last_opened_at TEXT
);

CREATE TABLE agent_definitions (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT '',
  instructions TEXT NOT NULL DEFAULT '',
  provider TEXT NOT NULL DEFAULT '',
  model TEXT NOT NULL DEFAULT '',
  adapter_id TEXT NOT NULL,
  limits_json TEXT NOT NULL,
  permissions_json TEXT NOT NULL,
  project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE skill_definitions (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  content_md TEXT NOT NULL DEFAULT '',
  tags_json TEXT NOT NULL DEFAULT '[]',
  version INTEGER NOT NULL DEFAULT 1,
  scope TEXT NOT NULL CHECK (scope IN ('global', 'project')),
  project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK ((scope = 'global' AND project_id IS NULL) OR (scope = 'project' AND project_id IS NOT NULL))
);

CREATE TABLE skill_versions (
  skill_id TEXT NOT NULL REFERENCES skill_definitions(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  content_md TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (skill_id, version)
);

CREATE TABLE agent_skills (
  agent_id TEXT NOT NULL REFERENCES agent_definitions(id) ON DELETE CASCADE,
  skill_id TEXT NOT NULL REFERENCES skill_definitions(id) ON DELETE CASCADE,
  position INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (agent_id, skill_id)
);

CREATE TABLE agent_tools (
  agent_id TEXT NOT NULL REFERENCES agent_definitions(id) ON DELETE CASCADE,
  tool_id TEXT NOT NULL,
  config_json TEXT NOT NULL DEFAULT '{}',
  PRIMARY KEY (agent_id, tool_id)
);

CREATE TABLE workflow_definitions (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
  current_version INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE workflow_versions (
  workflow_id TEXT NOT NULL REFERENCES workflow_definitions(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  graph_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (workflow_id, version)
);

CREATE TABLE integration_connections (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL CHECK (provider IN ('azure_devops', 'linear', 'jira')),
  name TEXT NOT NULL,
  config_json TEXT NOT NULL DEFAULT '{}',
  secret_ref TEXT,
  status TEXT NOT NULL DEFAULT 'untested',
  allow_write INTEGER NOT NULL DEFAULT 0,
  last_tested_at TEXT,
  last_test_message TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- Segredos cifrados pelo armazenamento seguro do SO (Electron safeStorage / DPAPI no Windows).
CREATE TABLE secrets (
  ref TEXT PRIMARY KEY,
  ciphertext BLOB NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE external_projects (
  id TEXT PRIMARY KEY,
  connection_id TEXT NOT NULL REFERENCES integration_connections(id) ON DELETE CASCADE,
  external_id TEXT NOT NULL,
  key TEXT,
  name TEXT NOT NULL,
  url TEXT,
  raw_json TEXT NOT NULL DEFAULT '{}',
  synced_at TEXT NOT NULL,
  UNIQUE (connection_id, external_id)
);

CREATE TABLE external_tasks (
  id TEXT PRIMARY KEY,
  connection_id TEXT NOT NULL REFERENCES integration_connections(id) ON DELETE CASCADE,
  external_project_id TEXT REFERENCES external_projects(id) ON DELETE SET NULL,
  external_id TEXT NOT NULL,
  raw_json TEXT NOT NULL DEFAULT '{}',
  external_updated_at TEXT,
  synced_at TEXT NOT NULL,
  UNIQUE (connection_id, external_id)
);

CREATE TABLE tasks (
  id TEXT PRIMARY KEY,
  source TEXT NOT NULL CHECK (source IN ('local', 'azure_devops', 'linear', 'jira')),
  external_task_id TEXT UNIQUE REFERENCES external_tasks(id) ON DELETE SET NULL,
  external_key TEXT,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL,
  external_state TEXT,
  priority TEXT,
  assignee TEXT,
  labels_json TEXT NOT NULL DEFAULT '[]',
  acceptance_criteria TEXT NOT NULL DEFAULT '',
  url TEXT,
  project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
  workflow_id TEXT REFERENCES workflow_definitions(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE task_sync_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  connection_id TEXT NOT NULL REFERENCES integration_connections(id) ON DELETE CASCADE,
  external_task_id TEXT REFERENCES external_tasks(id) ON DELETE SET NULL,
  direction TEXT NOT NULL CHECK (direction IN ('import', 'export')),
  operation TEXT NOT NULL,
  status TEXT NOT NULL,
  detail_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);

CREATE TABLE workflow_runs (
  id TEXT PRIMARY KEY,
  workflow_id TEXT NOT NULL REFERENCES workflow_definitions(id) ON DELETE CASCADE,
  workflow_version INTEGER NOT NULL,
  workflow_name TEXT NOT NULL,
  graph_json TEXT NOT NULL,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  task_id TEXT REFERENCES tasks(id) ON DELETE SET NULL,
  status TEXT NOT NULL,
  input_json TEXT NOT NULL DEFAULT '{}',
  error TEXT,
  created_at TEXT NOT NULL,
  started_at TEXT,
  finished_at TEXT,
  FOREIGN KEY (workflow_id, workflow_version) REFERENCES workflow_versions(workflow_id, version)
);

CREATE TABLE node_runs (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES workflow_runs(id) ON DELETE CASCADE,
  node_id TEXT NOT NULL,
  node_type TEXT NOT NULL,
  attempt INTEGER NOT NULL,
  status TEXT NOT NULL,
  output_json TEXT,
  error TEXT,
  exit_code INTEGER,
  started_at TEXT,
  finished_at TEXT,
  UNIQUE (run_id, node_id, attempt)
);

CREATE TABLE run_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL REFERENCES workflow_runs(id) ON DELETE CASCADE,
  node_id TEXT,
  seq INTEGER NOT NULL,
  type TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (run_id, seq)
);

CREATE TABLE approvals (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES workflow_runs(id) ON DELETE CASCADE,
  node_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  message TEXT NOT NULL,
  details_json TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'rejected', 'expired')),
  requested_at TEXT NOT NULL,
  decided_at TEXT,
  comment TEXT
);

CREATE INDEX idx_tasks_project ON tasks(project_id);
CREATE INDEX idx_tasks_status ON tasks(status);
CREATE INDEX idx_runs_status ON workflow_runs(status);
CREATE INDEX idx_runs_created ON workflow_runs(created_at);
CREATE INDEX idx_node_runs_run ON node_runs(run_id);
CREATE INDEX idx_events_run ON run_events(run_id, seq);
CREATE INDEX idx_approvals_status ON approvals(status);
`,
  },
  {
    version: 2,
    name: 'audit_log',
    sql: `
CREATE TABLE audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  action TEXT NOT NULL,
  project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
  target TEXT NOT NULL,
  outcome TEXT NOT NULL CHECK (outcome IN ('ok', 'error')),
  details_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);
CREATE INDEX idx_audit_created ON audit_log(created_at);
`,
  },
  {
    version: 3,
    name: 'project_groups',
    sql: `
CREATE TABLE project_groups (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
ALTER TABLE projects ADD COLUMN group_id TEXT REFERENCES project_groups(id) ON DELETE SET NULL;
CREATE INDEX idx_projects_group ON projects(group_id);
`,
  },
  {
    version: 4,
    name: 'task_local_number',
    sql: `
ALTER TABLE tasks ADD COLUMN local_number INTEGER;
UPDATE tasks
SET local_number = (
  SELECT n FROM (
    SELECT id, ROW_NUMBER() OVER (ORDER BY created_at, id) AS n
    FROM tasks
    WHERE source = 'local'
  ) numbered
  WHERE numbered.id = tasks.id
)
WHERE source = 'local';
CREATE UNIQUE INDEX idx_tasks_local_number ON tasks(local_number) WHERE local_number IS NOT NULL;
`,
  },
  {
    version: 5,
    name: 'board_columns',
    sql: `
CREATE TABLE board_columns (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  position INTEGER NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_board_columns_project ON board_columns(project_id, position);
ALTER TABLE tasks ADD COLUMN column_id TEXT REFERENCES board_columns(id) ON DELETE SET NULL;
CREATE INDEX idx_tasks_column ON tasks(column_id);
`,
  },
  {
    version: 6,
    name: 'board_column_settings',
    sql: `
ALTER TABLE board_columns ADD COLUMN description TEXT NOT NULL DEFAULT '';
ALTER TABLE board_columns ADD COLUMN icon TEXT NOT NULL DEFAULT 'circle';
ALTER TABLE board_columns ADD COLUMN color TEXT NOT NULL DEFAULT '#8b98a8';
ALTER TABLE board_columns ADD COLUMN backlog INTEGER NOT NULL DEFAULT 0;
ALTER TABLE board_columns ADD COLUMN start_agent INTEGER NOT NULL DEFAULT 0;
ALTER TABLE board_columns ADD COLUMN agent_id TEXT REFERENCES agent_definitions(id) ON DELETE SET NULL;
ALTER TABLE board_columns ADD COLUMN model TEXT NOT NULL DEFAULT '';
ALTER TABLE board_columns ADD COLUMN permission_mode TEXT NOT NULL DEFAULT 'auto';
ALTER TABLE board_columns ADD COLUMN handoff_context INTEGER NOT NULL DEFAULT 0;
ALTER TABLE board_columns ADD COLUMN status_key TEXT;
UPDATE board_columns SET backlog = 1 WHERE name = 'Backlog' COLLATE NOCASE;
UPDATE board_columns SET status_key = name WHERE name IN ('Backlog', 'Planejamento', 'Executando', 'Testes', 'Concluída');
UPDATE board_columns SET icon = 'list', color = '#5b8cff' WHERE name = 'Planejamento';
UPDATE board_columns SET icon = 'terminal', color = '#f97316' WHERE name = 'Executando';
UPDATE board_columns SET icon = 'bug', color = '#3fb97a' WHERE name = 'Testes';
UPDATE board_columns SET icon = 'check', color = '#14b8a6' WHERE name = 'Concluída';
`,
  },
  {
    version: 7,
    name: 'task_board_position',
    sql: `
ALTER TABLE tasks ADD COLUMN board_position INTEGER NOT NULL DEFAULT 0;
UPDATE tasks SET board_position = (
  SELECT COUNT(*) FROM tasks AS earlier
  WHERE earlier.column_id IS tasks.column_id
    AND (
      earlier.updated_at > tasks.updated_at
      OR (earlier.updated_at = tasks.updated_at AND earlier.id < tasks.id)
    )
);
`,
  },
  {
    version: 8,
    name: 'drop_skill_versions',
    sql: `DROP TABLE skill_versions;`,
  },
  {
    version: 9,
    name: 'drop_skill_version',
    sql: `ALTER TABLE skill_definitions DROP COLUMN version;`,
  },
  {
    version: 10,
    name: 'drop_skill_tags',
    sql: `ALTER TABLE skill_definitions DROP COLUMN tags_json;`,
  },
  {
    version: 11,
    name: 'hidden_workflows',
    sql: `ALTER TABLE workflow_definitions ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0;`,
  },
  {
    version: 12,
    name: 'mcp_servers',
    sql: `
CREATE TABLE mcp_servers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  transport TEXT NOT NULL CHECK (transport IN ('stdio', 'http')),
  command TEXT NOT NULL DEFAULT '',
  args_json TEXT NOT NULL DEFAULT '[]',
  url TEXT NOT NULL DEFAULT '',
  scope TEXT NOT NULL CHECK (scope IN ('global', 'project')),
  project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
  secret_ref TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK ((scope = 'global' AND project_id IS NULL) OR (scope = 'project' AND project_id IS NOT NULL))
);
CREATE INDEX idx_mcp_servers_scope ON mcp_servers(scope, project_id);
`,
  },
  {
    version: 13,
    name: 'agent_mcps',
    sql: `
CREATE TABLE agent_mcps (
  agent_id TEXT NOT NULL REFERENCES agent_definitions(id) ON DELETE CASCADE,
  mcp_id TEXT NOT NULL REFERENCES mcp_servers(id) ON DELETE CASCADE,
  position INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (agent_id, mcp_id)
);
`,
  },
  {
    version: 14,
    name: 'task_status_reset',
    sql: `ALTER TABLE tasks ADD COLUMN status_reset_at TEXT;`,
  },
  {
    version: 15,
    name: 'column_automations',
    sql: `ALTER TABLE board_columns ADD COLUMN automations_json TEXT NOT NULL DEFAULT '[]';`,
  },
  {
    version: 16,
    name: 'drop_workflow_versions',
    foreignKeys: false,
    sql: `
ALTER TABLE workflow_definitions ADD COLUMN graph_json TEXT NOT NULL DEFAULT '{}';
UPDATE workflow_definitions
SET graph_json = (
  SELECT graph_json FROM workflow_versions
  WHERE workflow_id = workflow_definitions.id AND version = workflow_definitions.current_version
)
WHERE EXISTS (
  SELECT 1 FROM workflow_versions
  WHERE workflow_id = workflow_definitions.id AND version = workflow_definitions.current_version
);

CREATE TABLE workflow_runs_next (
  id TEXT PRIMARY KEY,
  workflow_id TEXT NOT NULL REFERENCES workflow_definitions(id) ON DELETE CASCADE,
  workflow_name TEXT NOT NULL,
  graph_json TEXT NOT NULL,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  task_id TEXT REFERENCES tasks(id) ON DELETE SET NULL,
  status TEXT NOT NULL,
  input_json TEXT NOT NULL DEFAULT '{}',
  error TEXT,
  created_at TEXT NOT NULL,
  started_at TEXT,
  finished_at TEXT
);
INSERT INTO workflow_runs_next (id, workflow_id, workflow_name, graph_json, project_id, task_id, status, input_json, error, created_at, started_at, finished_at)
SELECT id, workflow_id, workflow_name, graph_json, project_id, task_id, status, input_json, error, created_at, started_at, finished_at
FROM workflow_runs;
DROP TABLE workflow_runs;
ALTER TABLE workflow_runs_next RENAME TO workflow_runs;
CREATE INDEX idx_runs_status ON workflow_runs(status);
CREATE INDEX idx_runs_created ON workflow_runs(created_at);

DROP TABLE workflow_versions;
ALTER TABLE workflow_definitions DROP COLUMN current_version;
`,
  },
  {
    version: 17,
    name: 'mcp_transport_sse',
    foreignKeys: false,
    sql: `
CREATE TABLE mcp_servers_next (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  transport TEXT NOT NULL CHECK (transport IN ('stdio', 'http', 'sse')),
  command TEXT NOT NULL DEFAULT '',
  args_json TEXT NOT NULL DEFAULT '[]',
  url TEXT NOT NULL DEFAULT '',
  scope TEXT NOT NULL CHECK (scope IN ('global', 'project')),
  project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
  secret_ref TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK ((scope = 'global' AND project_id IS NULL) OR (scope = 'project' AND project_id IS NOT NULL))
);
INSERT INTO mcp_servers_next (id, name, description, transport, command, args_json, url, scope, project_id, secret_ref, created_at, updated_at)
SELECT id, name, description, transport, command, args_json, url, scope, project_id, secret_ref, created_at, updated_at
FROM mcp_servers;
DROP TABLE mcp_servers;
ALTER TABLE mcp_servers_next RENAME TO mcp_servers;
CREATE INDEX idx_mcp_servers_scope ON mcp_servers(scope, project_id);
`,
  },
  {
    version: 21,
    name: 'board_column_status_key',
    sql: `UPDATE board_columns SET status_key = name WHERE status_key IS NULL AND name IN ('Backlog', 'Planejamento', 'Executando', 'Testes', 'Concluída');`,
    apply(db) {
      const columns = db.prepare('PRAGMA table_info(board_columns)').all() as Array<{ name: string }>;
      if (!columns.some((column) => column.name === 'status_key')) db.exec('ALTER TABLE board_columns ADD COLUMN status_key TEXT');
    },
  },
  {
    version: 25,
    name: 'project_integration_import_column',
    sql: `ALTER TABLE project_integration_bindings ADD COLUMN import_column_id TEXT;`,
  },
  {
    version: 24,
    name: 'project_integration_sprint',
    sql: `
ALTER TABLE project_integration_bindings ADD COLUMN team_id TEXT;
ALTER TABLE project_integration_bindings ADD COLUMN iteration_id TEXT;
`,
  },
  {
    version: 23,
    name: 'project_integration_bindings',
    sql: `
CREATE TABLE project_integration_bindings (
  project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
  connection_id TEXT NOT NULL REFERENCES integration_connections(id) ON DELETE CASCADE,
  external_project_id TEXT,
  column_states_json TEXT NOT NULL DEFAULT '{}',
  push_state INTEGER NOT NULL DEFAULT 0
);
`,
  },
  {
    version: 22,
    name: 'drop_task_priority',
    foreignKeys: false,
    sql: `ALTER TABLE tasks DROP COLUMN priority;`,
  },
  {
    version: 20,
    name: 'column_clear_status',
    sql: `ALTER TABLE board_columns ADD COLUMN clear_status INTEGER NOT NULL DEFAULT 0;`,
  },
  {
    version: 19,
    name: 'task_execution',
    sql: `
ALTER TABLE tasks ADD COLUMN execution_kind TEXT;
ALTER TABLE tasks ADD COLUMN agent_id TEXT REFERENCES agent_definitions(id) ON DELETE SET NULL;
UPDATE tasks SET execution_kind = 'workflow' WHERE workflow_id IS NOT NULL AND execution_kind IS NULL;
`,
  },
  {
    version: 18,
    name: 'mcp_auth',
    sql: `
ALTER TABLE mcp_servers ADD COLUMN auth TEXT NOT NULL DEFAULT 'none';
ALTER TABLE mcp_servers ADD COLUMN oauth_client_id TEXT NOT NULL DEFAULT '';
`,
  },
  {
    version: 28,
    name: 'integration_binding_names',
    sql: `
ALTER TABLE project_integration_bindings ADD COLUMN external_project_name TEXT;
ALTER TABLE project_integration_bindings ADD COLUMN team_name TEXT;
UPDATE project_integration_bindings
SET external_project_name = (
  SELECT name FROM external_projects
  WHERE external_projects.connection_id = project_integration_bindings.connection_id
    AND external_projects.external_id = project_integration_bindings.external_project_id
)
WHERE external_project_name IS NULL;
`,
  },
  {
    version: 27,
    name: 'project_integration_links',
    sql: `
CREATE TABLE project_integration_links (
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  connection_id TEXT NOT NULL REFERENCES integration_connections(id) ON DELETE CASCADE,
  PRIMARY KEY (project_id, connection_id)
);
INSERT INTO project_integration_links (project_id, connection_id)
SELECT projects.id, integration_connections.id FROM projects CROSS JOIN integration_connections;
`,
  },
  {
    version: 26,
    name: 'drop_unused_form_fields',
    foreignKeys: false,
    sql: `
ALTER TABLE agent_definitions DROP COLUMN provider;
DROP TABLE IF EXISTS agent_tools;
DROP TABLE IF EXISTS agent_mcps;

CREATE TABLE board_columns_next (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  icon TEXT NOT NULL DEFAULT 'circle',
  color TEXT NOT NULL DEFAULT '#8b98a8',
  position INTEGER NOT NULL,
  backlog INTEGER NOT NULL DEFAULT 0,
  status_key TEXT,
  handoff_context INTEGER NOT NULL DEFAULT 0,
  clear_status INTEGER NOT NULL DEFAULT 0,
  automations_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL
);
INSERT INTO board_columns_next (id, project_id, name, description, icon, color, position, backlog, status_key, handoff_context, clear_status, automations_json, created_at)
SELECT id, project_id, name, description, icon, color, position, backlog, status_key, handoff_context, clear_status, automations_json, created_at FROM board_columns;
DROP TABLE board_columns;
ALTER TABLE board_columns_next RENAME TO board_columns;
CREATE INDEX idx_board_columns_project ON board_columns(project_id, position);

ALTER TABLE integration_connections DROP COLUMN allow_write;
`,
  },
  {
    version: 29,
    name: 'task_conversations',
    sql: `
CREATE TABLE task_conversations (
  task_id TEXT PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE,
  adapter_id TEXT NOT NULL DEFAULT '',
  cli_session_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE task_messages (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES task_conversations(task_id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
  body TEXT NOT NULL,
  adapter_id TEXT NOT NULL DEFAULT '',
  model TEXT NOT NULL DEFAULT '',
  attachment_name TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX idx_task_messages_task ON task_messages(task_id, created_at);
`,
  },
  {
    version: 30,
    name: 'chat_task_kind',
    sql: `
UPDATE tasks
SET execution_kind = 'chat'
WHERE execution_kind IS NULL
  AND id IN (SELECT task_id FROM task_conversations);
`,
  },
  {
    version: 31,
    name: 'task_chat_model',
    sql: `
ALTER TABLE tasks ADD COLUMN adapter_id TEXT NOT NULL DEFAULT '';
ALTER TABLE tasks ADD COLUMN model TEXT NOT NULL DEFAULT '';

UPDATE tasks
SET adapter_id = (
      SELECT adapter_id FROM task_messages
      WHERE task_id = tasks.id AND adapter_id <> ''
      ORDER BY created_at DESC, rowid DESC
      LIMIT 1
    ),
    model = (
      SELECT model FROM task_messages
      WHERE task_id = tasks.id AND model <> ''
      ORDER BY created_at DESC, rowid DESC
      LIMIT 1
    )
WHERE execution_kind = 'chat'
  AND EXISTS (
    SELECT 1 FROM task_messages
    WHERE task_id = tasks.id AND adapter_id <> '' AND model <> ''
  );
`,
  },
  {
    version: 32,
    name: 'archived_board_column',
    sql: `ALTER TABLE board_columns ADD COLUMN archived INTEGER NOT NULL DEFAULT 0;`,
  },
  {
    version: 33,
    name: 'chat_message_status',
    sql: `ALTER TABLE task_messages ADD COLUMN status TEXT NOT NULL DEFAULT 'done';`,
  },
  {
    version: 34,
    name: 'usage_events',
    sql: `
CREATE TABLE usage_events (
  id TEXT PRIMARY KEY,
  occurred_at TEXT NOT NULL,
  adapter_id TEXT NOT NULL,
  model TEXT NOT NULL DEFAULT '',
  project_id TEXT,
  project_name TEXT NOT NULL DEFAULT '',
  project_path TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL CHECK (source IN ('chat', 'workflow', 'agent')),
  session_id TEXT,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  cache_tokens INTEGER NOT NULL DEFAULT 0,
  cost_usd REAL,
  cost_source TEXT CHECK (cost_source IS NULL OR cost_source IN ('reported', 'estimated'))
);

CREATE INDEX idx_usage_events_adapter_time ON usage_events(adapter_id, occurred_at);
`,
  },
  {
    version: 35,
    name: 'project_integration_name',
    sql: `
ALTER TABLE project_integration_links ADD COLUMN name TEXT;
UPDATE project_integration_links
SET name = (SELECT name FROM integration_connections WHERE integration_connections.id = project_integration_links.connection_id)
WHERE name IS NULL;
`,
  },
  {
    version: 36,
    name: 'integration_connection_project',
    sql: `ALTER TABLE integration_connections ADD COLUMN project_id TEXT REFERENCES projects(id) ON DELETE CASCADE;`,
  },
  {
    version: 37,
    name: 'fork_project_integrations',
    sql: '',
    apply: (db) => {
      forkExistingProjectLinks(db);
    },
  },
  {
    version: 38,
    name: 'integration_binding_per_connection',
    foreignKeys: false,
    sql: `
CREATE TABLE project_integration_bindings_next (
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  connection_id TEXT NOT NULL REFERENCES integration_connections(id) ON DELETE CASCADE,
  external_project_id TEXT,
  external_project_name TEXT,
  team_id TEXT,
  team_name TEXT,
  iteration_id TEXT,
  column_states_json TEXT NOT NULL DEFAULT '{}',
  import_column_id TEXT,
  push_state INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (project_id, connection_id)
);
INSERT INTO project_integration_bindings_next (project_id, connection_id, external_project_id, external_project_name, team_id, team_name, iteration_id, column_states_json, import_column_id, push_state)
SELECT project_id, connection_id, external_project_id, external_project_name, team_id, team_name, iteration_id, column_states_json, import_column_id, push_state
FROM project_integration_bindings;
DROP TABLE project_integration_bindings;
ALTER TABLE project_integration_bindings_next RENAME TO project_integration_bindings;
`,
  },
  {
    version: 39,
    name: 'chat_attachment_names',
    sql: `ALTER TABLE task_messages ADD COLUMN attachment_names TEXT;`,
  },
  {
    version: 40,
    name: 'assistant_accounts',
    sql: `
CREATE TABLE assistant_accounts (
  id TEXT PRIMARY KEY,
  adapter_id TEXT NOT NULL,
  name TEXT NOT NULL,
  home_path TEXT NOT NULL,
  auth TEXT NOT NULL DEFAULT 'unknown' CHECK (auth IN ('authenticated', 'unauthenticated', 'unknown')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE UNIQUE INDEX idx_assistant_accounts_name ON assistant_accounts(adapter_id, name COLLATE NOCASE);

ALTER TABLE agent_definitions ADD COLUMN account_id TEXT REFERENCES assistant_accounts(id) ON DELETE SET NULL;
ALTER TABLE tasks ADD COLUMN account_id TEXT REFERENCES assistant_accounts(id) ON DELETE SET NULL;
ALTER TABLE usage_events ADD COLUMN account_id TEXT REFERENCES assistant_accounts(id) ON DELETE SET NULL;
`,
  },
  {
    version: 41,
    name: 'chat_threads',
    sql: `
CREATE TABLE chat_threads (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  adapter_id TEXT NOT NULL DEFAULT '',
  model TEXT NOT NULL DEFAULT '',
  account_id TEXT REFERENCES assistant_accounts(id) ON DELETE SET NULL,
  cli_session_id TEXT,
  session_adapter_id TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX idx_chat_threads_project ON chat_threads(project_id, created_at);

CREATE TABLE chat_thread_messages (
  id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL REFERENCES chat_threads(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
  body TEXT NOT NULL,
  adapter_id TEXT NOT NULL DEFAULT '',
  model TEXT NOT NULL DEFAULT '',
  attachment_names TEXT,
  created_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'done'
);

CREATE INDEX idx_chat_thread_messages_thread ON chat_thread_messages(thread_id, created_at);
`,
  },
  {
    version: 42,
    name: 'chat_threads_open',
    sql: `
ALTER TABLE chat_threads ADD COLUMN is_open INTEGER NOT NULL DEFAULT 1;
`,
  },
];

export function runMigrations(db: DatabaseSync, migrations: readonly Migration[] = MIGRATIONS): number[] {
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    applied_at TEXT NOT NULL
  )`);
  const applied = new Set(
    (db.prepare('SELECT version FROM schema_migrations').all() as Array<{ version: number }>).map((r) => Number(r.version)),
  );
  const ran: number[] = [];
  for (const m of [...migrations].sort((a, b) => a.version - b.version)) {
    if (applied.has(m.version)) continue;
    if (m.foreignKeys === false) db.exec('PRAGMA foreign_keys = OFF');
    db.exec('BEGIN');
    try {
      if (m.apply) m.apply(db);
      if (m.sql.trim()) db.exec(m.sql);
      db.prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)').run(m.version, m.name, new Date().toISOString());
      db.exec('COMMIT');
      ran.push(m.version);
    } catch (err) {
      db.exec('ROLLBACK');
      throw new Error(`Falha na migration ${m.version} (${m.name}): ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      if (m.foreignKeys === false) db.exec('PRAGMA foreign_keys = ON');
    }
  }
  return ran;
}
