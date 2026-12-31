import { statSync } from 'node:fs';
import path from 'node:path';
import type { AppInfo, IpcChannel, IpcOutputs, IpcParsedInput, UpdateStatus } from '@bonsai-agent-studio/contracts';
import { TASK_PROVIDERS } from '@bonsai-agent-studio/integrations';
import {
  RuntimeError,
  acceptFile,
  changedFiles,
  commitStaged,
  discardFile,
  fileDiff,
  findRepositories,
  installTemplate,
  listBranches,
  listTemplates,
  pushCurrent,
  switchBranch,
  rejectFile,
  sideDiff,
  stageFile,
  unstageFile,
  workingChanges,
  type ChatService,
  type RuntimeService,
  type TaskSyncService,
} from '@bonsai-agent-studio/orchestrator';
import type { BonsaiAgentStudioDatabase } from '@bonsai-agent-studio/persistence';
import { authorizeMcp, oauthAccessExpired, probeMcp, refreshMcpGrant, McpOAuthGrants, type McpOAuthGrant } from '@bonsai-agent-studio/agent-runtime';
import { validateWorkflow } from '@bonsai-agent-studio/workflow-engine';

export interface FileDialogFilter {
  name: string;
  extensions: string[];
}

export interface SaveFileRequest {
  title: string;
  defaultPath: string;
  filters: FileDialogFilter[];
}

export interface OpenFileRequest {
  title: string;
  filters: FileDialogFilter[];
}

/** Recursos dependentes do Electron, injetados para manter os handlers testáveis sem Electron. */
export interface HostPlatform {
  appInfo(): Omit<AppInfo, 'sqliteVersion' | 'secureStorageAvailable'>;
  pickFolder(): Promise<string | null>;
  pickSaveFile(request: SaveFileRequest): Promise<string | null>;
  pickOpenFile(request: OpenFileRequest): Promise<string | null>;
  /** Abre uma pasta no gerenciador de arquivos do sistema. */
  openPath(path: string): Promise<void>;
  /** Abre o navegador na página de autorização OAuth do MCP. */
  openExternal(url: string): Promise<void>;
  /** Fecha e abre o aplicativo de novo. */
  relaunch(): void;
  /** Estado atual da verificação de release, sem consultar o GitHub. */
  updateStatus(): UpdateStatus;
  /** Consulta as releases do GitHub e devolve a versão mais nova, se houver. */
  checkForUpdate(): Promise<UpdateStatus>;
  /** Baixa a release encontrada e instala ao terminar. */
  downloadUpdate(): Promise<UpdateStatus>;
}

export interface HandlerDeps {
  db: BonsaiAgentStudioDatabase;
  runtime: RuntimeService;
  sync: TaskSyncService;
  chat: ChatService;
  platform: HostPlatform;
}

export type Handlers = {
  [C in IpcChannel]: (input: IpcParsedInput<C>) => Promise<IpcOutputs[C]> | IpcOutputs[C];
};

