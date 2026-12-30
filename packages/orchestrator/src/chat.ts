import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { getAdapter, runAgentProcess, type AgentEvent } from '@bonsai-agent-studio/agent-adapters';
import { resolveInside } from '@bonsai-agent-studio/agent-runtime';
import { effectiveAgentPermission } from '@bonsai-agent-studio/config';
import {
  ChatGetInputSchema,
  ChatSendInputSchema,
  chatTaskTitle,
  type ChatEvent,
  type ChatEventPayload,
  type ChatMode,
  type ChatSendInput,
  type ChatThreadSummary,
  type ChatTranscript,
  type PermissionMode,
} from '@bonsai-agent-studio/contracts';
import type { BonsaiAgentStudioDatabase, StoredChatMessage, StoredChatSession } from '@bonsai-agent-studio/persistence';
import { gitRecognizesWorkTree } from './git';
import { recordCliUsage } from './record-usage';
import { RuntimeError, type RuntimeService } from './runtime-service';

const CHAT_TIMEOUT_MS = 30 * 60 * 1000;
const HISTORY_CHAR_LIMIT = 60_000;

const MODE_PERMISSION: Record<ChatMode, PermissionMode> = {
  agente: 'workspace_write',
  plano: 'read_only',
  perguntar: 'read_only',
};

const MODE_INSTRUCTION: Record<ChatMode, string> = {
  agente: '',
  plano:
    'Pode ler o projeto. Não crie, edite, renomeie nem apague arquivo nenhum e não execute comando que altere o projeto. Responda só com o plano de implementação em Markdown, em etapas. O Bonsai Agent Studio grava essa resposta num único arquivo Markdown.',
  perguntar: 'Pode ler o projeto e responder neste chat. Não crie, edite, renomeie nem apague arquivo nenhum e não execute comando que altere o projeto.',
};

/** Onde a conversa mora: numa tarefa local ou numa conversa sem tarefa. */
interface ChatTarget {
  kind: 'task' | 'thread';
  id: string;
  title: string;
  /** A tarefa foi criada por esta mensagem. */
  created?: boolean;
}

interface ActiveTurn {
  controller: AbortController;
  chatId: string | null;
  done: Promise<void>;
}

/** Conversa avulsa com um assistente, fora dos workflows. A primeira mensagem cria uma tarefa local ou, conforme a configuração, uma conversa sem tarefa. */
export class ChatService {
  private readonly active = new Map<string, ActiveTurn>();

  constructor(
    private readonly db: BonsaiAgentStudioDatabase,
    private readonly runtime: RuntimeService,
    private readonly onEvent: (payload: ChatEventPayload) => void,
    private readonly baseEnv?: NodeJS.ProcessEnv,
    private readonly onDesktopNotice?: (notice: { title: string; body: string }) => void,
  ) {}

  send(input: ChatSendInput): { turnId: string; taskId: string | null; chatId: string | null; createdTask: boolean; title: string } {
    const data = ChatSendInputSchema.parse(input);
    if (this.active.has(data.turnId)) throw new RuntimeError('Esta mensagem já foi enviada.', 'CHAT_DUPLICATE');
    const project = this.db.projects.get(data.projectId);
    if (!existsSync(project.path)) throw new RuntimeError(`A pasta do projeto não existe: ${project.path}`, 'PROJECT_PATH_MISSING');
    const adapter = getAdapter(data.adapterId);
    if (!adapter) throw new RuntimeError('Assistente desconhecido.', 'ADAPTER_UNKNOWN');
    const target = this.openTarget(data);
    const controller = new AbortController();
    // O erro do turno já chega à interface pelo evento `done`. Gravar numa conversa apagada no meio do turno não pode derrubar o processo.
    const done = this.run(data, target, project.path, controller)
      .catch(() => undefined)
      .finally(() => this.active.delete(data.turnId));
    this.active.set(data.turnId, { controller, chatId: target.kind === 'thread' ? target.id : null, done });
    return {
      turnId: data.turnId,
      taskId: target.kind === 'task' ? target.id : null,
      chatId: target.kind === 'thread' ? target.id : null,
      createdTask: target.created === true,
      title: target.title,
    };
  }

