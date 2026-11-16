import { useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { chatTaskTitle, type ChatMode, type ChatToolStatus, type Task } from '@agent-studio/contracts';
import { call, errorMessage } from '../api';
import { useApp } from '../app-context';
import { adoptChat, clearChat, failTurn, hydrateChat, openChatForTask, rememberChatTask, setChatTitle, startTurn, useChatConversation, useOpenChatTaskIds, type AssistantChatItem, type ChatItem, type ChatPart, type UserChatItem } from '../chat-store';
import { Markdown } from '../components/Markdown';
import { useAsync } from '../hooks';
import { chatModelValue, modelChoices, splitChatModel } from '../model-options';
import { ErrorBanner, ImportIcon, Loading, MenuSelect, PageHeader } from '../ui';

const MODES: { id: ChatMode; label: string; description: string; group: string }[] = [
  { id: 'agente', label: 'Agente', description: 'Planeja, pesquisa e executa tudo', group: 'Modo' },
  { id: 'plano', label: 'Plano', description: 'Cria um plano detalhado com tarefas', group: 'Modo' },
  { id: 'perguntar', label: 'Perguntar', description: 'Pergunte sobre seu projeto', group: 'Modo' },
];
const ATTACHMENT_LIMIT = 500_000;
const THINKING_WORDS = ['Pensando', 'Analisando', 'Refletindo', 'Raciocinando', 'Avaliando', 'Elaborando', 'Considerando', 'Interpretando'] as const;
const WORKING_WORDS = ['Trabalhando', 'Escrevendo', 'Organizando', 'Revisando', 'Avançando', 'Continuando', 'Preparando', 'Montando'] as const;

export function ChatPage() {
  const { currentProject } = useApp();
  const projectId = currentProject?.id ?? null;
  const [split, setSplit] = useState(false);
  const [paneKey, setPaneKey] = useState(0);
  const primary = useChatConversation(projectId);
  const last = primary.items[primary.items.length - 1];
  const running = last?.role === 'assistant' && last.status === 'running';
  useEffect(() => setSplit(false), [projectId]);
  const closePane = (paneId: string) => {
    if (!projectId) return;
    const splitPaneId = `${projectId}:split`;
    if (paneId === projectId) {
      adoptChat(projectId, splitPaneId);
      setPaneKey((key) => key + 1);
    } else clearChat(splitPaneId);
    setSplit(false);
  };
  return (
    <div className="chat-page">
      {projectId ? (
        <div className="chat-actions">
          <button
            type="button"
            className="btn chat-icon-btn"
            aria-label="Dividir a tela"
            title="Dividir a tela"
            disabled={split}
            onClick={() => setSplit(true)}
          >
            <SplitIcon />
          </button>
          <button type="button" className="btn" disabled={running} onClick={() => clearChat(projectId)}>
            <PlusIcon />
            Nova conversa
          </button>
        </div>
      ) : null}
      <div className={split ? 'chat-stage is-split' : 'chat-stage'}>
        <ChatPane key={paneKey} projectId={projectId} paneId={projectId} onClose={split ? () => projectId && closePane(projectId) : undefined} />
        {split && projectId ? <ChatPane projectId={projectId} paneId={`${projectId}:split`} onClose={() => closePane(`${projectId}:split`)} /> : null}
      </div>
    </div>
  );
}

export function ChatPane({
  projectId,
  paneId,
  onClose,
  usage = 'chat',
  taskId,
  taskTitle,
}: {
  projectId: string | null;
  paneId: string | null;
  onClose?: () => void;
  /** `task` esconde título, importar e fechar. A conversa da página de chat passa a ser esta tarefa. */
  usage?: 'chat' | 'task';
  taskId?: string;
  taskTitle?: string;
}) {
  const conversation = useChatConversation(paneId);
  const items = conversation.items;
  const fileRef = useRef<HTMLInputElement>(null);
  const modelTouched = useRef(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const stickRef = useRef(true);
  const assistants = useAsync(() => call('adapters.status', {}), []);
  const [text, setText] = useState('');
  const [mode, setMode] = useState<ChatMode>('agente');
  const [model, setModel] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const modelOptions = useMemo(() => modelChoices(assistants.data), [assistants.data]);
  const taskUse = usage === 'task';
  const last = items[items.length - 1];
  const running = last?.role === 'assistant' && last.status === 'running';
  const canSend = !running && projectId !== null && text.trim().length > 0 && modelOptions.some((option) => option.id === model && !option.disabled);

  useEffect(() => {
    if (!assistants.data) return;
    if (model && !modelOptions.some((option) => option.id === model && !option.disabled)) setModel('');
  }, [assistants.data, model, modelOptions]);

  useEffect(() => {
    if (!paneId || paneId === projectId || model) return;
    const first = modelOptions.find((option) => !option.disabled);
    if (first) setModel(first.id);
  }, [model, modelOptions, paneId, projectId]);

  useEffect(() => {
    if (!taskUse || !projectId || !taskId) return;
    openChatForTask(projectId, taskId, taskTitle ?? '');
  }, [taskUse, projectId, taskId, taskTitle]);

  useEffect(() => {
    if (!projectId || !paneId) return;
    if (taskUse) {
      if (!taskId || conversation.taskId !== taskId) return;
    } else if (paneId !== projectId && !conversation.taskId) return;
    let cancelled = false;
    const savedTaskId = conversation.taskId;
    modelTouched.current = false;
    void call('chat.get', { projectId, taskId: savedTaskId }).then((saved) => {
      if (cancelled || modelTouched.current || !saved) return;
      const applied = hydrateChat(paneId, saved);
      if ((applied || savedTaskId) && saved.adapterId && saved.model) setModel(chatModelValue(saved.adapterId, saved.model));
    });
    return () => {
      cancelled = true;
    };
  }, [paneId, projectId, conversation.taskId, taskUse, taskId]);

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (el && stickRef.current) el.scrollTop = el.scrollHeight;
  }, [items]);

  const send = async () => {
    if (!canSend || !projectId || !paneId) return;
    const option = modelOptions.find((item) => item.id === model);
    const separator = model.indexOf(':');
    const adapterId = model.slice(0, separator);
    const modelId = model.slice(separator + 1);
    let attachment: { name: string; content: string } | null = null;
    if (file) {
      if (file.size > ATTACHMENT_LIMIT) {
        setError('O anexo passa de 500 KB.');
        return;
      }
      try {
        attachment = { name: file.name, content: await file.text() };
      } catch (err) {
        setError(`Não foi possível ler o anexo: ${errorMessage(err)}`);
        return;
      }
    }
    const message = text.trim();
    const taskId = conversation.taskId;
    const hadTitle = conversation.title !== null;
    const turnId = crypto.randomUUID();
    const user: UserChatItem = { role: 'user', id: crypto.randomUUID(), text: message, attachmentName: attachment?.name ?? null };
    const assistant: AssistantChatItem = {
      role: 'assistant',
      id: turnId,
      label: option?.group ? `${option.group} · ${option.label}` : (option?.label ?? modelId),
      parts: [],
      status: 'running',
      error: null,
      durationMs: null,
    };
    setError(null);
    setText('');
    setFile(null);
    if (fileRef.current) fileRef.current.value = '';
    stickRef.current = true;
    if (!hadTitle) setChatTitle(paneId, chatTaskTitle(message));
    startTurn(paneId, user, assistant);
    try {
      const sent = await call('chat.send', { turnId, projectId, adapterId, model: modelId, mode, message, attachment, taskId });
      rememberChatTask(paneId, sent.taskId, sent.title);
    } catch (err) {
      if (!hadTitle) setChatTitle(paneId, null);
      failTurn(paneId, turnId, errorMessage(err));
    }
  };

  const changeMode = (id: string) => {
    const found = MODES.find((item) => item.id === id);
    if (found) setMode(found.id);
  };

  const changeModel = (next: string) => {
    modelTouched.current = true;
    setModel(next);
    if (!projectId || !paneId || !conversation.taskId) return;
    const parts = splitChatModel(next);
    if (!parts) return;
    void call('tasks.setChatModel', { id: conversation.taskId, adapterId: parts.adapterId, model: parts.model }).catch((err) => setError(errorMessage(err)));
  };

  const stop = () => {
    if (last?.role !== 'assistant') return;
    call('chat.cancel', { turnId: last.id }).catch((err) => setError(errorMessage(err)));
  };

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (running) stop();
    else void send();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== 'Enter' || event.shiftKey) return;
    event.preventDefault();
    void send();
  };

  const onScroll = () => {
    const el = scrollRef.current;
    if (el) stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
  };

  const blank = items.length === 0 && conversation.taskId === null;
  const canImport = !taskUse && blank && projectId !== null && paneId !== null;

  return (
    <div className={`chat-pane${taskUse ? ' is-task' : ''}`}>
      {!taskUse && (onClose || conversation.title || canImport) ? (
        <div className="chat-pane-head">
          {conversation.title ? (
            <div className="chat-gutter">
              <div className="chat-frame">
                <PageHeader title={conversation.title} />
              </div>
            </div>
          ) : canImport && !onClose ? (
            <div className="chat-gutter">
              <div className="chat-frame chat-import-anchor">
                <button type="button" className="chat-pane-close" aria-label="Importar conversa" title="Importar conversa" onClick={() => setImportOpen(true)}>
                  <ImportIcon />
                </button>
              </div>
            </div>
          ) : (
            <div className="chat-pane-head-gap" />
          )}
          {onClose ? (
            <div className="chat-pane-tools">
              {canImport ? (
                <button type="button" className="chat-pane-close" aria-label="Importar conversa" title="Importar conversa" onClick={() => setImportOpen(true)}>
                  <ImportIcon />
                </button>
              ) : null}
              <button type="button" className="chat-pane-close" aria-label="Fechar chat" title="Fechar chat" onClick={onClose}>
                <CloseIcon />
              </button>
            </div>
          ) : null}
        </div>
      ) : null}
      {!taskUse && importOpen && projectId && paneId ? (
        <ImportChatDialog
          projectId={projectId}
          onClose={() => setImportOpen(false)}
          onPick={(task) => {
            openChatForTask(paneId, task.id, task.title);
            setImportOpen(false);
          }}
        />
      ) : null}
      <div className="chat-scroll" ref={scrollRef} onScroll={onScroll}>
        <div className="chat-frame">
          <div className="chat-thread">
            {items.map((item, index) =>
              item.role === 'user' ? <UserMessage key={item.id} item={item} pending={isFadedUser(items, index)} /> : <AssistantMessage key={item.id} item={item} />,
            )}
          </div>
        </div>
      </div>
      <div className="chat-gutter">
        <div className="chat-frame">
        <div className="chat-dock">
        <form className="chat-composer" onSubmit={onSubmit}>
          <textarea
            value={text}
            rows={3}
            placeholder={items.length > 0 ? 'Continue a conversa' : 'Pergunte ou peça uma tarefa'}
            aria-label="Mensagem"
            onChange={(event) => setText(event.target.value)}
            onKeyDown={onKeyDown}
          />
          <div className="chat-composer-bar">
            <div className="chat-composer-tools">
              <button type="button" className="chat-attach" aria-label="Anexar arquivo" onClick={() => fileRef.current?.click()}>
                <PaperclipIcon />
              </button>
              <input
                ref={fileRef}
                className="chat-file-input"
                type="file"
                tabIndex={-1}
                onChange={(event) => setFile(event.target.files?.[0] ?? null)}
              />
              {file ? (
                <span className="chat-file" title={file.name}>
                  {file.name}
                </span>
              ) : null}
              <MenuSelect className="chat-mode" clearable={false} label="Modo" value={mode} options={MODES} onChange={changeMode} />
            </div>
            <div className="chat-composer-tools">
              <MenuSelect
                className="chat-model"
                clearable={false}
                label="Modelo"
                placeholder="Modelo"
                loading={assistants.loading && !assistants.data}
                value={model}
                options={modelOptions}
                onChange={changeModel}
              />
              {running ? (
                <button type="submit" className="chat-send chat-stop" aria-label="Parar">
                  <StopIcon />
                </button>
              ) : (
                <button type="submit" className="chat-send" aria-label="Enviar" disabled={!canSend}>
                  <ArrowUpIcon />
                </button>
              )}
            </div>
          </div>
        </form>
        {error ? <p className="chat-error">{error}</p> : null}
        </div>
        </div>
      </div>
    </div>
  );
}