export function createHandlers({ db, runtime, sync, chat, platform }: HandlerDeps): Handlers {
  const oauthGrants = new McpOAuthGrants();
  const rememberGrant = (grant: McpOAuthGrant) => {
    runtime.redactor.addSecret(grant.accessToken);
    runtime.redactor.addSecret(grant.refreshToken);
    runtime.redactor.addSecret(grant.clientSecret);
  };
  const oauthAccessToken = async (oauthGrantId?: string, serverId?: string): Promise<string> => {
    if (oauthGrantId) {
      const grant = oauthGrants.peek(oauthGrantId);
      if (!grant) throw new Error('A autenticação expirou. Autentique de novo no navegador.');
      if (!oauthAccessExpired(grant.expiresAt)) return grant.accessToken;
      const next = await refreshMcpGrant(grant);
      rememberGrant(next);
      oauthGrants.replace(oauthGrantId, next);
      return next.accessToken;
    }
    if (!serverId) throw new Error('Autentique no navegador antes de testar.');
    const stored = await db.mcps.oauthCredential(serverId);
    if (!stored) throw new Error('Autentique no navegador antes de testar.');
    if (!oauthAccessExpired(stored.expiresAt)) return stored.accessToken;
    const next = await refreshMcpGrant(stored);
    rememberGrant(next);
    await db.mcps.saveOauthCredential(serverId, next);
    return next.accessToken;
  };
  const assertDirectory = (p: string): void => {
    let isDir = false;
    try {
      isDir = statSync(p).isDirectory();
    } catch {
      isDir = false;
    }
    if (!isDir) throw new RuntimeError(`A pasta não existe ou não é um diretório: ${p}`, 'PROJECT_PATH_MISSING');
  };
  const hasActiveRuns = (projectId: string): boolean =>
    db.runs.listActive().some((r) => r.projectId === projectId && runtime.isActive(r.id));

  const reviewAction = async (action: 'review.accept' | 'review.reject', projectId: string, file: string): Promise<{ path: string }> => {
    const project = db.projects.get(projectId);
    if (hasActiveRuns(projectId)) {
      throw new RuntimeError('Há execuções ativas neste projeto. Aguarde ou cancele antes de revisar alterações.', 'PROJECT_BUSY');
    }
    const apply = action === 'review.accept' ? acceptFile : rejectFile;
    try {
      const entry = await apply(runtime.supervisor, project.path, file);
      db.audit.record({ action, projectId, target: file, outcome: 'ok', details: { status: entry.status, fromPath: entry.fromPath } });
      return { path: entry.path };
    } catch (err) {
      db.audit.record({ action, projectId, target: file, outcome: 'error', details: { message: err instanceof Error ? err.message : String(err) } });
      throw err;
    }
  };

  const gitAction = async (action: 'git.stage' | 'git.unstage' | 'git.discard', projectId: string, file: string): Promise<{ path: string }> => {
    const project = db.projects.get(projectId);
    if (action === 'git.discard' && hasActiveRuns(projectId)) {
      throw new RuntimeError('Há execuções ativas neste projeto. Aguarde ou cancele antes de desfazer alterações.', 'PROJECT_BUSY');
    }
    const apply = action === 'git.stage' ? stageFile : action === 'git.unstage' ? unstageFile : discardFile;
    try {
      const entry = await apply(runtime.supervisor, project.path, file);
      db.audit.record({ action, projectId, target: file, outcome: 'ok', details: { status: entry.status } });
      return { path: entry.path };
    } catch (err) {
      db.audit.record({ action, projectId, target: file, outcome: 'error', details: { message: err instanceof Error ? err.message : String(err) } });
      throw err;
    }
  };

  return {
    'app.info': async () => ({
      ...platform.appInfo(),
      sqliteVersion: db.sqliteVersion(),
      secureStorageAvailable: await db.secrets.isAvailable(),
    }),
    'app.openDataFolder': async () => {
      const databasePath = platform.appInfo().databasePath;
      if (!path.isAbsolute(databasePath)) throw new Error('A pasta do banco de dados não está disponível.');
      await platform.openPath(path.dirname(databasePath));
      return { opened: true };
    },
    'app.relaunch': () => {
      platform.relaunch();
      return { restarted: true };
    },
    'update.status': () => platform.updateStatus(),
    'update.check': () => platform.checkForUpdate(),
    'update.download': () => platform.downloadUpdate(),
    'dialog.pickFolder': () => platform.pickFolder(),
    'dashboard.summary': () => {
      const projects = db.projects.list();
      const recentProjects = [...projects]
        .sort((a, b) => (b.lastOpenedAt ?? b.updatedAt).localeCompare(a.lastOpenedAt ?? a.updatedAt))
        .slice(0, 5);
      return {
        recentProjects,
        agentCount: db.agents.list().length,
        pendingTasks: db.tasks.list().filter((t) => t.status === 'todo' || t.status === 'in_progress').slice(0, 10),
        activeRuns: db.runs.listActive(),
        recentFailures: db.runs.listByStatus(['FAILED', 'TIMED_OUT'], 5),
        pendingApprovals: db.runs.pendingApprovals(),
      };
    },

    'database.clear': () => {
      const busy = db.runs.listActive().find((run) => runtime.isActive(run.id));
      if (busy) {
        throw new RuntimeError('Há execuções ativas. Cancele-as antes de limpar o banco.', 'PROJECT_BUSY');
      }
      db.clearProjectData();
      return { cleared: true };
    },
    'database.export': async () => {
      const stamp = new Date();
      const day = `${stamp.getFullYear()}-${String(stamp.getMonth() + 1).padStart(2, '0')}-${String(stamp.getDate()).padStart(2, '0')}`;
      const picked = await platform.pickSaveFile({
        title: 'Exportar banco de dados',
        defaultPath: `bonsai-agent-studio-${day}.db`,
        filters: [{ name: 'Banco SQLite', extensions: ['db'] }],
      });
      if (!picked) return { path: null };
      await db.exportTo(picked);
      return { path: picked };
    },
    'database.import': async () => {
      const busy = db.runs.listActive().find((run) => runtime.isActive(run.id));
      if (busy) {
        throw new RuntimeError('Há execuções ativas. Cancele-as antes de importar o banco.', 'PROJECT_BUSY');
      }
      const picked = await platform.pickOpenFile({
        title: 'Importar banco de dados',
        filters: [{ name: 'Banco SQLite', extensions: ['db'] }],
      });
      if (!picked) return { imported: false };
      await db.replaceWith(picked);
      runtime.applySettings();
      return { imported: true };
    },
    'settings.get': () => db.settings.getGlobal(),
    'settings.save': (input) => {
      const saved = db.settings.saveGlobal(input);
      runtime.applySettings();
      return saved;
    },

    'projects.list': () => db.projects.list(),
    'projects.create': (input) => {
      assertDirectory(input.path);
      return db.projects.create(input);
    },
    'projects.update': (input) => db.projects.update(input),
    'projects.delete': ({ id }) => {
      if (hasActiveRuns(id)) {
        throw new RuntimeError('Há execuções ativas neste projeto. Cancele-as antes de remover.', 'PROJECT_BUSY');
      }
      db.mcps.forgetForProjects([id]);
      return { deleted: db.projects.delete(id) };
    },
    'projects.open': ({ id }) => db.projects.touchOpened(id),
    'projects.openFolder': async ({ id }) => {
      await platform.openPath(db.projects.get(id).path);
      return { opened: true };
    },
    'projects.repositories': async ({ id }) => {
      const project = db.projects.get(id);
      assertDirectory(project.path);
      return findRepositories(runtime.supervisor, project.path);
    },
    'projects.getSettings': ({ id }) => db.projects.getSettings(id),
    'projects.saveSettings': ({ id, settings }) => db.projects.saveSettings(id, settings),
    'projects.changedFiles': ({ id }) => changedFiles(runtime.supervisor, db.projects.get(id).path),
    'projects.fileDiff': ({ id, path }) => fileDiff(runtime.supervisor, db.projects.get(id).path, path),
    'projects.acceptFile': ({ id, path }) => reviewAction('review.accept', id, path),
    'projects.rejectFile': ({ id, path }) => reviewAction('review.reject', id, path),
    'git.changes': ({ id }) => workingChanges(runtime.supervisor, db.projects.get(id).path),
    'git.diff': ({ id, path, side }) => sideDiff(runtime.supervisor, db.projects.get(id).path, path, side),
    'git.stage': ({ id, path }) => gitAction('git.stage', id, path),
    'git.unstage': ({ id, path }) => gitAction('git.unstage', id, path),
    'git.discard': ({ id, path }) => gitAction('git.discard', id, path),
    'git.branches': ({ id }) => listBranches(runtime.supervisor, db.projects.get(id).path),
    'git.checkout': async ({ id, branch, create }) => {
      const project = db.projects.get(id);
      if (hasActiveRuns(id)) {
        throw new RuntimeError('Há execuções ativas neste projeto. Aguarde ou cancele antes de trocar de branch.', 'PROJECT_BUSY');
      }
      try {
        const result = await switchBranch(runtime.supervisor, project.path, branch, create);
        db.audit.record({ action: create ? 'git.branch.create' : 'git.checkout', projectId: id, target: result.branch, outcome: 'ok', details: {} });
        return result;
      } catch (err) {
        db.audit.record({ action: create ? 'git.branch.create' : 'git.checkout', projectId: id, target: branch, outcome: 'error', details: { message: err instanceof Error ? err.message : String(err) } });
        throw err;
      }
    },
    'git.commit': async ({ id, subject, description, push }) => {
      const project = db.projects.get(id);
      let committed: { hash: string | null };
      try {
        committed = await commitStaged(runtime.supervisor, project.path, subject, description);
        db.audit.record({ action: 'git.commit', projectId: id, target: subject, outcome: 'ok', details: { hash: committed.hash } });
      } catch (err) {
        db.audit.record({ action: 'git.commit', projectId: id, target: subject, outcome: 'error', details: { message: err instanceof Error ? err.message : String(err) } });
        throw err;
      }
      if (!push) return { hash: committed.hash, pushError: null };
      try {
        await pushCurrent(runtime.supervisor, project.path);
        db.audit.record({ action: 'git.push', projectId: id, target: subject, outcome: 'ok', details: { hash: committed.hash } });
        return { hash: committed.hash, pushError: null };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        db.audit.record({ action: 'git.push', projectId: id, target: subject, outcome: 'error', details: { message } });
        return { hash: committed.hash, pushError: message };
      }
    },
    'projects.audit': ({ id, limit }) => db.audit.list(id, limit),
    'groups.list': () => db.groups.list(),
    'groups.save': (input) => db.groups.save(input),
    'groups.delete': ({ id }) => {
      const busy = db.projects.list().find((p) => p.groupId === id && hasActiveRuns(p.id));
      if (busy) {
        throw new RuntimeError(`Há execuções ativas em “${busy.name}”. Cancele-as antes de remover o grupo.`, 'PROJECT_BUSY');
      }
      db.mcps.forgetForProjects(db.projects.list().filter((project) => project.groupId === id).map((project) => project.id));
      return { deleted: db.groups.delete(id) };
    },

    'agents.list': ({ projectId }) => db.agents.list(projectId),
    'agents.save': (input) => db.agents.save(input),
    'agents.duplicate': ({ id }) => db.agents.duplicate(id),
    'agents.delete': ({ id }) => ({ deleted: db.agents.delete(id) }),

    'skills.list': ({ projectId }) => db.skills.list(projectId),
    'skills.save': (input) => db.skills.save(input),
    'skills.delete': ({ id }) => ({ deleted: db.skills.delete(id) }),

    'mcps.list': ({ projectId }) => db.mcps.list(projectId),
    'mcps.save': async (input) => {
      if (input.bearerToken) runtime.redactor.addSecret(input.bearerToken);
      const grant = input.auth === 'oauth' && input.oauthGrantId ? oauthGrants.peek(input.oauthGrantId) : undefined;
      if (input.auth === 'oauth' && input.oauthGrantId && !grant) throw new Error('A autenticação expirou. Autentique de novo no navegador.');
      if (grant) rememberGrant(grant);
      const saved = await db.mcps.save(input, grant ?? undefined);
      if (input.oauthGrantId) oauthGrants.consume(input.oauthGrantId);
      return saved;
    },
    'mcps.delete': async ({ id }) => ({ deleted: await db.mcps.delete(id) }),
    'mcps.test': async (input) => {
      if (input.bearerToken) runtime.redactor.addSecret(input.bearerToken);
      const headers = { ...input.headers };
      if (input.transport !== 'stdio' && input.auth === 'bearer') headers.Authorization = `Bearer ${input.bearerToken.trim()}`;
      if (input.transport !== 'stdio' && input.auth === 'oauth') {
        const token = await oauthAccessToken(input.oauthGrantId, input.serverId);
        runtime.redactor.addSecret(token);
        headers.Authorization = `Bearer ${token}`;
      }
      return probeMcp({ ...input, headers });
    },
    'mcps.authorize': async ({ url, clientId }) => {
      const grant = await authorizeMcp({ url, clientId }, (target) => platform.openExternal(target));
      rememberGrant(grant);
      return { grantId: oauthGrants.put(grant), clientId: grant.clientId };
    },

    'workflows.list': () => db.workflows.list(),
    'workflows.get': ({ id }) => db.workflows.get(id),
    'workflows.save': (input) => db.workflows.save(input),
    'workflows.delete': ({ id }) => ({ deleted: db.workflows.delete(id) }),
    'workflows.validate': ({ graph }) => {
      const security = db.settings.getGlobal().security;
      return validateWorkflow(graph, {
        agentIds: new Set(db.agents.list().map((a) => a.id)),
        allowedExecutables: security.allowedExecutables,
        allowCommandNodes: security.allowCommandNodes,
      });
    },
    'workflows.export': ({ id }) => {
      const wf = db.workflows.get(id);
      return { kind: 'bonsai-agent-studio/workflow', schemaVersion: 1, name: wf.name, description: wf.description, graph: wf.graph };
    },
    'workflows.import': ({ data, projectId }) =>
      db.workflows.save({ name: data.name, description: data.description, projectId, graph: data.graph }),

    'tasks.list': (filter) => db.tasks.list(filter),
    'tasks.save': (input) => {
      const previousColumnId = input.id ? (db.tasks.find(input.id)?.columnId ?? null) : null;
      const activeBefore = input.id ? new Set(runtime.activeTaskRunIds(input.id)) : null;
      const saved = db.tasks.save(input);
      if (input.id && saved.columnId !== previousColumnId) {
        if (activeBefore) runtime.cancelTaskRuns(saved.id, activeBefore);
        return db.tasks.get(saved.id);
      }
      return saved;
    },
    'tasks.setChatModel': ({ id, adapterId, model, accountId }) => db.tasks.setChatModel(id, adapterId, model, accountId),
    'tasks.delete': ({ id }) => ({ deleted: db.tasks.delete(id) }),
    'tasks.link': ({ id, projectId, workflowId }) => db.tasks.link(id, projectId, workflowId),
    'columns.list': ({ projectId }) => db.columns.list(projectId),
    'columns.create': ({ projectId, name }) => db.columns.create(projectId, name),
    'columns.update': (input) => db.columns.update(input),
    'columns.delete': ({ id }) => ({ deleted: db.columns.delete(id) }),
    'columns.reorder': ({ projectId, ids }) => db.columns.reorder(projectId, ids),

    'runs.list': ({ limit }) => db.runs.list(limit),
    'runs.get': ({ id }) => ({ run: db.runs.get(id), nodes: db.runs.nodeRuns(id), approvals: db.runs.approvals(id), active: runtime.isActive(id) }),
    'runs.events': ({ id, afterSeq, limit }) => db.runs.events(id, afterSeq, limit),
    'runs.start': (input) => runtime.startRun(input),
    'runs.cancel': ({ id }) => ({ cancelled: runtime.cancelRun(id) }),
    'runs.resume': ({ id }) => runtime.resumeRun(id),
    'runs.clear': ({ projectId }) => runtime.clearProjectRuns(projectId),
    'approvals.pending': () => db.runs.pendingApprovals(),
    'approvals.resolve': ({ approvalId, decision, comment }) => runtime.resolveApproval(approvalId, decision, comment ?? null),

    'adapters.status': ({ refresh }) => runtime.adapterStatuses(refresh),
    'adapters.install': ({ adapterId }) => runtime.manageAdapter(adapterId, 'install'),
    'adapters.remove': ({ adapterId }) => runtime.manageAdapter(adapterId, 'remove'),
    'adapters.login': ({ adapterId }) => runtime.loginAdapter(adapterId),
    'adapters.latestVersions': ({ refresh }) => runtime.latestAdapterVersions(refresh),
    'adapters.setEnabled': ({ adapterId, enabled }) => runtime.setAdapterEnabled(adapterId, enabled),
    'adapters.setModels': ({ adapterId, enabledModels }) => runtime.setAdapterModels(adapterId, enabledModels),
    'apps.status': ({ refresh }) => runtime.appToolStatuses(refresh),
    'apps.install': ({ appId }) => runtime.installAppTool(appId),
    'accounts.list': ({ adapterId }) => runtime.listAccounts(adapterId),
    'accounts.save': (input) => runtime.saveAccount(input),
    'accounts.login': ({ id }) => runtime.loginAccount(id),
    'accounts.verify': ({ id }) => runtime.verifyAccount(id),
    'accounts.delete': ({ id }) => runtime.deleteAccount(id),
    'accounts.cancel': () => runtime.cancelAccountLogin(),

    'chat.send': (input) => chat.send(input),
    'chat.cancel': ({ turnId }) => ({ cancelled: chat.cancel(turnId) }),
    'chat.get': (input) => chat.get(input),
    'chat.list': ({ projectId }) => chat.list(projectId),
    'chat.delete': async ({ chatId }) => ({ deleted: await chat.deleteThread(chatId) }),
    'chat.createTask': ({ chatId }) => chat.createTaskFromThread(chatId),
    'chat.setOpen': ({ chatId, open }) => ({ updated: chat.setOpen(chatId, open) }),
    'chat.rename': ({ chatId, title }) => chat.rename(chatId, title),
    'usage.summary': ({ adapterId, period }) => db.usage.summary(adapterId, period),

    'integrations.providers': () =>
      Object.values(TASK_PROVIDERS).map((p) => ({
        id: p.id,
        displayName: p.displayName,
        docsUrl: p.docsUrl,
        configFields: p.configFields,
        secretLabel: p.secretLabel,
        verifiedAgainstRealApi: p.verifiedAgainstRealApi,
      })),
    'integrations.list': () => db.integrations.list(),
    'integrations.save': (input) => sync.save(input),
    'integrations.delete': ({ id }) => ({ deleted: sync.delete(id) }),
    'integrations.link': ({ projectId, connectionId }) => ({ connection: db.integrations.link(projectId, connectionId) }),
    'integrations.renameProject': ({ projectId, connectionId, name }) => db.integrations.renameForProject(projectId, connectionId, name),
    'integrations.unlink': ({ projectId, connectionId }) => {
      const result = db.integrations.unlink(projectId, connectionId);
      if (result.secretRef) db.secrets.delete(result.secretRef);
      return { removed: result.removed };
    },
    'integrations.projectList': ({ projectId }) => db.integrations.listForProject(projectId),
    'integrations.test': ({ id, token }) => sync.test(id, token),
    'integrations.testCancel': ({ id, token }) => ({ cancelled: sync.cancelTest(id, token) }),
    'integrations.projects': ({ id }) => sync.projects(id),
    'integrations.import': (input) => sync.importTasks(input),
    'integrations.binding': ({ projectId }) => sync.bindings(projectId),
    'integrations.bindingSave': (input) => sync.saveBinding(input),
    'integrations.workItems': (input) => sync.workItems(input),
    'integrations.states': ({ connectionId, externalProjectId }) => sync.states(connectionId, externalProjectId),
    'integrations.teams': ({ connectionId, externalProjectId }) => sync.teams(connectionId, externalProjectId),
    'integrations.sprints': ({ connectionId, externalProjectId, teamId }) => sync.sprints(connectionId, externalProjectId, teamId),
    'integrations.views': ({ connectionId, externalProjectId }) => sync.views(connectionId, externalProjectId),
    'integrations.importSelected': (input) => sync.importSelected(input),

    'templates.list': () => listTemplates(),
    'templates.install': ({ kind, id, projectId }) => installTemplate(db, kind, id, projectId),
  };
}