  get(input: { projectId: string; taskId?: string | null; chatId?: string | null }): ChatTranscript | null {
    const data = ChatGetInputSchema.parse(input);
    if (data.chatId) {
      const thread = this.db.chatThreads.find(data.chatId);
      if (!thread || thread.projectId !== data.projectId) return null;
      return {
        taskId: null,
        chatId: thread.id,
        title: thread.title,
        adapterId: thread.adapterId,
        model: thread.model,
        accountId: thread.accountId,
        messages: this.db.chatThreads.messages(thread.id),
      };
    }
    const taskId = data.taskId ?? this.db.conversations.latest(data.projectId)?.taskId ?? null;
    if (!taskId) return null;
    const task = this.db.tasks.find(taskId);
    if (!task || task.projectId !== data.projectId) return null;
    return {
      taskId: task.id,
      chatId: null,
      title: task.title,
      adapterId: task.adapterId,
      model: task.model,
      accountId: task.accountId,
      messages: this.db.conversations.list(taskId),
    };
  }

  /** Conversas sem tarefa do projeto, para reabrir as abas depois de reiniciar. */
  list(projectId: string): ChatThreadSummary[] {
    return this.db.chatThreads.list(projectId).map((thread) => ({ id: thread.id, title: thread.title, open: thread.open, updatedAt: thread.updatedAt }));
  }

  rename(chatId: string, title: string): { title: string } | null {
    const clean = title.trim();
    if (!clean) throw new RuntimeError('O nome da conversa não pode ficar vazio.', 'CHAT_TITLE_EMPTY');
    return this.db.chatThreads.rename(chatId, clean) ? { title: clean } : null;
  }

  setOpen(chatId: string, open: boolean): boolean {
    return this.db.chatThreads.setOpen(chatId, open);
  }

  /** Cancela os turnos em andamento e apaga a conversa. Antes de apagar, espera o turno terminar de gravar. */
  async deleteThread(chatId: string): Promise<boolean> {
    const turns = [...this.active.values()].filter((turn) => turn.chatId === chatId);
    for (const turn of turns) turn.controller.abort();
    await Promise.allSettled(turns.map((turn) => turn.done));
    return this.db.chatThreads.delete(chatId);
  }

  /** Conversa existente (tarefa ou sem tarefa). Conversa nova: tarefa local ou conversa sem tarefa, conforme a configuração. */
  private openTarget(data: ChatSendInput): ChatTarget {
    if (data.chatId) {
      const thread = this.db.chatThreads.find(data.chatId);
      if (thread && thread.projectId === data.projectId) {
        this.db.chatThreads.setChoice(thread.id, data.adapterId, data.model, data.accountId ?? thread.accountId);
        return { kind: 'thread', id: thread.id, title: thread.title };
      }
    }
    if (!data.taskId && !this.db.settings.getGlobal().chatCreatesTask) {
      const thread = this.db.chatThreads.create({
        projectId: data.projectId,
        title: chatTaskTitle(data.message),
        adapterId: data.adapterId,
        model: data.model,
        accountId: data.accountId,
      });
      return { kind: 'thread', id: thread.id, title: thread.title };
    }
    const task = this.openTask(data);
    return { kind: 'task', ...task };
  }

  /** Reusa a tarefa da conversa. Sem tarefa, cria uma local na coluna configurada para o chat. */
  private openTask(data: ChatSendInput): { id: string; title: string; created: boolean } {
    if (data.taskId) {
      const existing = this.db.tasks.find(data.taskId);
      if (existing && existing.projectId === data.projectId) {
        if (existing.adapterId !== data.adapterId || existing.model !== data.model) {
          this.db.tasks.setChatModel(existing.id, data.adapterId, data.model);
        }
        if (data.accountId) this.db.tasks.setAccount(existing.id, data.accountId);
        return { id: existing.id, title: existing.title, created: false };
      }
    }
    const created = this.createChatTask({
      projectId: data.projectId,
      title: chatTaskTitle(data.message),
      adapterId: data.adapterId,
      model: data.model,
      accountId: data.accountId,
    });
    return { id: created.id, title: created.title, created: true };
  }

