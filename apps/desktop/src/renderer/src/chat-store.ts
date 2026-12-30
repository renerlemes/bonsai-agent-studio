import { useSyncExternalStore } from 'react';
import type { ChatEvent, ChatThreadSummary, ChatToolStatus, ChatTranscript } from '@bonsai-agent-studio/contracts';
import { call, subscribe } from './api';

export type ChatPart =
  | { type: 'text'; text: string }
  | { type: 'reasoning'; text: string }
  | { type: 'tool'; callId: string | null; tool: string; summary: string; status: ChatToolStatus; output: string }
  | { type: 'file'; path: string; change: string }
  | { type: 'notice'; text: string }
  | { type: 'error'; text: string };

export interface UserChatItem {
  role: 'user';
  id: string;
  text: string;
  attachmentNames: string[];
}

export interface AssistantChatItem {
  role: 'assistant';
  id: string;
  label: string;
  parts: ChatPart[];
  status: 'running' | 'done' | 'error' | 'cancelled';
  error: string | null;
  durationMs: number | null;
}

export type ChatItem = UserChatItem | AssistantChatItem;

const EMPTY: readonly ChatItem[] = [];

export interface ChatConversation {
  items: readonly ChatItem[];
  taskId: string | null;
  /** Conversa sem tarefa. Fechar a aba a move para o histórico. */
  chatId: string | null;
  /** A tarefa foi criada por este chat. */
  ownsTask: boolean;
  title: string | null;
}

const BLANK: ChatConversation = { items: EMPTY, taskId: null, chatId: null, ownsTask: false, title: null };
/** Conversa de cada projeto. O banco é a cópia que sobrevive ao fechar o aplicativo. */
const conversations = new Map<string, ChatConversation>();
const fresh = new Set<string>();
const turnProjects = new Map<string, string>();
const listeners = new Set<() => void>();
let unsubscribe: (() => void) | null = null;

function notify(): void {
  for (const listener of listeners) listener();
}

function update(projectId: string, change: (items: readonly ChatItem[]) => readonly ChatItem[]): void {
  const current = conversations.get(projectId) ?? BLANK;
  conversations.set(projectId, { ...current, items: change(current.items) });
  notify();
}

function ensureSubscribed(): void {
  if (unsubscribe) return;
  unsubscribe = subscribe('chat.event', ({ turnId, event }) => {
    const projectId = turnProjects.get(turnId);
    if (!projectId) return;
    update(projectId, (items) => items.map((item) => (item.role === 'assistant' && item.id === turnId ? applyEvent(item, event) : item)));
    if (event.type === 'done') turnProjects.delete(turnId);
  });
}

function applyEvent(item: AssistantChatItem, event: ChatEvent): AssistantChatItem {
  switch (event.type) {
    case 'message':
      return { ...item, parts: [...item.parts, { type: 'text', text: event.text }] };
    case 'reasoning':
      return { ...item, parts: [...item.parts, { type: 'reasoning', text: event.text }] };
    case 'tool': {
      const index = event.callId ? item.parts.findIndex((part) => part.type === 'tool' && part.callId === event.callId) : -1;
      if (index < 0) {
        return { ...item, parts: [...item.parts, { type: 'tool', callId: event.callId, tool: event.tool, summary: event.summary, status: event.status, output: event.output }] };
      }
      const parts = item.parts.slice();
      const previous = parts[index] as Extract<ChatPart, { type: 'tool' }>;
      parts[index] = {
        ...previous,
        summary: event.summary || previous.summary,
        status: event.status,
        output: event.output || previous.output,
      };
      return { ...item, parts };
    }
    case 'file':
      return { ...item, parts: [...item.parts, { type: 'file', path: event.path, change: event.change }] };
    case 'notice':
      return { ...item, parts: [...item.parts, { type: 'notice', text: event.text }] };
    case 'error': {
      const last = item.parts[item.parts.length - 1];
      if (last?.type === 'error' && last.text === event.message) return item;
      return { ...item, parts: [...item.parts, { type: 'error', text: event.message }] };
    }
    case 'done': {
      const parts = item.parts.map((part) => (part.type === 'tool' && part.status === 'running' ? { ...part, status: event.ok ? ('ok' as const) : ('error' as const) } : part));
      const status = event.cancelled ? 'cancelled' : event.ok ? 'done' : 'error';
      return { ...item, parts, status, error: event.error, durationMs: event.durationMs };
    }
  }
}

