import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { BrowserWindow, Notification, app, dialog, ipcMain, safeStorage, session, shell, type WebContents } from 'electron';
import { IPC_EVENT_CHANNEL_PREFIX, IPC_INVOKE_CHANNEL } from '@agent-studio/contracts/ipc-constants';
import type { IpcEventName, IpcEvents } from '@agent-studio/contracts';
import { ChatService, RuntimeService, TaskSyncService, ensureDefaultAgents, ensureDefaultSkills } from '@agent-studio/orchestrator';
import { AgentStudioDatabase, type SecretCipher } from '@agent-studio/persistence';
import { dispatch } from './dispatch';
import { createUpdater } from './updater';
import { createHandlers } from './handlers';
import { readBuildStamp, resetDatabaseForNewBuild } from './installer-database';

const DEV_URL = process.env.VITE_DEV_SERVER_URL ?? null;
const rendererIndex = path.join(__dirname, '..', 'renderer', 'index.html');
const rendererBase = DEV_URL ?? pathToFileURL(path.dirname(rendererIndex)).href + '/';

// O instalador registra o appId; o desenvolvimento usa outro id para não herdar o ícone do Electron que o Windows guarda por id.
const APP_USER_MODEL_ID = app.isPackaged ? 'dev.agentstudio.desktop' : 'dev.agentstudio.desktop.dev';

/** No Windows a barra de tarefas ignora o PNG da janela; só o .ico troca o ícone do Electron. */
function appIconPath(): string | undefined {
  const names = process.platform === 'win32' ? ['icon.ico', 'icon.png'] : ['icon.png'];
  for (const name of names) {
    const packaged = path.join(process.resourcesPath, name);
    if (existsSync(packaged)) return packaged;
    const dev = path.join(__dirname, '../../build', name);
    if (existsSync(dev)) return dev;
  }
  return undefined;
}

/** A barra de tarefas do Windows lê o ícone do atalho, não o PNG da janela. */
function appIconIcoPath(): string | undefined {
  const dev = path.join(__dirname, '../../build/icon.ico');
  if (existsSync(dev)) return dev;
  return undefined;
}

if (process.env.AGENT_STUDIO_DATA_DIR) app.setPath('userData', path.resolve(process.env.AGENT_STUDIO_DATA_DIR));
if (process.platform === 'win32') app.setAppUserModelId(APP_USER_MODEL_ID);

/** O Windows usa o nome do atalho do Menu Iniciar com o mesmo AppUserModelID. Sem ele, a notificação mostra Electron. */
function ensureWindowsNotificationName(): void {
  if (process.platform !== 'win32' || app.isPackaged) return;
  const shortcutPath = path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Agent Studio.lnk');
  const base = {
    target: process.execPath,
    args: app.getAppPath(),
    cwd: app.getAppPath(),
    description: 'Agent Studio',
    appUserModelId: APP_USER_MODEL_ID,
  };
  const icon = appIconIcoPath();
  // create também substitui. replace falha quando o atalho ainda não existe, e a barra fica com o ícone do Electron.
  let created = shell.writeShortcutLink(shortcutPath, 'create', icon ? { ...base, icon, iconIndex: 0 } : base);
  if (!created && icon) created = shell.writeShortcutLink(shortcutPath, 'create', base);
  if (!created) console.warn('[agent-studio] Não foi possível registrar o nome Agent Studio na notificação do Windows.');
}

/** Cifra baseada no armazenamento seguro do SO (DPAPI no Windows, Keychain no macOS, libsecret no Linux). */
const safeStorageCipher: SecretCipher = {
  isAvailable: () => safeStorage.isAsyncEncryptionAvailable(),
  encrypt: async (plain) => new Uint8Array(await safeStorage.encryptStringAsync(plain)),
  decrypt: async (cipher) => {
    const { result, shouldReEncrypt } = await safeStorage.decryptStringAsync(Buffer.from(cipher));
    return { plain: result, shouldReEncrypt };
  },
};

let db: AgentStudioDatabase | null = null;
let runtime: RuntimeService | null = null;
let mainWindow: BrowserWindow | null = null;
let lastLoginUrl = '';