  /** Cria a tarefa local do chat na coluna configurada para ele. */
  private createChatTask(input: { projectId: string; title: string; adapterId: string; model: string; accountId: string | null }): { id: string; title: string } {
    const columns = this.db.columns.list(input.projectId);
    const configured = this.db.projects.getSettings(input.projectId).chatColumnId;
    const column = columns.find((item) => item.id === configured) ?? columns.find((item) => item.backlog) ?? columns.find((item) => !item.archived) ?? columns[0];
    if (!column) throw new RuntimeError('Este projeto não tem colunas para receber o chat.', 'CHAT_COLUMN_MISSING');
    const created = this.db.tasks.save({
      title: input.title,
      projectId: input.projectId,
      columnId: column.id,
      description: '',
      executionKind: 'chat',
      adapterId: input.adapterId,
      model: input.model,
    });
    if (input.accountId) this.db.tasks.setAccount(created.id, input.accountId);
    return { id: created.id, title: created.title };
  }

  /** Transforma uma conversa sem tarefa em tarefa, levando o histórico e a sessão da CLI. */
  createTaskFromThread(chatId: string): { taskId: string; title: string } {
    const thread = this.db.chatThreads.find(chatId);
    if (!thread) throw new RuntimeError('A conversa não existe mais.', 'CHAT_NOT_FOUND');
    if ([...this.active.values()].some((turn) => turn.chatId === chatId)) {
      throw new RuntimeError('Aguarde o assistente terminar de responder para criar a tarefa.', 'CHAT_BUSY');
    }
    const task = this.createChatTask({ projectId: thread.projectId, title: thread.title, adapterId: thread.adapterId, model: thread.model, accountId: thread.accountId });
    try {
      this.db.conversations.adopt(task.id, this.db.chatThreads.messages(chatId), this.db.chatThreads.session(chatId));
    } catch (err) {
      this.db.tasks.delete(task.id);
      throw err;
    }
    this.db.chatThreads.delete(chatId);
    return { taskId: task.id, title: task.title };
  }

  cancel(turnId: string): boolean {
    const turn = this.active.get(turnId);
    if (!turn) return false;
    turn.controller.abort();
    return true;
  }

  private storedMessages(target: ChatTarget): StoredChatMessage[] {
    return target.kind === 'task' ? this.db.conversations.list(target.id) : this.db.chatThreads.messages(target.id);
  }

  private addMessage(
    target: ChatTarget,
    message: { role: 'user' | 'assistant'; text: string; adapterId: string; model: string; attachmentNames?: string[]; status?: 'done' | 'cancelled' },
  ): void {
    if (target.kind === 'task') this.db.conversations.addMessage(target.id, message);
    else this.db.chatThreads.addMessage(target.id, message);
  }

  private storedSession(target: ChatTarget): StoredChatSession | null {
    return target.kind === 'task' ? this.db.conversations.session(target.id) : this.db.chatThreads.session(target.id);
  }

  private saveSession(target: ChatTarget, adapterId: string, sessionId: string): void {
    if (target.kind === 'task') this.db.conversations.setSession(target.id, adapterId, sessionId);
    else this.db.chatThreads.setSession(target.id, adapterId, sessionId);
  }

  private accountOf(target: ChatTarget): string | null {
    return target.kind === 'task' ? this.db.tasks.find(target.id)?.accountId ?? null : this.db.chatThreads.find(target.id)?.accountId ?? null;
  }

  private titleOf(target: ChatTarget): string {
    const current = target.kind === 'task' ? this.db.tasks.find(target.id)?.title : this.db.chatThreads.find(target.id)?.title;
    return current?.trim() || target.title;
  }

  private emit(turnId: string, event: ChatEvent): void {
    this.onEvent({ turnId, event: this.runtime.redactor.redactValue(event) });
  }

