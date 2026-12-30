import { existsSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { TERMINAL_RUN_STATUSES, WorkflowExportSchema, type RunEvent, type RunStatus } from '@bonsai-agent-studio/contracts';
import { RuntimeService, ensureDefaultAgents, ensureDefaultSkills } from '@bonsai-agent-studio/orchestrator';
import { BonsaiAgentStudioDatabase } from '@bonsai-agent-studio/persistence';
import { validateWorkflow } from '@bonsai-agent-studio/workflow-engine';

export interface CliIo {
  out(line: string): void;
  err(line: string): void;
  /** Pergunta sim/não ao usuário; `null` quando não há terminal interativo. */
  ask: ((question: string) => Promise<boolean>) | null;
  env: NodeJS.ProcessEnv;
}

export const USAGE = `Bonsai Agent Studio — runtime headless

Uso: bonsai-agent-studio-runtime <comando> [opções]

Comandos:
  status                         Detecta as CLIs de agentes instaladas
  projects                       Lista os projetos cadastrados
  workflows                      Lista os workflows
  runs [--limit N]               Lista as execuções mais recentes
  validate <arquivo.json>        Valida um workflow exportado (sem banco)
  run --workflow <id> --project <id> [--task <id>] [--reject-approvals]
                                 Executa um workflow e mostra os eventos

Opções:
  --db <arquivo>                 Banco SQLite (padrão: o banco do aplicativo desktop)
  --json                         Saída em JSON
  -h, --help                     Ajuda

Aprovações: em terminal interativo o CLI pergunta; sem terminal (ou com
--reject-approvals) as aprovações são rejeitadas. Credenciais de integrações não ficam
disponíveis no modo headless (o armazenamento seguro do SO é acessado pelo app desktop).`;

/** Caminho padrão do banco usado pelo aplicativo desktop (diretório userData do Electron). */
export function defaultDbPath(env: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform): string {
  const home = os.homedir();
  const base =
    platform === 'win32'
      ? (env.APPDATA ?? path.join(home, 'AppData', 'Roaming'))
      : platform === 'darwin'
        ? path.join(home, 'Library', 'Application Support')
        : (env.XDG_CONFIG_HOME ?? path.join(home, '.config'));
  return path.join(base, 'Bonsai Agent Studio', 'bonsai-agent-studio.db');
}

function formatEvent(e: RunEvent): string {
  const p = e.payload;
  const text = (k: string) => (typeof p[k] === 'string' || typeof p[k] === 'number' ? String(p[k]) : '');
  const node = e.nodeId ? `[${e.nodeId}] ` : '';
  switch (e.type) {
    case 'process.output':
      return `${node}${p.stream === 'stderr' ? '! ' : ''}${text('text')}`;
    case 'node.status_changed':
    case 'run.status_changed':
      return `${node}${e.type}: ${text('from')} -> ${text('to')}`;
    case 'agent.message':
    case 'log':
      return `${node}${e.type}: ${text('text') || text('message')}`;
    default:
      return `${node}${e.type} ${JSON.stringify(p)}`;
  }
}

export async function runCli(argv: string[], io: CliIo): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        db: { type: 'string' },
        json: { type: 'boolean', default: false },
        help: { type: 'boolean', short: 'h', default: false },
        limit: { type: 'string' },
        workflow: { type: 'string' },
        project: { type: 'string' },
        task: { type: 'string' },
        'reject-approvals': { type: 'boolean', default: false },
      },
    });
  } catch (err) {
    io.err(err instanceof Error ? err.message : String(err));
    io.err(USAGE);
    return 2;
  }
  const { values, positionals } = parsed;
  const [command, ...rest] = positionals;
  if (values.help || !command) {
    io.out(USAGE);
    return command || values.help ? 0 : 2;
  }
  const print = (data: unknown, human: () => void) => (values.json ? io.out(JSON.stringify(data, null, 2)) : human());

  if (command === 'validate') {
    const file = rest[0];
    if (!file) {
      io.err('Informe o arquivo: validate <arquivo.json>');
      return 2;
    }
    const data = WorkflowExportSchema.safeParse(JSON.parse(readFileSync(file, 'utf8')));
    if (!data.success) {
      io.err(`Arquivo inválido: ${data.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
      return 1;
    }
    const result = validateWorkflow(data.data.graph);
    print(result, () => {
      io.out(result.valid ? `✔ "${data.data.name}" é válido` : `✘ "${data.data.name}" possui erros`);
      for (const i of result.issues) io.out(`  ${i.severity === 'error' ? 'erro ' : 'aviso'} ${i.nodeId ? `[${i.nodeId}] ` : ''}${i.message}`);
    });
    return result.valid ? 0 : 1;
  }

  const dbPath = values.db ?? io.env.BONSAI_AGENT_STUDIO_DB ?? defaultDbPath(io.env);
  if (command !== 'status' && !existsSync(dbPath)) {
    io.err(`Banco não encontrado: ${dbPath}. Abra o aplicativo desktop uma vez ou use --db.`);
    return 1;
  }
  const db = BonsaiAgentStudioDatabase.open({ filename: command === 'status' ? ':memory:' : dbPath, cipher: null });
  if (command !== 'status') {
    ensureDefaultSkills(db);
    ensureDefaultAgents(db);
  }
  const listeners: RuntimeListeners = { onEvent: () => undefined, onRunUpdated: () => undefined };
  const runtime = new RuntimeService({
    db,
    baseEnv: io.env,
    onEvent: (e) => listeners.onEvent(e),
    onRunUpdated: (id, status) => listeners.onRunUpdated(id, status),
  });
  try {
    switch (command) {
      case 'status': {
        const statuses = await runtime.adapterStatuses(true);
        print(statuses, () => {
          for (const s of statuses) {
            io.out(`${s.displayName.padEnd(14)} ${s.installed ? `instalado ${s.version ?? ''}`.trim() : 'não encontrado'}${s.installed ? ` · auth: ${s.auth}` : ''}`);
            for (const p of s.problems) io.out(`  - ${p}`);
          }
        });
        return 0;
      }
      case 'projects': {
        const list = db.projects.list();
        print(list, () => (list.length ? list.forEach((p) => io.out(`${p.id}  ${p.name}  ${p.path}`)) : io.out('Nenhum projeto.')));
        return 0;
      }
      case 'workflows': {
        const list = db.workflows.list();
        print(list, () => (list.length ? list.forEach((w) => io.out(`${w.id}  ${w.name}`)) : io.out('Nenhum workflow.')));
        return 0;
      }
      case 'runs': {
        const limit = Math.min(500, Math.max(1, Number(values.limit ?? 20) || 20));
        const list = db.runs.list(limit);
        print(list, () => (list.length ? list.forEach((r) => io.out(`${r.id}  ${r.status.padEnd(16)} ${r.workflowName}  ${r.createdAt}`)) : io.out('Nenhuma execução.')));
        return 0;
      }
      case 'run':
        return await executeRun(runtime, listeners, db, io, {
          workflowId: values.workflow,
          projectId: values.project,
          taskId: values.task,
          rejectApprovals: values['reject-approvals'] === true,
          json: values.json === true,
        });
      default:
        io.err(`Comando desconhecido: ${command}`);
        io.err(USAGE);
        return 2;
    }
  } finally {
    runtime.shutdown();
    db.close();
  }
}

interface RuntimeListeners {
  onEvent(event: RunEvent): void;
  onRunUpdated(runId: string, status: RunStatus): void;
}

async function executeRun(
  runtime: RuntimeService,
  listeners: RuntimeListeners,
  db: BonsaiAgentStudioDatabase,
  io: CliIo,
  opts: { workflowId?: string; projectId?: string; taskId?: string; rejectApprovals: boolean; json: boolean },
): Promise<number> {
  if (!opts.workflowId || !opts.projectId) {
    io.err('Informe --workflow <id> e --project <id>.');
    return 2;
  }
  let finish: (status: RunStatus) => void = () => undefined;
  const done = new Promise<RunStatus>((resolve) => (finish = resolve));
  let runId = '';
  const approvals: Promise<void>[] = [];

  listeners.onEvent = (e) => {
    if (e.runId !== runId) return;
    io.out(opts.json ? JSON.stringify(e) : formatEvent(e));
    if (e.type === 'approval.requested' && typeof e.payload.approvalId === 'string') {
      const approvalId = e.payload.approvalId;
      const message = typeof e.payload.message === 'string' ? e.payload.message : 'Aprovar?';
      approvals.push(
        (async () => {
          // O evento é emitido antes de o executor registrar a espera pela decisão.
          await new Promise((r) => setImmediate(r));
          const approve = !opts.rejectApprovals && io.ask ? await io.ask(`${message} (s/n) `) : false;
          if (!io.ask && !opts.rejectApprovals) io.err('Sem terminal interativo: aprovação rejeitada automaticamente.');
          runtime.resolveApproval(approvalId, approve ? 'approved' : 'rejected', approve ? 'Aprovado via CLI' : 'Rejeitado via CLI');
        })(),
      );
    }
  };
  listeners.onRunUpdated = (id, status) => {
    if (id === runId && TERMINAL_RUN_STATUSES.includes(status)) finish(status);
  };
  try {
    const run = runtime.startRun({ workflowId: opts.workflowId, projectId: opts.projectId, taskId: opts.taskId ?? null });
    runId = run.id;
    const current = db.runs.get(run.id).status;
    if (TERMINAL_RUN_STATUSES.includes(current)) finish(current);
    const status = await done;
    await Promise.allSettled(approvals);
    io.out(`Execução ${run.id} finalizada: ${status}`);
    return status === 'SUCCEEDED' ? 0 : 1;
  } catch (err) {
    io.err(err instanceof Error ? err.message : String(err));
    return 1;
  }
}
