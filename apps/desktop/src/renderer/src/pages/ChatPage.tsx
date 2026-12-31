import { useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { chatTaskTitle, type ChatMode, type ChatThreadSummary, type ChatToolStatus, type Task, type TaskSource } from '@bonsai-agent-studio/contracts';
import { call, errorMessage } from '../api';
import { useApp } from '../app-context';
import {
  attachChatToTask,
  closeChatTab,
  createChatTab,
  failTurn,
  hydrateChat,
  loadChatTabs,
  moveChatTab,
  openChatForTask,
  openChatThread,
  rememberChat,
  renameChatThread,
  selectChatTab,
  setChatTitle,
  startTurn,
  useChatConversation,
  useChatTabs,
  useOpenChatTaskIds,
  type AssistantChatItem,
  type ChatItem,
  type ChatPart,
  type UserChatItem,
} from '../chat-store';
import { Markdown, visibleProjectText } from '../components/Markdown';
import { AzureDevOpsIcon, HouseIcon, JiraIcon, LinearIcon, PencilIcon, TrashIcon } from '../icons';
import { useAsync } from '../hooks';
import { accountChoices, adapterModelChoices, AUTO_MODEL_ID } from '../model-options';
import { ErrorBanner, Loading, MenuOptionList, MenuSelect, confirmAction, formatRelative } from '../ui';

const MODES: { id: ChatMode; label: string; description: string; group: string }[] = [
  { id: 'agente', label: 'Agente', description: 'Planeje, execute e construa qualquer coisa', group: 'Modo' },
  { id: 'plano', label: 'Plano', description: 'Crie planos detalhados para realizar tarefas', group: 'Modo' },
  { id: 'perguntar', label: 'Perguntar', description: 'Pergunte sobre o projeto', group: 'Modo' },
];
const ATTACHMENT_LIMIT = 500_000;
const ATTACHMENT_COUNT = 3;
const THINKING_WORDS = ['Pensando', 'Analisando', 'Refletindo', 'Raciocinando', 'Avaliando', 'Elaborando', 'Considerando', 'Interpretando'] as const;
const WORKING_WORDS = ['Trabalhando', 'Escrevendo', 'Organizando', 'Revisando', 'Avançando', 'Continuando', 'Preparando', 'Montando'] as const;

function TabDrop({ onDrop }: { onDrop(): void }) {
  return (
    <div
      className="chat-tab-mark"
      aria-hidden="true"
      onDragOver={(event) => event.preventDefault()}
      onDrop={(event) => {
        event.preventDefault();
        event.stopPropagation();
        onDrop();
      }}
    />
  );
}

export function ChatPage() {
  const { currentProject } = useApp();
  const projectId = currentProject?.id ?? null;
  const { tabs, activeId } = useChatTabs(projectId);
  const [importOpen, setImportOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyVersion, setHistoryVersion] = useState(0);
  const menuRef = useRef<HTMLDivElement>(null);
  const [closeError, setCloseError] = useState<string | null>(null);
  const [slot, setSlot] = useState<string | null>(null);
  const dragId = useRef<string | null>(null);
  const slotRef = useRef<string | null>(null);
  useEffect(() => {
    setImportOpen(false);
    setMenuOpen(false);
  }, [projectId]);
  useEffect(() => {
    if (!menuOpen) return;
    const close = (event: MouseEvent) => {
      if (menuRef.current?.contains(event.target as Node)) return;
      setMenuOpen(false);
    };
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') setMenuOpen(false);
    };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', onKey);
    };
  }, [menuOpen]);
  useEffect(() => {
    if (projectId) void loadChatTabs(projectId);
  }, [projectId]);
  const openNew = () => {
    if (!projectId) return;
    createChatTab(projectId, 'Novo chat');
  };
  const activeChatId = tabs.find((tab) => tab.paneId === activeId)?.chatId ?? null;
  const createTask = async () => {
    if (!activeId || !activeChatId) return;
    setCloseError(null);
    try {
      const created = await call('chat.createTask', { chatId: activeChatId });
      attachChatToTask(activeId, created.taskId, created.title);
    } catch (err) {
      setCloseError(errorMessage(err));
    }
  };
  const closeTab = async (paneId: string) => {
    if (!projectId) return;
    const chatId = tabs.find((item) => item.paneId === paneId)?.chatId ?? null;
    setCloseError(null);
    if (chatId) {
      try {
        await call('chat.setOpen', { chatId, open: false });
      } catch (err) {
        setCloseError(errorMessage(err));
        return;
      }
    }
    closeChatTab(projectId, paneId);
  };
  const reopenThread = async (thread: ChatThreadSummary) => {
    if (!projectId) return;
    setCloseError(null);
    try {
      if (!thread.open) await call('chat.setOpen', { chatId: thread.id, open: true });
      openChatThread(projectId, thread.id, thread.title);
    } catch (err) {
      setCloseError(errorMessage(err));
    }
  };
  const deleteThread = async (thread: ChatThreadSummary) => {
    if (!projectId) return;
    const ok = await confirmAction(`Excluir a conversa “${thread.title}”? Ela não poderá ser recuperada.`, { title: 'Excluir conversa', confirmLabel: 'Excluir' });
    if (!ok) return;
    setCloseError(null);
    try {
      await call('chat.delete', { chatId: thread.id });
      const pane = tabs.find((tab) => tab.chatId === thread.id);
      if (pane) closeChatTab(projectId, pane.paneId);
      setHistoryVersion((current) => current + 1);
    } catch (err) {
      setCloseError(errorMessage(err));
    }
  };
  const markSlot = (next: string | null) => {
    if (slotRef.current === next) return;
    slotRef.current = next;
    setSlot(next);
  };
  const dropTab = () => {
    const source = dragId.current;
    const beforeId = slotRef.current;
    dragId.current = null;
    markSlot(null);
    if (!projectId || !source || beforeId === null) return;
    moveChatTab(projectId, source, beforeId === '' ? null : beforeId);
  };
  const slotAt = (overId: string, clientX: number, rect: DOMRect): string | null => {
    const source = dragId.current;
    if (!source) return null;
    const index = tabs.findIndex((item) => item.paneId === overId);
    const sourceIndex = tabs.findIndex((item) => item.paneId === source);
    if (index < 0 || sourceIndex < 0) return null;
    const insertAt = clientX > rect.left + rect.width / 2 ? index + 1 : index;
    if (insertAt === sourceIndex || insertAt === sourceIndex + 1) return null;
    return tabs[insertAt]?.paneId ?? '';
  };
  return (
    <div className="chat-page">
      {projectId ? (
        <div className="chat-tabbar">
          <div
            className="chat-tabs"
            role="tablist"
            aria-label="Conversas"
            onDragOver={(event) => {
              if (event.target !== event.currentTarget) return;
              event.preventDefault();
              const source = dragId.current;
              const sourceIndex = tabs.findIndex((item) => item.paneId === source);
              markSlot(source && sourceIndex !== tabs.length - 1 ? '' : null);
            }}
            onDragLeave={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget as Node | null)) markSlot(null);
            }}
            onDrop={(event) => {
              event.preventDefault();
              dropTab();
            }}>
            {tabs.map((tab) => (
              <span key={tab.paneId} className="chat-tab-slot">
                {slot === tab.paneId ? <TabDrop onDrop={dropTab} /> : null}
                <div
                  className={tab.paneId === activeId ? 'chat-tab on' : 'chat-tab'}
                  draggable
                  onDragStart={(event) => {
                    dragId.current = tab.paneId;
                    event.dataTransfer.effectAllowed = 'move';
                    event.dataTransfer.setData('text/plain', tab.paneId);
                  }}
                  onDragEnd={() => {
                    dragId.current = null;
                    markSlot(null);
                  }}
                  onDragOver={(event) => {
                    event.preventDefault();
                    event.dataTransfer.dropEffect = 'move';
                    markSlot(slotAt(tab.paneId, event.clientX, event.currentTarget.getBoundingClientRect()));
                  }}
                  onDrop={(event) => {
                    event.preventDefault();
                    dropTab();
                  }}>
                  <button type="button" role="tab" aria-selected={tab.paneId === activeId} title={tab.title} onClick={() => selectChatTab(projectId, tab.paneId)}>
                    <span>{tab.title}</span>
                  </button>
                  <button type="button" className="chat-tab-close" aria-label={`Fechar ${tab.title}`} title="Fechar" onClick={() => void closeTab(tab.paneId)}>
                    <CloseIcon />
                  </button>
                </div>
              </span>
            ))}
            {slot === '' ? <TabDrop onDrop={dropTab} /> : null}
          </div>
          <button type="button" className="btn chat-icon-btn" aria-label="Nova conversa" title="Nova conversa" onClick={openNew}>
            <PlusIcon />
          </button>
          <div className="task-add-menu" ref={menuRef}>
            <button
              type="button"
              className="btn chat-icon-btn"
              aria-label="Mais opções"
              title="Mais opções"
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              onClick={() => setMenuOpen((current) => !current)}>
              <DotsIcon />
            </button>
            {menuOpen ? (
              <ul className="workspace-corner-menu menu-select-menu" role="menu" aria-label="Mais opções">
                <MenuOptionList
                  optionRole="menuitem"
                  options={[
                    {
                      id: 'create',
                      label: 'Criar tarefa com essa conversa',
                      icon: <TaskIcon />,
                      disabled: !activeChatId,
                      title: activeChatId ? undefined : 'Esta conversa já tem tarefa ou ainda não foi iniciada',
                    },
                    { id: 'import', label: 'Importar tarefa', icon: <ClockIcon /> },
                  ]}
                  onPick={(id) => {
                    setMenuOpen(false);
                    if (id === 'create') void createTask();
                    else setImportOpen(true);
                  }}
                />
              </ul>
            ) : null}
          </div>
          <button
            type="button"
            className={historyOpen ? 'btn chat-icon-btn on' : 'btn chat-icon-btn'}
            aria-label="Histórico de chats"
            title="Histórico de chats"
            aria-pressed={historyOpen}
            onClick={() => setHistoryOpen((current) => !current)}>
            <PanelRightIcon />
          </button>
        </div>
      ) : null}
      {closeError ? <ErrorBanner message={closeError} /> : null}
      <div className="chat-body">
        <div className="chat-stage">{projectId && activeId ? <ChatPane key={activeId} projectId={projectId} paneId={activeId} /> : null}</div>
        {historyOpen && projectId ? (
          <ChatHistoryPanel
            projectId={projectId}
            version={historyVersion}
            tabsKey={tabs.map((tab) => `${tab.chatId ?? ''}:${tab.title}`).join('|')}
            activeChatId={activeChatId}
            onPick={(thread) => void reopenThread(thread)}
            onDelete={(thread) => void deleteThread(thread)}
          />
        ) : null}
      </div>
      {importOpen && projectId ? (
        <ImportChatDialog
          projectId={projectId}
          onClose={() => setImportOpen(false)}
          onPick={(task) => {
            const existing = tabs.find((tab) => tab.taskId === task.id);
            if (existing) selectChatTab(projectId, existing.paneId);
            else {
              const paneId = createChatTab(projectId, task.title);
              openChatForTask(paneId, task.id, task.title);
            }
            setImportOpen(false);
          }}
        />
      ) : null}
    </div>
  );
}