  private async run(data: ChatSendInput, target: ChatTarget, projectPath: string, controller: AbortController): Promise<void> {
    const started = Date.now();
    const emit = (event: ChatEvent) => this.emit(data.turnId, event);
    const adapter = getAdapter(data.adapterId);
    if (!adapter) return;
    let release: (() => void) | null = null;
    let userStored = false;
    let assistantStored = false;
    try {
      const previous = this.storedMessages(target);
      this.addMessage(target, {
        role: 'user',
        text: data.message,
        adapterId: data.adapterId,
        model: data.model,
        attachmentNames: data.attachments.map((file) => file.name),
      });
      userStored = true;
      const stored = this.storedSession(target);
      const sameAssistant = stored?.adapterId === data.adapterId && Boolean(stored.cliSessionId);
      let resumeSessionId = sameAssistant && adapter.capabilities.resume ? stored?.cliSessionId ?? null : null;

      const project = this.db.projects.get(data.projectId);
      const policy = this.runtime.effectiveSecurity(project).policy;
      const requested = MODE_PERMISSION[data.mode];
      const permission = effectiveAgentPermission(requested, policy);
      if (permission !== requested) emit({ type: 'notice', text: 'A política de segurança do projeto deixou este chat em somente leitura.' });

      const lockMode = permission === 'read_only' ? 'read' : 'write';
      if (this.db.projects.getSettings(data.projectId).exclusiveWorkspace) {
        const holders = this.runtime.locks.holders(projectPath);
        if (holders.writer || (lockMode === 'write' && holders.readers.length > 0)) {
          emit({ type: 'notice', text: 'Aguardando outro agente liberar a pasta do projeto.' });
        }
        release = await this.runtime.locks.acquire(projectPath, `chat:${data.turnId}`, lockMode, controller.signal);
      }

      const once = (sessionId: string | null) => this.turn(data, target, projectPath, permission, previous, sessionId, emit, controller);
      let outcome = await once(resumeSessionId);
      if (!outcome.ok && !outcome.cancelled && resumeSessionId && sessionMissing(outcome.error)) {
        emit({ type: 'notice', text: 'A sessão da CLI não foi encontrada. A conversa segue a partir do histórico.' });
        resumeSessionId = null;
        outcome = await once(null);
      }
      if (outcome.cancelled || (outcome.ok && outcome.text.trim())) {
        this.addMessage(target, {
          role: 'assistant',
          text: outcome.text.trim(),
          adapterId: data.adapterId,
          model: data.model,
          status: outcome.cancelled ? 'cancelled' : 'done',
        });
        assistantStored = true;
      }
      if (data.mode === 'plano' && outcome.ok && !outcome.cancelled && outcome.text.trim()) {
        try {
          const saved = await writePlanFile(projectPath, target.id, this.titleOf(target), outcome.text.trim());
          emit({ type: 'file', path: saved.relative, change: saved.created ? 'write' : 'update' });
        } catch (err) {
          emit({ type: 'notice', text: `Não foi possível gravar o plano: ${err instanceof Error ? err.message : String(err)}` });
        }
      }
      this.notifyTurn(target, outcome.ok, outcome.cancelled, outcome.error);
      emit({ type: 'done', ok: outcome.ok, cancelled: outcome.cancelled, error: outcome.ok || outcome.cancelled ? null : outcome.error, durationMs: Date.now() - started });
    } catch (err) {
      const cancelled = controller.signal.aborted;
      if (cancelled && userStored && !assistantStored) {
        this.addMessage(target, { role: 'assistant', text: '', adapterId: data.adapterId, model: data.model, status: 'cancelled' });
      }
      this.notifyTurn(target, false, cancelled, cancelled ? null : err instanceof Error ? err.message : String(err));
      emit({
        type: 'done',
        ok: false,
        cancelled,
        error: cancelled ? null : err instanceof Error ? err.message : String(err),
        durationMs: Date.now() - started,
      });
    } finally {
      release?.();
    }
  }

