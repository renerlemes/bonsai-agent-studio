import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { BrowserWindow, app, dialog, ipcMain, safeStorage, session, shell, type WebContents } from 'electron';
import { IPC_EVENT_CHANNEL_PREFIX, IPC_INVOKE_CHANNEL } from '@agent-studio/contracts/ipc-constants';
import type { IpcEventName, IpcEvents } from '@agent-studio/contracts';
import { RuntimeService, TaskSyncService } from '@agent-studio/orchestrator';
import { AgentStudioDatabase, type SecretCipher } from '@agent-studio/persistence';
import { dispatch } from './dispatch';
import { createHandlers } from './handlers';
import { runSmoke } from './smoke';

const DEV_URL = process.env.VITE_DEV_SERVER_URL ?? null;
const SMOKE_OUT = process.env.AGENT_STUDIO_SMOKE_OUT ?? null;
const rendererIndex = path.join(__dirname, '..', 'renderer', 'index.html');
const rendererBase = DEV_URL ?? pathToFileURL(path.dirname(rendererIndex)).href + '/';

if (process.env.AGENT_STUDIO_DATA_DIR) app.setPath('userData', path.resolve(process.env.AGENT_STUDIO_DATA_DIR));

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
  win.once('ready-to-show', () => {
    if (!SMOKE_OUT) win.show();
  });
  if (DEV_URL) void win.loadURL(DEV_URL);
  else void win.loadFile(rendererIndex);
  return win;
}

async function bootstrap(): Promise<void> {
  session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  session.defaultSession.setPermissionCheckHandler(() => false);
  app.on('web-contents-created', (_e, contents) => hardenWebContents(contents));

  const dataDir = app.getPath('userData');
  const databasePath = path.join(dataDir, 'agent-studio.db');
  db = AgentStudioDatabase.open({ filename: databasePath, cipher: safeStorageCipher });
  const rt = new RuntimeService({
    db,
    onEvent: (event) => broadcast('run.event', event),
    onRunUpdated: (runId, status) => broadcast('run.updated', { runId, status }),
  });
  runtime = rt;
  const sync = new TaskSyncService(db, rt.redactor);
  const interrupted = rt.recoverInterrupted();
  if (interrupted.length > 0) console.warn(`[agent-studio] ${interrupted.length} execução(ões) interrompida(s) aguardando decisão do usuário.`);

  const handlers = createHandlers({
    db,
    runtime: rt,
    sync,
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
  if (SMOKE_OUT && db) void runSmoke(mainWindow, SMOKE_OUT, db);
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
