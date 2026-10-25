import { statSync } from 'node:fs';
import type { AppInfo, IpcChannel, IpcOutputs, IpcParsedInput } from '@agent-studio/contracts';
import { TASK_PROVIDERS } from '@agent-studio/integrations';
import {
  RuntimeError,
  acceptFile,
  changedFiles,
  fileDiff,
  findRepositories,
  installTemplate,
  listTemplates,
  rejectFile,
  type RuntimeService,
  type TaskSyncService,
} from '@agent-studio/orchestrator';
import type { AgentStudioDatabase } from '@agent-studio/persistence';
import { validateWorkflow } from '@agent-studio/workflow-engine';

/** Recursos dependentes do Electron, injetados para manter os handlers testáveis sem Electron. */
export interface HostPlatform {
  appInfo(): Omit<AppInfo, 'sqliteVersion' | 'secureStorageAvailable'>;
  pickFolder(): Promise<string | null>;
}

export interface HandlerDeps {
  db: AgentStudioDatabase;
  runtime: RuntimeService;
  sync: TaskSyncService;
  platform: HostPlatform;
}

export type Handlers = {
  [C in IpcChannel]: (input: IpcParsedInput<C>) => Promise<IpcOutputs[C]> | IpcOutputs[C];
};

export function createHandlers({ db, runtime, sync, platform }: HandlerDeps): Handlers {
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

  return {
    'app.info': async () => ({
      ...platform.appInfo(),
      sqliteVersion: db.sqliteVersion(),
      secureStorageAvailable: await db.secrets.isAvailable(),
    }),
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
      return { deleted: db.projects.delete(id) };
    },
    'projects.open': ({ id }) => db.projects.touchOpened(id),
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
    'projects.audit': ({ id, limit }) => db.audit.list(id, limit),

    'agents.list': ({ projectId }) => db.agents.list(projectId),
    'agents.save': (input) => db.agents.save(input),
    'agents.duplicate': ({ id }) => db.agents.duplicate(id),
    'agents.delete': ({ id }) => ({ deleted: db.agents.delete(id) }),

    'skills.list': ({ projectId }) => db.skills.list(projectId),
    'skills.save': (input) => db.skills.save(input),
    'skills.delete': ({ id }) => ({ deleted: db.skills.delete(id) }),
    'skills.versions': ({ id }) => db.skills.versions(id),

    'workflows.list': () => db.workflows.list(),
    'workflows.get': ({ id, version }) => db.workflows.get(id, version),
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
    'workflows.versions': ({ id }) => db.workflows.versions(id),
    'workflows.export': ({ id }) => {
      const wf = db.workflows.get(id);
      return { kind: 'agent-studio/workflow', schemaVersion: 1, name: wf.name, description: wf.description, graph: wf.graph };
    },
    'workflows.import': ({ data, projectId }) =>
      db.workflows.save({ name: data.name, description: data.description, projectId, graph: data.graph }),

    'tasks.list': (filter) => db.tasks.list(filter),
    'tasks.save': (input) => db.tasks.save(input),
    'tasks.delete': ({ id }) => ({ deleted: db.tasks.delete(id) }),
    'tasks.link': ({ id, projectId, workflowId }) => db.tasks.link(id, projectId, workflowId),

    'runs.list': ({ limit }) => db.runs.list(limit),
    'runs.get': ({ id }) => ({ run: db.runs.get(id), nodes: db.runs.nodeRuns(id), approvals: db.runs.approvals(id), active: runtime.isActive(id) }),
    'runs.events': ({ id, afterSeq, limit }) => db.runs.events(id, afterSeq, limit),
    'runs.start': (input) => runtime.startRun(input),
    'runs.cancel': ({ id }) => ({ cancelled: runtime.cancelRun(id) }),
    'runs.resume': ({ id }) => runtime.resumeRun(id),
    'approvals.pending': () => db.runs.pendingApprovals(),
    'approvals.resolve': ({ approvalId, decision, comment }) => runtime.resolveApproval(approvalId, decision, comment ?? null),

    'adapters.status': ({ refresh }) => runtime.adapterStatuses(refresh),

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
    'integrations.test': ({ id }) => sync.test(id),
    'integrations.projects': ({ id }) => sync.projects(id),
    'integrations.import': (input) => sync.importTasks(input),

    'templates.list': () => listTemplates(),
    'templates.install': ({ kind, id, projectId }) => installTemplate(db, kind, id, projectId),
  };
}