  private async turn(
    data: ChatSendInput,
    target: ChatTarget,
    projectPath: string,
    permission: PermissionMode,
    previous: StoredChatMessage[],
    resumeSessionId: string | null,
    emit: (event: ChatEvent) => void,
    controller: AbortController,
  ): Promise<{ ok: boolean; cancelled: boolean; error: string | null; text: string }> {
    const adapter = getAdapter(data.adapterId);
    if (!adapter) return { ok: false, cancelled: false, error: 'Assistente desconhecido.', text: '' };
    if (!this.runtime.isAdapterEnabled(adapter.id)) {
      return { ok: false, cancelled: false, error: `${adapter.displayName} está desativado em Configurações > Assistentes.`, text: '' };
    }
    const overrides = this.db.settings.getGlobal().adapterExecutables;
    const accountId = this.accountOf(target);
    const stderr: string[] = [];
    let lastMessage = '';
    let joined = '';
    const result = await runAgentProcess(
      adapter,
      {
        prompt: chatPrompt(data, previous, resumeSessionId !== null),
        cwd: projectPath,
        model: data.model,
        permission,
        isGitRepo: await gitRecognizesWorkTree(this.runtime.supervisor, projectPath),
        mcpServers: await this.runtime.mcpServersForProject(data.projectId),
        resumeSessionId,
      },
      this.runtime.supervisor,
      {
        executable: overrides[adapter.id] ?? null,
        signal: controller.signal,
        timeoutMs: CHAT_TIMEOUT_MS,
        baseEnv: this.runtime.accountProcessEnv(accountId, data.adapterId),
        onEvent: (e) => {
          if (e.kind === 'session' && e.sessionId.trim()) this.saveSession(target, data.adapterId, e.sessionId.trim());
          if (e.kind === 'approval_requested' || e.kind === 'input_requested') this.desktopNotice('O agente precisa de atenção', e.message);
          if (e.kind === 'log' && e.stream === 'stderr' && e.text.trim()) {
            stderr.push(e.text.trim());
            if (stderr.length > 6) stderr.shift();
          }
          if (e.kind === 'message') {
            lastMessage = e.text.trim();
            joined += e.text;
          }
          // O resultado final costuma repetir a última mensagem (ou a soma dos trechos).
          if (e.kind === 'final' && [lastMessage, joined.trim(), ''].includes(e.text.trim())) return;
          const event = toChatEvent(e);
          if (event) emit(event);
        },
      },
    );
    const cancelled = controller.signal.aborted;
    const ok = result.interpretation.ok && !cancelled;
    let error: string | null = null;
    if (!ok && !cancelled) {
      error = result.interpretation.reason ?? 'O assistente não concluiu a resposta.';
      if (result.errors.length === 0 && stderr.length > 0) error = `${error}\n${stderr.slice(-3).join('\n')}`;
    }
    const text = joined.trim() || lastMessage;
    const project = this.db.projects.find(data.projectId);
    recordCliUsage(this.db, {
      adapterId: data.adapterId,
      model: data.model,
      projectId: project?.id ?? data.projectId,
      projectName: project?.name ?? '',
      projectPath: project?.path ?? projectPath,
      source: 'chat',
      sessionId: result.sessionId,
      accountId,
      usage: result.usage,
    });
    return { ok, cancelled, error, text };
  }

  /** Avisa pelo sistema quando o chat termina ou espera o usuário. Cancelamento manual não avisa. */
  private notifyTurn(target: ChatTarget, ok: boolean, cancelled: boolean, error: string | null): void {
    if (cancelled) return;
    const title = this.titleOf(target) || 'Chat';
    this.desktopNotice(ok ? 'O agente finalizou' : 'O agente precisa de atenção', ok ? title : error || title);
  }

  private desktopNotice(title: string, body: string): void {
    if (!this.onDesktopNotice || !this.db.settings.getGlobal().chatNotifications) return;
    const text = body.replace(/\s+/g, ' ').trim().slice(0, 180);
    if (!text) return;
    this.onDesktopNotice({ title, body: text });
  }
}

