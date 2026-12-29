import { z } from 'zod';
import { IdSchema } from './entities';

export const ChatModeSchema = z.enum(['agente', 'plano', 'perguntar']);
export type ChatMode = z.infer<typeof ChatModeSchema>;

export const ChatHistoryTurnSchema = z.object({
  role: z.enum(['user', 'assistant']),
  text: z.string().max(20_000),
});
export type ChatHistoryTurn = z.infer<typeof ChatHistoryTurnSchema>;

export const ChatAttachmentSchema = z.object({
  name: z.string().trim().min(1).max(260),
  content: z.string().max(500_000),
});

export const ChatSendInputSchema = z.object({
  /** Gerado pela interface para casar os eventos com a mensagem antes do retorno do invoke. */
  turnId: z.string().uuid(),
  projectId: IdSchema,
  adapterId: z.string().trim().min(1).max(80),
  model: z.string().trim().min(1).max(120),
  mode: ChatModeSchema,
  message: z.string().trim().min(1).max(100_000),
  history: z.array(ChatHistoryTurnSchema).max(40).default([]),
  /** Até 3 arquivos, cada um com no máximo 500 KB de texto. */
  attachments: z.array(ChatAttachmentSchema).max(3).default([]),
  /** Conversa já ligada a uma tarefa. */
  taskId: IdSchema.nullable().default(null),
  /** Conversa sem tarefa. Com os dois nulos abre uma conversa nova (com tarefa ou não, conforme a configuração). */
  chatId: IdSchema.nullable().default(null),
  /** Conta isolada. Nulo mantém a conta já gravada na tarefa. */
  accountId: IdSchema.nullable().default(null),
});
export type ChatSendInput = z.infer<typeof ChatSendInputSchema>;

export const ChatGetInputSchema = z.object({
  projectId: IdSchema,
  taskId: IdSchema.nullable().default(null),
  chatId: IdSchema.nullable().default(null),
});
export type ChatGetInput = z.infer<typeof ChatGetInputSchema>;

export type ChatMessageStatus = 'done' | 'cancelled';

export interface ChatTranscriptMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  adapterId: string;
  model: string;
  attachmentNames: string[];
  createdAt: string;
  status: ChatMessageStatus;
}

export const ChatListInputSchema = z.object({ projectId: IdSchema });
export const ChatDeleteInputSchema = z.object({ chatId: IdSchema });

/** Conversa sem tarefa, gravada só para o chat. */
export interface ChatThreadSummary {
  id: string;
  title: string;
  /** Aba aberta no chat. Fechada, a conversa só aparece no histórico. */
  open: boolean;
  updatedAt: string;
}

export const ChatRenameInputSchema = z.object({ chatId: IdSchema, title: z.string().trim().min(1).max(200) });
export const ChatSetOpenInputSchema = z.object({ chatId: IdSchema, open: z.boolean() });

export interface ChatTranscript {
  taskId: string | null;
  chatId: string | null;
  title: string;
  adapterId: string;
  model: string;
  accountId: string | null;
  messages: ChatTranscriptMessage[];
}

/** Título curto da tarefa, a partir da mensagem que abriu a conversa. */
export function chatTaskTitle(message: string): string {
  const plain = message
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/[#>*_[\]]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!plain) return 'Nova conversa';
  const end = plain.search(/[.!?](\s|$)/);
  const sentence = end === -1 ? plain : plain.slice(0, end + 1);
  if (sentence.length <= 80) return sentence;
  const cut = sentence.slice(0, 79);
  const space = cut.lastIndexOf(' ');
  return `${(space > 40 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

export type ChatToolStatus = 'running' | 'ok' | 'error';

export type ChatEvent =
  | { type: 'message'; text: string }
  | { type: 'reasoning'; text: string }
  | { type: 'tool'; callId: string | null; tool: string; summary: string; status: ChatToolStatus; output: string }
  | { type: 'file'; path: string; change: string }
  | { type: 'notice'; text: string }
  | { type: 'error'; message: string }
  | { type: 'done'; ok: boolean; cancelled: boolean; error: string | null; durationMs: number };

export interface ChatEventPayload {
  turnId: string;
  event: ChatEvent;
}