export function useChatConversation(projectId: string | null): ChatConversation {
  return useSyncExternalStore(
    (listener) => {
      ensureSubscribed();
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => (projectId ? (conversations.get(projectId) ?? BLANK) : BLANK),
  );
}

const NO_OPEN_TASKS: readonly string[] = [];
const openTaskSnapshots = new Map<string, readonly string[]>();

function openChatTaskIds(projectId: string): readonly string[] {
  const ids: string[] = [];
  for (const [key, conversation] of conversations) {
    if (!conversation.taskId) continue;
    if (key !== projectId && !key.startsWith(`${projectId}:`)) continue;
    ids.push(conversation.taskId);
  }
  const previous = openTaskSnapshots.get(projectId);
  if (previous && previous.length === ids.length && previous.every((id, index) => id === ids[index])) return previous;
  openTaskSnapshots.set(projectId, ids);
  return ids;
}

/** Tarefas de chat já abertas neste projeto. */
export function useOpenChatTaskIds(projectId: string | null): readonly string[] {
  return useSyncExternalStore(
    (listener) => {
      ensureSubscribed();
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => (projectId ? openChatTaskIds(projectId) : NO_OPEN_TASKS),
  );
}

export function setChatTitle(projectId: string, title: string | null): void {
  const current = conversations.get(projectId) ?? BLANK;
  conversations.set(projectId, { ...current, title });
  notify();
}

/** Abre a conversa desta tarefa. Outra conversa do projeto sai da tela. */
export function openChatForTask(projectId: string, taskId: string, title: string): void {
  fresh.delete(projectId);
  const current = conversations.get(projectId);
  conversations.set(projectId, current?.taskId === taskId ? { ...current, title } : { items: EMPTY, taskId, chatId: null, ownsTask: false, title });
  notify();
}

/** A conversa sem tarefa passou a ter uma. Fechar a aba depois disso não exclui a tarefa. */
export function attachChatToTask(paneId: string, taskId: string, title: string): void {
  const current = conversations.get(paneId) ?? BLANK;
  conversations.set(paneId, { ...current, taskId, chatId: null, ownsTask: false, title });
  notify();
}

/** Guarda onde a conversa foi gravada: numa tarefa ou numa conversa sem tarefa. */
export function rememberChat(projectId: string, target: { taskId: string | null; chatId: string | null; createdTask: boolean }, title: string): void {
  fresh.delete(projectId);
  const current = conversations.get(projectId) ?? BLANK;
  const ownsTask = target.taskId !== null && (target.createdTask || (current.ownsTask && current.taskId === target.taskId));
  conversations.set(projectId, { ...current, taskId: target.taskId, chatId: target.chatId, ownsTask, title });
  notify();
}

export function hydrateChat(projectId: string, saved: ChatTranscript): boolean {
  if (fresh.has(projectId)) return false;
  const current = conversations.get(projectId);
  if (current && current.items.length > 0) return false;
  conversations.set(projectId, {
    taskId: saved.taskId,
    chatId: saved.chatId,
    ownsTask: current?.ownsTask === true && current.taskId === saved.taskId,
    title: saved.title,
    items: saved.messages.map((message) =>
      message.role === 'user'
        ? { role: 'user' as const, id: message.id, text: message.text, attachmentNames: message.attachmentNames }
        : {
            role: 'assistant' as const,
            id: message.id,
            label: message.model ? `${message.adapterId} · ${message.model}` : message.adapterId,
            parts: message.text.trim() ? [{ type: 'text' as const, text: message.text }] : [],
            status: message.status === 'cancelled' ? ('cancelled' as const) : ('done' as const),
            error: null,
            durationMs: null,
          },
    ),
  });
  notify();
  return true;
}

export function startTurn(projectId: string, user: UserChatItem, assistant: AssistantChatItem): void {
  ensureSubscribed();
  turnProjects.set(assistant.id, projectId);
  update(projectId, (items) => [...items, user, assistant]);
}

export function failTurn(projectId: string, turnId: string, message: string): void {
  turnProjects.delete(turnId);
  update(projectId, (items) =>
    items.map((item) => (item.role === 'assistant' && item.id === turnId ? { ...item, status: 'error' as const, error: message } : item)),
  );
}

export function clearChat(projectId: string): void {
  fresh.add(projectId);
  for (const [turnId, owner] of turnProjects) {
    if (owner === projectId) turnProjects.delete(turnId);
  }
  conversations.delete(projectId);
  notify();
}

export interface ChatTabInfo {
  paneId: string;
  title: string;
  taskId: string | null;
  chatId: string | null;
  ownsTask: boolean;
}

const tabOrders = new Map<string, string[]>();
const activePane = new Map<string, string>();
const tabSnapshots = new Map<string, { tabs: readonly ChatTabInfo[]; activeId: string | null }>();
const seededProjects = new Set<string>();

function tabsSnapshot(projectId: string): { tabs: readonly ChatTabInfo[]; activeId: string | null } {
  const order = tabOrders.get(projectId) ?? [];
  const tabs = order.map((paneId) => {
    const conversation = conversations.get(paneId) ?? BLANK;
    return { paneId, title: conversation.title ?? 'Novo chat', taskId: conversation.taskId, chatId: conversation.chatId, ownsTask: conversation.ownsTask };
  });
  const activeId = activePane.get(projectId) ?? null;
  const previous = tabSnapshots.get(projectId);
  if (
    previous &&
    previous.activeId === activeId &&
    previous.tabs.length === tabs.length &&
    previous.tabs.every((tab, index) => tab.paneId === tabs[index]?.paneId && tab.title === tabs[index]?.title && tab.taskId === tabs[index]?.taskId && tab.chatId === tabs[index]?.chatId && tab.ownsTask === tabs[index]?.ownsTask)
  ) {
    return previous;
  }
  const next = { tabs, activeId };
  tabSnapshots.set(projectId, next);
  return next;
}

const NO_TABS = { tabs: [] as readonly ChatTabInfo[], activeId: null as string | null };

export function useChatTabs(projectId: string | null): { tabs: readonly ChatTabInfo[]; activeId: string | null } {
  return useSyncExternalStore(
    (listener) => {
      ensureSubscribed();
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => (projectId ? tabsSnapshot(projectId) : NO_TABS),
  );
}

/** Reabre as conversas sem tarefa gravadas e, se não houver aba nenhuma, abre um chat em branco. Roda uma vez por projeto. */
export async function loadChatTabs(projectId: string): Promise<void> {
  if (seededProjects.has(projectId)) return;
  seededProjects.add(projectId);
  let threads: ChatThreadSummary[] = [];
  try {
    threads = await call('chat.list', { projectId });
  } catch {
    // Sem a lista, o chat abre em branco. As conversas continuam gravadas.
  }
  const order = [...(tabOrders.get(projectId) ?? [])];
  const open = new Set(order.map((paneId) => conversations.get(paneId)?.chatId).filter((id): id is string => Boolean(id)));
  for (const thread of threads) {
    if (!thread.open || open.has(thread.id)) continue;
    const paneId = `${projectId}:${crypto.randomUUID()}`;
    conversations.set(paneId, { items: EMPTY, taskId: null, chatId: thread.id, ownsTask: false, title: thread.title });
    order.push(paneId);
  }
  tabOrders.set(projectId, order);
  if (order.length === 0) {
    createChatTab(projectId, 'Novo chat');
    return;
  }
  if (!activePane.get(projectId)) activePane.set(projectId, order[order.length - 1] ?? '');
  notify();
}

export function createChatTab(projectId: string, title: string): string {
  const paneId = `${projectId}:${crypto.randomUUID()}`;
  fresh.add(paneId);
  conversations.set(paneId, { items: EMPTY, taskId: null, chatId: null, ownsTask: false, title });
  tabOrders.set(projectId, [...(tabOrders.get(projectId) ?? []), paneId]);
  activePane.set(projectId, paneId);
  notify();
  return paneId;
}

/** Reabre no chat uma conversa do histórico. Se ela já tem aba, só a seleciona. */
export function openChatThread(projectId: string, chatId: string, title: string): string {
  for (const paneId of tabOrders.get(projectId) ?? []) {
    if (conversations.get(paneId)?.chatId === chatId) {
      activePane.set(projectId, paneId);
      notify();
      return paneId;
    }
  }
  const paneId = `${projectId}:${crypto.randomUUID()}`;
  conversations.set(paneId, { items: EMPTY, taskId: null, chatId, ownsTask: false, title });
  tabOrders.set(projectId, [...(tabOrders.get(projectId) ?? []), paneId]);
  activePane.set(projectId, paneId);
  notify();
  return paneId;
}

/** Atualiza o título da aba que mostra esta conversa, se houver. */
export function renameChatThread(chatId: string, title: string): void {
  for (const [paneId, conversation] of conversations) {
    if (conversation.chatId === chatId) conversations.set(paneId, { ...conversation, title });
  }
  notify();
}

export function selectChatTab(projectId: string, paneId: string): void {
  activePane.set(projectId, paneId);
  notify();
}

/** Fecha as abas desta tarefa. A conversa deixa de existir depois que a tarefa é excluída. */
export function closeChatsForTask(taskId: string): void {
  const keys = [...conversations.keys()].filter((key) => conversations.get(key)?.taskId === taskId);
  for (const paneId of keys) {
    let owner: string | null = null;
    for (const [projectId, order] of tabOrders) {
      if (order.includes(paneId)) {
        owner = projectId;
        break;
      }
    }
    if (owner) closeChatTab(owner, paneId);
    else clearChat(paneId);
  }
}

export function closeChatTab(projectId: string, paneId: string): void {
  const order = (tabOrders.get(projectId) ?? []).filter((id) => id !== paneId);
  tabOrders.set(projectId, order);
  if (activePane.get(projectId) === paneId) activePane.set(projectId, order[order.length - 1] ?? '');
  if (!activePane.get(projectId)) activePane.delete(projectId);
  clearChat(paneId);
}

/** `beforeId` nulo coloca a aba no fim. */
export function moveChatTab(projectId: string, paneId: string, beforeId: string | null): void {
  const order = [...(tabOrders.get(projectId) ?? [])];
  const from = order.indexOf(paneId);
  if (from < 0) return;
  order.splice(from, 1);
  const to = beforeId === null ? order.length : order.indexOf(beforeId);
  if (to < 0) return;
  order.splice(to, 0, paneId);
  tabOrders.set(projectId, order);
  notify();
}

/** O painel que fica passa a ser a conversa principal. O outro deixa de receber eventos. */
export function adoptChat(targetId: string, sourceId: string): void {
  const source = conversations.get(sourceId) ?? BLANK;
  const blank = source.items.length === 0 && source.taskId === null && source.chatId === null;
  conversations.set(targetId, { ...source, items: source.items });
  conversations.delete(sourceId);
  if (blank) fresh.add(targetId);
  else fresh.delete(targetId);
  fresh.delete(sourceId);
  for (const [turnId, owner] of [...turnProjects]) {
    if (owner === targetId) turnProjects.delete(turnId);
    else if (owner === sourceId) turnProjects.set(turnId, targetId);
  }
  notify();
}