/** Um markdown por conversa. A CLI fica em somente leitura; só este arquivo é gravado. */
function planFileName(taskId: string, title: string): string {
  const slug = title
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  const suffix = taskId.replace(/[^a-z0-9]/gi, '').slice(0, 8).toLowerCase();
  return `${slug || 'plano'}${suffix ? `-${suffix}` : ''}.md`;
}

async function writePlanFile(projectPath: string, taskId: string, title: string, markdown: string): Promise<{ relative: string; created: boolean }> {
  const relative = path.join('bonsai-agent-studio', 'plans', planFileName(taskId, title));
  const target = resolveInside(projectPath, relative);
  const created = !existsSync(target);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, markdown.endsWith('\n') ? markdown : `${markdown}\n`, 'utf8');
  return { relative: relative.split(path.sep).join('/'), created };
}

function sessionMissing(error: string | null): boolean {
  const text = error ?? '';
  return /session|thread|resume/i.test(text) && /not found|unknown|invalid|no such|missing|expired|não encontr/i.test(text);
}

function chatPrompt(data: ChatSendInput, previous: StoredChatMessage[], resumed: boolean): string {
  const sections: string[] = [];
  const history = resumed ? '' : recentHistory(previous);
  if (history) sections.push(`## Conversa anterior\n\n${history}`);
  const instruction = MODE_INSTRUCTION[data.mode];
  if (instruction) sections.push(`## Modo\n\n${instruction}`);
  for (const file of data.attachments) sections.push(`## Anexo: ${file.name}\n\n\`\`\`\n${file.content}\n\`\`\``);
  if (sections.length === 0) return data.message;
  sections.push(`## Mensagem\n\n${data.message}`);
  return sections.join('\n\n');
}

function recentHistory(turns: readonly { role: 'user' | 'assistant'; text: string }[]): string {
  const lines: string[] = [];
  let size = 0;
  for (let i = turns.length - 1; i >= 0; i--) {
    const turn = turns[i]!;
    const text = turn.text.trim();
    if (!text) continue;
    const line = `${turn.role === 'user' ? 'Usuário' : 'Assistente'}: ${text}`;
    if (size + line.length > HISTORY_CHAR_LIMIT) break;
    size += line.length;
    lines.unshift(line);
  }
  return lines.join('\n\n');
}

function toChatEvent(e: AgentEvent): ChatEvent | null {
  switch (e.kind) {
    case 'message':
    case 'final':
      return e.text.trim() ? { type: 'message', text: e.text } : null;
    case 'reasoning':
      return e.text.trim() ? { type: 'reasoning', text: e.text } : null;
    case 'tool_started':
      return { type: 'tool', callId: e.callId, tool: e.tool, summary: toolSummary(e.detail), status: 'running', output: '' };
    case 'tool_completed':
      return {
        type: 'tool',
        callId: e.callId,
        tool: e.tool,
        summary: toolSummary(e.detail),
        status: e.ok === false ? 'error' : 'ok',
        output: typeof e.detail.output === 'string' ? e.detail.output : '',
      };
    case 'file_change':
      return e.path ? { type: 'file', path: e.path, change: e.change } : null;
    case 'approval_requested':
    case 'input_requested':
      return { type: 'notice', text: e.message };
    case 'error':
      return e.message.trim() ? { type: 'error', message: e.message } : null;
    default:
      return null;
  }
}

/** Texto curto da chamada. Cada CLI coloca o alvo num campo diferente. */
function toolSummary(detail: Record<string, unknown>): string {
  const input = record(detail.input) ?? record(detail.parameters) ?? detail;
  for (const key of ['command', 'file_path', 'path', 'pattern', 'query', 'url', 'description']) {
    const value = input[key];
    if (typeof value === 'string' && value.trim()) return value.trim().slice(0, 300);
    if (Array.isArray(value) && value.every((part) => typeof part === 'string')) return value.join(' ').slice(0, 300);
  }
  return '';
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}