/** Só abre o https que o login do Codex ou do Claude imprime. */
function loginUrl(line: string): string | null {
  const match = line.match(/https:\/\/[^\s<>"']+/);
  if (!match) return null;
  try {
    const url = new URL(match[0].replace(/[),.;]+$/, ''));
    if (url.protocol !== 'https:') return null;
    const host = url.hostname.toLowerCase();
    const allowed =
      host === 'auth.openai.com' ||
      host === 'chatgpt.com' ||
      host === 'platform.openai.com' ||
      host === 'openai.com' ||
      host === 'claude.ai' ||
      host.endsWith('.claude.ai') ||
      host === 'claude.com' ||
      host.endsWith('.claude.com') ||
      host === 'anthropic.com' ||
      host.endsWith('.anthropic.com');
    if (!allowed) return null;
    return url.toString();
  } catch {
    return null;
  }
}

function broadcast<E extends IpcEventName>(event: E, payload: IpcEvents[E]): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send(`${IPC_EVENT_CHANNEL_PREFIX}${event}`, payload);
  }
}

function isTrustedSender(frameUrl: string | undefined): boolean {
  return typeof frameUrl === 'string' && frameUrl.startsWith(rendererBase);
}

function hardenWebContents(contents: WebContents): void {
  contents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) void shell.openExternal(url);
    return { action: 'deny' };
  });
  contents.on('will-navigate', (event, url) => {
    if (!url.startsWith(rendererBase)) event.preventDefault();
  });
  contents.on('will-attach-webview', (event) => event.preventDefault());
}

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 1024,
    minHeight: 680,
    show: false,
    backgroundColor: '#0e1116',
    title: 'Agent Studio',
    icon: appIconPath(),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'index.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      spellcheck: false,
    },
  });
  const startMinimized = Boolean(DEV_URL) && process.env.AGENT_STUDIO_START_MINIMIZED === '1';
  win.once('ready-to-show', () => {
    if (!startMinimized) {
      win.show();
      return;
    }
    win.setOpacity(0);
    win.showInactive();
    win.minimize();
    win.setOpacity(1);
  });
  win.webContents.on('render-process-gone', (_event, details) => {
    console.error(`Renderer encerrado: ${details.reason} (código ${details.exitCode})`);
    if (details.reason !== 'clean-exit' && !win.isDestroyed()) win.webContents.reload();
  });
  win.on('unresponsive', () => console.error('A janela parou de responder.'));
  if (DEV_URL) void win.loadURL(DEV_URL);
  else void win.loadFile(rendererIndex);
  return win;
}