function ImportChatDialog({ projectId, onClose, onPick }: { projectId: string; onClose: () => void; onPick: (task: Task) => void }) {
  const tasks = useAsync(() => call('tasks.list', { projectId }), [projectId]);
  const columns = useAsync(() => call('columns.list', { projectId }), [projectId]);
  const openTaskIds = useOpenChatTaskIds(projectId);
  const chats = (tasks.data ?? []).filter((task) => task.executionKind === 'chat');
  const columnById = new Map((columns.data ?? []).map((column) => [column.id, column]));
  const open = new Set(openTaskIds);
  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="confirm-backdrop" onMouseDown={onClose}>
      <div className="form-dialog chat-import-dialog" role="dialog" aria-modal="true" aria-labelledby="chat-import-title" onMouseDown={(event) => event.stopPropagation()}>
        <div className="form-dialog-head">
          <h2 id="chat-import-title">Importar tarefa</h2>
          <button type="button" className="confirm-close" aria-label="Fechar" onClick={onClose}>
            <CloseIcon />
          </button>
        </div>
        <div className="form-dialog-body">
          <ErrorBanner message={tasks.error ?? columns.error} />
          {tasks.loading && !tasks.data ? <Loading /> : null}
          {tasks.data ? (
            <table className="table import-table chat-import-table">
              <thead>
                <tr>
                  <th>Título</th>
                  <th className="col-column">Status</th>
                </tr>
              </thead>
              <tbody>
                {chats.length === 0 ? (
                  <tr>
                    <td className="muted" colSpan={2}>
                      Nenhuma tarefa de chat
                    </td>
                  </tr>
                ) : (
                  chats.map((task) => {
                    const column = columnById.get(task.columnId ?? '');
                    const opened = open.has(task.id);
                    return (
                      <tr key={task.id} className={opened ? 'is-open' : 'is-pick'} aria-disabled={opened || undefined} onClick={opened ? undefined : () => onPick(task)}>
                        <td className="ellipsis">{task.title}</td>
                        <td>
                          {column ? (
                            <span className="column-badge" style={{ color: column.color }}>
                              {column.name}
                            </span>
                          ) : (
                            <span className="muted">—</span>
                          )}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          ) : null}
        </div>
      </div>
    </div>
  );
}

function isFadedUser(items: readonly ChatItem[], index: number): boolean {
  const next = items[index + 1];
  return next?.role === 'assistant' && next.status === 'cancelled';
}

function UserMessage({ item, pending }: { item: UserChatItem; pending: boolean }) {
  return (
    <div className={`chat-user${pending ? ' is-pending' : ''}`}>
      {item.attachmentName ? (
        <span className="chat-user-file">
          <PaperclipIcon />
          {item.attachmentName}
        </span>
      ) : null}
      <div className="chat-user-bubble">{item.text}</div>
    </div>
  );
}

function ActivityWord({ words }: { words: readonly string[] }) {
  const [index, setIndex] = useState(0);
  useEffect(() => {
    let timer = 0;
    const tick = () => {
      setIndex((current) => (current + 1) % words.length);
      timer = window.setTimeout(tick, Math.random() < 0.5 ? 2000 : 3000);
    };
    timer = window.setTimeout(tick, Math.random() < 0.5 ? 2000 : 3000);
    return () => window.clearTimeout(timer);
  }, [words]);
  return words[index] ?? words[0];
}

function AssistantMessage({ item }: { item: AssistantChatItem }) {
  const lastPart = item.parts[item.parts.length - 1];
  const thinking = item.status === 'running' && !(lastPart?.type === 'tool' && lastPart.status === 'running');
  return (
    <div className="chat-assistant">
      {item.parts.map((part, index) => (
        <AssistantPart key={index} part={part} />
      ))}
      {thinking ? (
        <p className="chat-thinking">
          <ThinkingIcon />
          <ActivityWord key={item.parts.length === 0 ? 'thinking' : 'working'} words={item.parts.length === 0 ? THINKING_WORDS : WORKING_WORDS} />
        </p>
      ) : null}
      {item.status === 'error' && item.error ? <div className="chat-failure">{item.error}</div> : null}
      {item.status !== 'running' ? (
        <p className="chat-meta">
          {item.label}
          {item.durationMs !== null ? ` · ${formatDuration(item.durationMs)}` : ''}
          {item.status === 'cancelled' ? ' · Interrompido' : ''}
        </p>
      ) : null}
    </div>
  );
}

function AssistantPart({ part }: { part: ChatPart }) {
  switch (part.type) {
    case 'text':
      return <Markdown text={part.text} />;
    case 'reasoning':
      return (
        <details className="chat-reasoning">
          <summary>
            <ChevronIcon />
            Pensamento
          </summary>
          <div className="chat-reasoning-text">{part.text}</div>
        </details>
      );
    case 'tool': {
      const head = (
        <>
          <ToolStatus status={part.status} />
          <span className="chat-step-verb">{toolVerb(part.tool, part.status)}</span>
          {part.summary ? <code className="chat-step-target">{part.summary}</code> : null}
        </>
      );
      if (!part.output.trim()) return <div className="chat-step">{head}</div>;
      return (
        <details className="chat-step chat-step-expandable">
          <summary>
            {head}
            <ChevronIcon />
          </summary>
          <pre className="chat-step-output">{part.output}</pre>
        </details>
      );
    }
    case 'file':
      return (
        <div className="chat-step">
          <FileIcon />
          <span className="chat-step-verb">{fileVerb(part.change)}</span>
          <code className="chat-step-target">{part.path}</code>
        </div>
      );
    case 'notice':
      return <p className="chat-notice">{part.text}</p>;
    case 'error':
      return <div className="chat-failure">{part.text}</div>;
  }
}

function toolVerb(tool: string, status: ChatToolStatus): string {
  const running = status === 'running';
  const name = tool.toLowerCase();
  if (name === 'shell' || name === 'bash' || name.includes('shell') || name.includes('command')) return running ? 'Executando' : 'Executou';
  if (name === 'read' || name.includes('read_file') || name === 'read_many_files') return running ? 'Lendo' : 'Leu';
  if (['edit', 'write', 'multiedit', 'replace', 'write_file'].includes(name)) return running ? 'Editando' : 'Editou';
  if (name === 'web_search' || name === 'websearch' || name === 'google_web_search') return running ? 'Pesquisando na web' : 'Pesquisou na web';
  if (['grep', 'glob', 'search_file_content', 'list_directory', 'ls'].includes(name)) return running ? 'Pesquisando' : 'Pesquisou';
  if (name === 'webfetch' || name === 'web_fetch') return running ? 'Abrindo' : 'Abriu';
  return tool;
}

function fileVerb(change: string): string {
  const kind = change.toLowerCase();
  if (kind === 'add' || kind === 'create' || kind === 'write') return 'Criou';
  if (kind === 'delete' || kind === 'remove') return 'Excluiu';
  return 'Editou';
}

function formatDuration(ms: number): string {
  const seconds = Math.max(1, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  return `${Math.floor(seconds / 60)}min ${seconds % 60}s`;
}

function ToolStatus({ status }: { status: ChatToolStatus }) {
  if (status === 'running') return <span className="chat-spinner" aria-label="Em andamento" />;
  if (status === 'error') {
    return (
      <svg className="chat-step-icon chat-step-icon-error" viewBox="0 0 16 16" width="14" height="14" aria-label="Falhou">
        <path d="m5 5 6 6M11 5l-6 6" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
      </svg>
    );
  }
  return (
    <svg className="chat-step-icon" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
      <path d="M3 4.5h10M3 8h10M3 11.5h6" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
    </svg>
  );
}

function FileIcon() {
  return (
    <svg className="chat-step-icon" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
      <path d="M4 1.8h5l3 3v9.4H4z M9 1.8v3h3" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinejoin="round" />
    </svg>
  );
}

function ThinkingIcon() {
  return (
    <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
      <path
        d="M5.2 12.2h5.8a2.35 2.35 0 0 0 .35-4.68 3 3 0 0 0-5.75-.55 2 2 0 0 0-.4 5.23z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function ChevronIcon() {
  return (
    <svg className="chat-chevron" viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">
      <path d="m6 4 4 4-4 4" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function CloseIcon() {
  return (
    <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
      <path d="M4.5 4.5l7 7M11.5 4.5l-7 7" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}

function PlusIcon() {
  return (
    <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
      <path d="M8 3.5v9M3.5 8h9" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}

function SplitIcon() {
  return (
    <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
      <rect x="2" y="3" width="5" height="10" rx="1" fill="none" stroke="currentColor" strokeWidth="1.4" />
      <rect x="9" y="3" width="5" height="10" rx="1" fill="none" stroke="currentColor" strokeWidth="1.4" />
    </svg>
  );
}

function StopIcon() {
  return (
    <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">
      <rect x="3.5" y="3.5" width="9" height="9" rx="1.5" fill="currentColor" />
    </svg>
  );
}

function PaperclipIcon() {
  return (
    <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
      <path d="M6.2 8.6 10 4.8a2.1 2.1 0 0 1 3 3L8.2 12.6a3.2 3.2 0 0 1-4.5-4.5l4.6-4.6" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function ArrowUpIcon() {
  return (
    <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
      <path d="M8 12.6V3.6M4.4 7.1 8 3.6l3.6 3.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