export function ChatPane({
  projectId,
  paneId,
  usage = 'chat',
  taskId,
  taskTitle,
}: {
  projectId: string | null;
  paneId: string | null;
  /** `task` esconde o cabeçalho. A conversa da página de chat passa a ser esta tarefa. */
  usage?: 'chat' | 'task';
  taskId?: string;
  taskTitle?: string;
}) {
  const { projects } = useApp();
  const projectPath = projects.find((project) => project.id === projectId)?.path ?? null;
  const conversation = useChatConversation(paneId);
  const items = conversation.items;
  const fileRef = useRef<HTMLInputElement>(null);
  const modelTouched = useRef(false);
  const preferAdapter = useRef<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const stickRef = useRef(true);
  const assistants = useAsync(() => call('adapters.status', {}), []);
  const accounts = useAsync(() => call('accounts.list', {}), []);
  const [text, setText] = useState('');
  const [mode, setMode] = useState<ChatMode>('agente');
  const [accountId, setAccountId] = useState('');
  const [model, setModel] = useState('');
  const [selectionReady, setSelectionReady] = useState(false);
  const [files, setFiles] = useState<File[]>([]);
  const [error, setError] = useState<string | null>(null);
  const accountOptions = useMemo(() => accountChoices(assistants.data, accounts.data), [accounts.data, assistants.data]);
  const selectedAccount = accounts.data?.find((item) => item.id === accountId);
  const modelOptions = useMemo(() => adapterModelChoices(assistants.data, selectedAccount?.adapterId), [assistants.data, selectedAccount?.adapterId]);
  const taskUse = usage === 'task';
  const last = items[items.length - 1];
  const running = last?.role === 'assistant' && last.status === 'running';
  const listsReady = Boolean(assistants.data && accounts.data);
  const canSend =
    !running &&
    projectId !== null &&
    text.trim().length > 0 &&
    accountOptions.some((option) => option.id === accountId && !option.disabled) &&
    modelOptions.some((option) => option.id === model && !option.disabled);

  useEffect(() => {
    if (!accounts.data || !assistants.data) return;
    if (accountId && !accountOptions.some((option) => option.id === accountId)) setAccountId('');
  }, [accountId, accountOptions, accounts.data, assistants.data]);

  useEffect(() => {
    if (!assistants.data || !selectedAccount || modelOptions.length === 0) return;
    if (!model || !modelOptions.some((option) => option.id === model && !option.disabled)) setModel(AUTO_MODEL_ID);
  }, [assistants.data, model, modelOptions, selectedAccount]);

  useEffect(() => {
    if (!selectionReady || accountId || modelTouched.current || !accounts.data) return;
    const enabled = accountOptions.filter((option) => !option.disabled);
    const preferred = preferAdapter.current;
    const match = preferred ? enabled.find((option) => accounts.data?.find((account) => account.id === option.id)?.adapterId === preferred) : undefined;
    const first = match ?? enabled[0];
    if (first) setAccountId(first.id);
  }, [accountId, accountOptions, accounts.data, selectionReady]);

  useEffect(() => {
    if (!taskUse || !projectId || !taskId) return;
    openChatForTask(projectId, taskId, taskTitle ?? '');
  }, [taskUse, projectId, taskId, taskTitle]);

  useEffect(() => {
    if (!projectId || !paneId) return;
    if (taskUse) {
      if (!taskId || conversation.taskId !== taskId) return;
    } else if (paneId !== projectId && !conversation.taskId && !conversation.chatId) {
      setSelectionReady(true);
      return;
    }
    let cancelled = false;
    const savedTaskId = conversation.taskId;
    const savedChatId = conversation.chatId;
    modelTouched.current = false;
    void call('chat.get', { projectId, taskId: savedTaskId, chatId: savedChatId })
      .then((saved) => {
        if (cancelled || modelTouched.current) return;
        const applied = saved ? hydrateChat(paneId, saved) : false;
        if (saved && (applied || savedTaskId || savedChatId)) {
          if (saved.model) setModel(saved.model);
          if (saved.accountId) setAccountId(saved.accountId);
          else preferAdapter.current = saved.adapterId || null;
        }
        setSelectionReady(true);
      })
      .catch(() => {
        if (!cancelled) setSelectionReady(true);
      });
    return () => {
      cancelled = true;
    };
  }, [paneId, projectId, conversation.taskId, conversation.chatId, taskUse, taskId]);

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (el && stickRef.current) el.scrollTop = el.scrollHeight;
  }, [items]);

  const rememberSelection = (nextAccountId: string, nextModel: string) => {
    const account = accounts.data?.find((item) => item.id === nextAccountId);
    if (!projectId || !paneId || !conversation.taskId || !account) return;
    void call('tasks.setChatModel', { id: conversation.taskId, adapterId: account.adapterId, model: nextModel, accountId: account.id }).catch((err) => setError(errorMessage(err)));
  };

  const send = async () => {
    if (!canSend || !projectId || !paneId || !selectedAccount) return;
    const option = modelOptions.find((item) => item.id === model);
    const adapterId = selectedAccount.adapterId;
    const modelId = model;
    const attachments: { name: string; content: string }[] = [];
    for (const file of files) {
      if (file.size > ATTACHMENT_LIMIT) {
        setError(`“${file.name}” passa de 500 KB.`);
        return;
      }
      try {
        attachments.push({ name: file.name, content: await file.text() });
      } catch (err) {
        setError(`Não foi possível ler “${file.name}”: ${errorMessage(err)}`);
        return;
      }
    }
    const message = text.trim();
    const taskId = conversation.taskId;
    const chatId = conversation.chatId;
    const hadTitle = conversation.title !== null;
    const turnId = crypto.randomUUID();
    const user: UserChatItem = { role: 'user', id: crypto.randomUUID(), text: message, attachmentNames: attachments.map((file) => file.name) };
    const assistant: AssistantChatItem = {
      role: 'assistant',
      id: turnId,
      label: `${assistants.data?.find((item) => item.adapterId === adapterId)?.displayName ?? adapterId} · ${selectedAccount.name} · ${option?.label ?? modelId}`,
      parts: [],
      status: 'running',
      error: null,
      durationMs: null,
    };
    setError(null);
    setText('');
    setFiles([]);
    if (fileRef.current) fileRef.current.value = '';
    stickRef.current = true;
    if (!hadTitle) setChatTitle(paneId, chatTaskTitle(message));
    startTurn(paneId, user, assistant);
    try {
      const sent = await call('chat.send', { turnId, projectId, adapterId, model: modelId, mode, message, attachments, taskId, chatId, accountId: selectedAccount.id });
      rememberChat(paneId, { taskId: sent.taskId, chatId: sent.chatId, createdTask: sent.createdTask }, sent.title);
    } catch (err) {
      if (!hadTitle) setChatTitle(paneId, null);
      failTurn(paneId, turnId, errorMessage(err));
    }
  };

  const changeMode = (id: string) => {
    const found = MODES.find((item) => item.id === id);
    if (found) setMode(found.id);
  };

  const changeAccount = (next: string) => {
    modelTouched.current = true;
    const previous = accounts.data?.find((item) => item.id === accountId);
    const account = accounts.data?.find((item) => item.id === next);
    setAccountId(next);
    const adapterId = previous?.adapterId ?? preferAdapter.current;
    const sameAssistant = Boolean(account && adapterId && account.adapterId === adapterId);
    const nextModel = sameAssistant && model ? model : AUTO_MODEL_ID;
    if (nextModel !== model) setModel(nextModel);
    rememberSelection(next, nextModel);
  };

  const changeModel = (next: string) => {
    modelTouched.current = true;
    setModel(next);
    rememberSelection(accountId, next);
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

  return (
    <div className={`chat-pane${taskUse ? ' is-task' : ''}`}>
      <div className="chat-scroll" ref={scrollRef} onScroll={onScroll}>
        <div className="chat-frame">
          <div className="chat-thread">
            {items.map((item, index) => (item.role === 'user' ? <UserMessage key={item.id} item={item} pending={isFadedUser(items, index)} /> : <AssistantMessage key={item.id} item={item} projectPath={projectPath} />))}
          </div>
        </div>
      </div>
      <div className="chat-gutter">
        <div className="chat-frame">
          <div className="chat-dock">
            <form className="chat-composer" onSubmit={onSubmit}>
              {files.length > 0 ? (
                <div className="chat-file-badges">
                  {files.map((file, index) => (
                    <span className="chat-file-badge" key={`${file.name}-${file.lastModified}-${index}`} title={file.name}>
                      <FileBadgeIcon />
                      <span className="chat-file-badge-name">{file.name}</span>
                      <button type="button" aria-label={`Remover ${file.name}`} onClick={() => setFiles((current) => current.filter((_, item) => item !== index))}>
                        <CloseIcon />
                      </button>
                    </span>
                  ))}
                </div>
              ) : null}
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
                  <button
                    type="button"
                    className="chat-attach"
                    aria-label="Anexar arquivo"
                    title={files.length >= ATTACHMENT_COUNT ? 'Até 3 arquivos' : 'Anexar arquivo'}
                    disabled={files.length >= ATTACHMENT_COUNT}
                    onClick={() => fileRef.current?.click()}
                  >
                    <PaperclipIcon />
                  </button>
                  <input ref={fileRef} className="chat-file-input" type="file" multiple tabIndex={-1} onChange={(event) => addFiles(event.target.files, files, setFiles, setError, fileRef.current)} />
                  <MenuSelect className="chat-mode" clearable={false} label="Modo" value={mode} options={MODES} onChange={changeMode} />
                </div>
                <div className="chat-composer-tools">
                  <MenuSelect
                    className="chat-account"
                    clearable={false}
                    label="Conta"
                    placeholder="Conta"
                    loading={!listsReady && (assistants.loading || accounts.loading)}
                    value={accountId}
                    options={accountOptions}
                    onChange={changeAccount}
                  />
                  <MenuSelect
                    className="chat-model"
                    clearable={false}
                    label="Modelo"
                    placeholder="Modelo"
                    disabled={!selectedAccount}
                    loading={!listsReady && (assistants.loading || accounts.loading)}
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

function taskDisplayId(task: Task): string | null {
  const raw = task.source === 'local' ? (task.localNumber == null ? null : String(task.localNumber)) : task.externalKey;
  if (!raw) return null;
  return raw.startsWith('#') ? raw : `#${raw}`;
}

function TaskOrigin({ task }: { task: Task }) {
  const label = task.source === 'local' ? 'Local' : task.source === 'azure_devops' ? 'Azure DevOps' : task.source === 'linear' ? 'Linear' : 'Jira';
  return (
    <span className="chat-import-id" title={label}>
      <SourceIcon source={task.source} />
      <span className="chat-import-id-text">{taskDisplayId(task) ?? '—'}</span>
    </span>
  );
}

function SourceIcon({ source }: { source: TaskSource }) {
  if (source === 'local') return <HouseIcon />;
  if (source === 'azure_devops') return <AzureDevOpsIcon className="source-azure" />;
  if (source === 'linear') return <LinearIcon />;
  return <JiraIcon />;
}

function ImportChatDialog({ projectId, onClose, onPick }: { projectId: string; onClose: () => void; onPick: (task: Task) => void }) {
  const tasks = useAsync(() => call('tasks.list', { projectId }), [projectId]);
  const columns = useAsync(() => call('columns.list', { projectId }), [projectId]);
  const openTaskIds = useOpenChatTaskIds(projectId);
  const [query, setQuery] = useState('');
  const needle = query.trim().toLocaleLowerCase('pt-BR').replace(/^#/, '');
  const listed = (tasks.data ?? []).filter((task) => {
    if (!needle) return true;
    const id = task.source === 'local' ? String(task.localNumber ?? '') : (task.externalKey ?? '');
    return task.title.toLocaleLowerCase('pt-BR').includes(needle) || task.description.toLocaleLowerCase('pt-BR').includes(needle) || id.toLocaleLowerCase('pt-BR').includes(needle);
  });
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
          <label className="chat-import-search">
            <SearchIcon />
            <input value={query} placeholder="Digite para pesquisar..." aria-label="Pesquisar tarefas" onChange={(event) => setQuery(event.target.value)} />
            {query ? (
              <button
                type="button"
                className="chat-import-clear"
                aria-label="Limpar"
                title="Limpar"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => setQuery('')}
              >
                <CloseIcon />
              </button>
            ) : null}
          </label>
          {tasks.loading && !tasks.data ? <Loading /> : null}
          {tasks.data ? (
            <table className="table import-table chat-import-table">
              <thead>
                <tr>
                  <th className="col-id">Id</th>
                  <th>Título</th>
                  <th className="col-column">Status</th>
                </tr>
              </thead>
              <tbody>
                {listed.length === 0 ? (
                  <tr>
                    <td className="muted" colSpan={3}>
                      {needle ? 'Nenhuma tarefa encontrada' : 'Nenhuma tarefa'}
                    </td>
                  </tr>
                ) : (
                  listed.map((task) => {
                    const column = columnById.get(task.columnId ?? '');
                    const opened = open.has(task.id);
                    return (
                      <tr key={task.id} className={opened ? 'is-open' : 'is-pick'} aria-disabled={opened || undefined} onClick={opened ? undefined : () => onPick(task)}>
                        <td className="col-id">
                          <TaskOrigin task={task} />
                        </td>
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

function addFiles(list: FileList | null, current: File[], setFiles: (files: File[]) => void, setError: (message: string | null) => void, input: HTMLInputElement | null) {
  const picked = list ? [...list] : [];
  if (input) input.value = '';
  if (picked.length === 0) return;
  const next = [...current];
  const oversized: string[] = [];
  let overflow = false;
  for (const file of picked) {
    if (file.size > ATTACHMENT_LIMIT) {
      oversized.push(file.name);
      continue;
    }
    if (next.length >= ATTACHMENT_COUNT) {
      overflow = true;
      break;
    }
    next.push(file);
  }
  setFiles(next);
  if (oversized.length > 0) setError(oversized.length === 1 ? `“${oversized[0]}” passa de 500 KB.` : 'Cada arquivo pode ter no máximo 500 KB.');
  else if (overflow) setError('Dá para anexar até 3 arquivos.');
  else setError(null);
}

function UserMessage({ item, pending }: { item: UserChatItem; pending: boolean }) {
  return (
    <div className={`chat-user${pending ? ' is-pending' : ''}`}>
      {item.attachmentNames.length > 0 ? (
        <div className="chat-file-badges">
          {item.attachmentNames.map((name, index) => (
            <span className="chat-file-badge" key={`${name}-${index}`} title={name}>
              <FileBadgeIcon />
              <span className="chat-file-badge-name">{name}</span>
            </span>
          ))}
        </div>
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

function AssistantMessage({ item, projectPath }: { item: AssistantChatItem; projectPath: string | null }) {
  const lastPart = item.parts[item.parts.length - 1];
  const thinking = item.status === 'running' && !(lastPart?.type === 'tool' && lastPart.status === 'running');
  return (
    <div className="chat-assistant">
      {groupChatParts(visibleChatParts(item.parts)).map((block, index) =>
        Array.isArray(block) ? <ExploreGroup key={index} steps={block} projectPath={projectPath} /> : <AssistantPart key={index} part={block} projectPath={projectPath} />,
      )}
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

function AssistantPart({ part, projectPath }: { part: ChatPart; projectPath: string | null }) {
  switch (part.type) {
    case 'text':
      return <Markdown text={part.text} projectPath={projectPath} />;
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
      if (isShellTool(part.tool)) {
        if (part.status !== 'running') return null;
        return (
          <div className="chat-step">
            <ToolStatus status={part.status} />
            <span className="chat-step-verb">Executando...</span>
          </div>
        );
      }
      if (isEditTool(part.tool)) {
        if (part.status === 'running') {
          return (
            <div className="chat-step">
              <ToolStatus status={part.status} />
              <span className="chat-step-verb">Editando...</span>
            </div>
          );
        }
        const target = part.summary ? visibleProjectText(part.summary, projectPath) : null;
        return (
          <div className="chat-step">
            <FileIcon />
            <span className="chat-step-verb">Editou</span>
            {target ? <code className="chat-step-target">{target}</code> : null}
          </div>
        );
      }
      const target = part.summary ? visibleProjectText(part.summary, projectPath) : null;
      return (
        <div className="chat-step">
          <ToolStatus status={part.status} />
          <span className="chat-step-verb">{toolVerb(part.tool, part.status)}</span>
          {target ? <code className="chat-step-target">{target}</code> : null}
        </div>
      );
    }
    case 'file': {
      const target = visibleProjectText(part.path, projectPath);
      return (
        <div className="chat-step">
          <FileIcon />
          <span className="chat-step-verb">{fileVerb(part.change)}</span>
          {target ? <code className="chat-step-target">{target}</code> : null}
        </div>
      );
    }
    case 'notice':
      return <p className="chat-notice">{part.text}</p>;
    case 'error':
      return <div className="chat-failure">{part.text}</div>;
  }
}

type ToolPart = Extract<ChatPart, { type: 'tool' }>;

/** Leitura, busca e consulta: passos que só exploram, sem alterar nada nem executar comando. */
function isExploreTool(part: ChatPart): part is ToolPart {
  return part.type === 'tool' && !isShellTool(part.tool) && !isEditTool(part.tool);
}

/** Passos de exploração seguidos (2 ou mais) viram um grupo. O resto segue como está. */
function groupChatParts(parts: readonly ChatPart[]): (ChatPart | ToolPart[])[] {
  const blocks: (ChatPart | ToolPart[])[] = [];
  let run: ToolPart[] = [];
  const flush = () => {
    if (run.length === 1) blocks.push(run[0]!);
    else if (run.length > 1) blocks.push(run);
    run = [];
  };
  for (const part of parts) {
    if (isExploreTool(part)) {
      run.push(part);
      continue;
    }
    flush();
    blocks.push(part);
  }
  flush();
  return blocks;
}

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

function exploreSummary(steps: readonly ToolPart[]): string {
  let reads = 0;
  let searches = 0;
  let others = 0;
  for (const step of steps) {
    const name = step.tool.toLowerCase();
    if (name === 'read' || name.includes('read_file') || name === 'read_many_files') reads++;
    else if (['grep', 'glob', 'search_file_content', 'list_directory', 'ls', 'web_search', 'websearch', 'google_web_search'].includes(name)) searches++;
    else others++;
  }
  const phrases: string[] = [];
  if (searches > 0) phrases.push(`pesquisou ${plural(searches, 'vez', 'vezes')}`);
  if (reads > 0) phrases.push(`leu ${plural(reads, 'arquivo', 'arquivos')}`);
  if (others > 0) phrases.push(`${plural(others, 'outra consulta', 'outras consultas')}`);
  const text = phrases.join(', ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function ExploreGroup({ steps, projectPath }: { steps: readonly ToolPart[]; projectPath: string | null }) {
  const running = steps.some((step) => step.status === 'running');
  const failed = !running && steps.some((step) => step.status === 'error');
  return (
    <details className="chat-step-expandable chat-step-group">
      <summary>
        {running ? <span className="chat-spinner" aria-label="Em andamento" /> : failed ? <ToolStatus status="error" /> : <SearchIcon />}
        <span className="chat-step-verb">{running ? 'Explorando...' : exploreSummary(steps)}</span>
        <ChevronIcon />
      </summary>
      <div className="chat-step-group-items">
        {steps.map((step, index) => {
          const target = step.summary ? visibleProjectText(step.summary, projectPath) : null;
          return (
            <div className="chat-step" key={index}>
              <ToolStatus status={step.status} />
              <span className="chat-step-verb">{toolVerb(step.tool, step.status)}</span>
              {target ? <code className="chat-step-target">{target}</code> : null}
            </div>
          );
        })}
      </div>
    </details>
  );
}

function isShellTool(tool: string): boolean {
  const name = tool.toLowerCase();
  return name === 'shell' || name === 'bash' || name.includes('shell') || name.includes('command');
}

function isEditTool(tool: string): boolean {
  const name = tool.toLowerCase();
  return ['edit', 'write', 'multiedit', 'replace', 'write_file'].includes(name);
}

function pathKey(value: string): string {
  return value.trim().replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase();
}

/** Comando some ao terminar. Arquivo editado aparece quando a edição acaba. */
function visibleChatParts(parts: readonly ChatPart[]): ChatPart[] {
  const files = new Set(parts.filter((part) => part.type === 'file').map((part) => pathKey(part.path)));
  const editing = new Set(
    parts.filter((part) => part.type === 'tool' && part.status === 'running' && isEditTool(part.tool) && part.summary).map((part) => pathKey(part.type === 'tool' ? part.summary : '')),
  );
  return parts.filter((part) => {
    if (part.type === 'tool' && isShellTool(part.tool)) return part.status === 'running';
    if (part.type === 'tool' && isEditTool(part.tool) && part.status !== 'running' && part.summary && files.has(pathKey(part.summary))) return false;
    if (part.type === 'file' && editing.has(pathKey(part.path))) return false;
    return true;
  });
}

function toolVerb(tool: string, status: ChatToolStatus): string {
  const running = status === 'running';
  const name = tool.toLowerCase();
  if (isShellTool(name)) return running ? 'Executando...' : 'Executou';
  if (name === 'read' || name.includes('read_file') || name === 'read_many_files') return running ? 'Lendo' : 'Leu';
  if (isEditTool(name)) return running ? 'Editando...' : 'Editou';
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
      <path d="M5.2 12.2h5.8a2.35 2.35 0 0 0 .35-4.68 3 3 0 0 0-5.75-.55 2 2 0 0 0-.4 5.23z" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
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

function SearchIcon() {
  return (
    <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
      <circle cx="7" cy="7" r="4.25" fill="none" stroke="currentColor" strokeWidth="1.4" />
      <path d="M10.2 10.2 13.2 13.2" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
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

function ChatHistoryPanel({
  projectId,
  version,
  tabsKey,
  activeChatId,
  onPick,
  onDelete,
}: {
  projectId: string;
  version: number;
  /** Muda quando uma aba é criada, fechada ou renomeada, para a lista acompanhar. */
  tabsKey: string;
  activeChatId: string | null;
  onPick(thread: ChatThreadSummary): void;
  onDelete(thread: ChatThreadSummary): void;
}) {
  const threads = useAsync(() => call('chat.list', { projectId }), [projectId, version, tabsKey]);
  const sorted = useMemo(() => [...(threads.data ?? [])].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)), [threads.data]);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [renameError, setRenameError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!editingId) return;
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [editingId]);
  const startRename = (thread: ChatThreadSummary) => {
    setRenameError(null);
    setDraft(thread.title);
    setEditingId(thread.id);
  };
  const saveRename = async (thread: ChatThreadSummary) => {
    const title = draft.trim();
    setEditingId(null);
    if (!title || title === thread.title) return;
    try {
      const saved = await call('chat.rename', { chatId: thread.id, title });
      if (saved) renameChatThread(thread.id, saved.title);
      threads.reload();
    } catch (err) {
      setRenameError(errorMessage(err));
    }
  };
  return (
    <aside className="chat-history" aria-label="Histórico de chats">
      <div className="chat-history-title">Histórico</div>
      {threads.error ? <ErrorBanner message={threads.error} /> : null}
      {renameError ? <ErrorBanner message={renameError} /> : null}
      {threads.loading && !threads.data ? <Loading /> : null}
      {threads.data && sorted.length === 0 ? <div className="chat-history-empty">Nenhuma conversa no histórico</div> : null}
      <ul className="chat-history-list">
        {sorted.map((thread) => (
          <li key={thread.id} className={thread.id === activeChatId ? 'chat-history-item on' : 'chat-history-item'}>
            {editingId === thread.id ? (
              <input
                ref={inputRef}
                className="chat-history-input"
                aria-label="Novo nome da conversa"
                value={draft}
                maxLength={200}
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    void saveRename(thread);
                  } else if (event.key === 'Escape') {
                    event.stopPropagation();
                    setEditingId(null);
                  }
                }}
                onBlur={() => setEditingId(null)}
              />
            ) : (
              <>
                <button type="button" className="chat-history-open" title={thread.title} onClick={() => onPick(thread)}>
                  <span className="chat-history-name">{thread.title}</span>
                  <span className="chat-history-time">{formatRelative(thread.updatedAt)}</span>
                </button>
                <button type="button" className="chat-history-action" aria-label={`Renomear ${thread.title}`} title="Renomear conversa" onClick={() => startRename(thread)}>
                  <PencilIcon />
                </button>
                <button type="button" className="chat-history-action" aria-label={`Excluir ${thread.title}`} title="Excluir conversa" onClick={() => onDelete(thread)}>
                  <TrashIcon />
                </button>
              </>
            )}
          </li>
        ))}
      </ul>
    </aside>
  );
}

function PanelRightIcon() {
  return (
    <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
      <rect x="2.5" y="3" width="11" height="10" rx="1.8" fill="none" stroke="currentColor" strokeWidth="1.4" />
      <path d="M9.5 3.4v9.2" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  );
}

function DotsIcon() {
  return (
    <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
      <circle cx="3.1" cy="8" r="1.15" fill="currentColor" />
      <circle cx="8" cy="8" r="1.15" fill="currentColor" />
      <circle cx="12.9" cy="8" r="1.15" fill="currentColor" />
    </svg>
  );
}

function TaskIcon() {
  return (
    <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
      <rect x="3" y="2.5" width="10" height="11.5" rx="1.8" fill="none" stroke="currentColor" strokeWidth="1.4" />
      <path d="M5.8 8.4l1.6 1.6 2.9-3.2" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function ClockIcon() {
  return (
    <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
      <circle cx="8" cy="8" r="5.2" fill="none" stroke="currentColor" strokeWidth="1.4" />
      <path d="M8 4.8V8l2.2 1.4" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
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

function FileBadgeIcon() {
  return (
    <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
      <path d="M4.2 2.2h4.6l3 3v8.6H4.2z" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
      <path d="M8.6 2.4v3h3" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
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