async function bootstrap(): Promise<void> {
  ensureWindowsNotificationName();
  session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  session.defaultSession.setPermissionCheckHandler(() => false);
  app.on('web-contents-created', (_e, contents) => hardenWebContents(contents));

  const dataDir = app.getPath('userData');
  const databasePath = path.join(dataDir, 'agent-studio.db');
  mkdirSync(dataDir, { recursive: true });
  if (app.isPackaged) {
    resetDatabaseForNewBuild(databasePath, readBuildStamp(path.join(app.getAppPath(), 'build-stamp.json')), path.join(dataDir, 'installer-build.json'));
  }
  db = AgentStudioDatabase.open({ filename: databasePath, cipher: safeStorageCipher });
  ensureDefaultSkills(db);
  ensureDefaultAgents(db);
  const rt = new RuntimeService({
    db,
    onEvent: (event) => broadcast('run.event', event),
    onRunUpdated: (runId, status, moved) => broadcast('run.updated', { runId, status, taskId: moved?.taskId ?? null, columnId: moved?.columnId ?? null }),
    onDesktopNotice: (notice) => {
      if (!Notification.isSupported()) return;
      try {
        new Notification({ title: notice.title, body: notice.body, icon: appIconPath() }).show();
      } catch {
        // A notificação não desfaz a automação.
      }
    },
    onLoginLine: (adapterId, line) => {
      broadcast('adapter.login', { adapterId, line });
      const url = loginUrl(line);
      if (url && url !== lastLoginUrl) {
        lastLoginUrl = url;
        void shell.openExternal(url);
      }
    },
  });
  runtime = rt;
  const sync = new TaskSyncService(db, rt.redactor);
  let columnChangeDepth = 0;
  db.tasks.onColumnChange = (change) => {
    if (columnChangeDepth > 8) return;
    columnChangeDepth += 1;
    try {
      if (change.fromColumnId) rt.runColumnChangeAutomations(change.task.id, change.fromColumnId, 'task_left');
      if (change.toColumnId) rt.runColumnChangeAutomations(change.task.id, change.toColumnId, 'task_entered');
      if (change.toColumnId) void sync.pushStateForColumn(change.task.id, change.toColumnId);
    } catch {
      // A automação não desfaz a mudança de coluna.
    } finally {
      columnChangeDepth -= 1;
    }
  };
  const interrupted = rt.recoverInterrupted();
  if (interrupted.length > 0) console.warn(`[agent-studio] ${interrupted.length} execução(ões) interrompida(s) aguardando decisão do usuário.`);

  const updater = createUpdater((snapshot) => broadcast('update.status', snapshot));
  const chat = new ChatService(db, rt, (payload) => broadcast('chat.event', payload));
  const handlers = createHandlers({
    db,
    runtime: rt,
    sync,
    chat,
    platform: {
      appInfo: () => ({
        version: app.getVersion(),
        electron: process.versions.electron,
        node: process.versions.node,
        chrome: process.versions.chrome,
        platform: `${process.platform} ${process.arch}`,
        dataDir,
        databasePath,
      }),
      pickFolder: async () => {
        const options: Electron.OpenDialogOptions = { properties: ['openDirectory'], title: 'Selecionar pasta do projeto' };
        const result = mainWindow ? await dialog.showOpenDialog(mainWindow, options) : await dialog.showOpenDialog(options);
        return result.canceled ? null : (result.filePaths[0] ?? null);
      },
      pickSaveFile: async (request) => {
        const options: Electron.SaveDialogOptions = { title: request.title, defaultPath: request.defaultPath, filters: request.filters };
        const result = mainWindow ? await dialog.showSaveDialog(mainWindow, options) : await dialog.showSaveDialog(options);
        return result.canceled ? null : result.filePath || null;
      },
      pickOpenFile: async (request) => {
        const options: Electron.OpenDialogOptions = { title: request.title, filters: request.filters, properties: ['openFile'] };
        const result = mainWindow ? await dialog.showOpenDialog(mainWindow, options) : await dialog.showOpenDialog(options);
        return result.canceled ? null : (result.filePaths[0] ?? null);
      },
      openPath: async (folder) => {
        const error = await shell.openPath(folder);
        if (error) throw new Error(error);
      },
      openExternal: async (url) => {
        const parsed = new URL(url);
        const loopback = parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost';
        if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && loopback)) {
          throw new Error('Só é possível abrir um endereço https de autorização.');
        }
        await shell.openExternal(url);
      },
      relaunch: () => {
        app.relaunch();
        app.exit(0);
      },
      updateStatus: () => updater.snapshot(),
      checkForUpdate: () => updater.check(),
      downloadUpdate: () => updater.download(),
    },
  });

  ipcMain.handle(IPC_INVOKE_CHANNEL, async (event, channel: unknown, input: unknown) => {
    if (!isTrustedSender(event.senderFrame?.url)) {
      return { ok: false, error: { message: 'Origem IPC não autorizada.', code: 'FORBIDDEN' } };
    }
    return dispatch(handlers, rt.redactor, channel, input);
  });

  mainWindow = createWindow();
  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });
  app.whenReady().then(bootstrap, (err: unknown) => {
    console.error('[agent-studio] falha ao iniciar', err);
    app.exit(1);
  });
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0 && db) mainWindow = createWindow();
  });
  app.on('before-quit', () => {
    runtime?.shutdown();
  });
  app.on('will-quit', () => {
    db?.close();
    db = null;
  });
}
