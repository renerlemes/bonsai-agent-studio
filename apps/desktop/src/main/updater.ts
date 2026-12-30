import { writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { app } from 'electron';
import { autoUpdater, type UpdateInfo } from 'electron-updater';
import type { UpdateStatus } from '@bonsai-agent-studio/contracts';

/**
 * Feed das releases do GitHub. Enquanto o repositório não tiver release publicada,
 * a consulta falha e a tela mostra que não foi possível verificar.
 * https://www.electron.build/auto-update
 * https://www.electron.build/publish#githuboptions
 */
const GITHUB_FEED = { provider: 'github' as const, owner: 'renerlemes', repo: 'bonsai-agent-studio' };

/**
 * Em dev o electron-updater lê `dev-app-update.yml` para baixar (a checagem usa só o feed acima).
 * Gera esse arquivo a partir do mesmo feed, na pasta de dados do app, para não manter cópia no repositório.
 */
function useGithubFeedInDev(): void {
  if (app.isPackaged) return;
  const dir = path.join(app.getPath('userData'), 'updater');
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'dev-app-update.yml');
  writeFileSync(file, `provider: ${GITHUB_FEED.provider}\nowner: ${GITHUB_FEED.owner}\nrepo: ${GITHUB_FEED.repo}\nupdaterCacheDirName: bonsai-agent-studio-updater\n`, 'utf8');
  autoUpdater.updateConfigPath = file;
}

type Phase = 'idle' | 'checking' | 'downloading';

export function createUpdater(
  onChange: (snapshot: UpdateStatus) => void,
  /** Chamado uma vez por versão, só quando a verificação foi automática. */
  onAvailable?: (version: string) => void,
): {
  snapshot: () => UpdateStatus;
  check: (options?: { silent?: boolean }) => Promise<UpdateStatus>;
  download: () => Promise<UpdateStatus>;
} {
  const state: UpdateStatus = { version: null, releaseDate: null, checked: false, progress: null, busy: false, error: null };
  const publish = (): void => onChange({ ...state });
  let phase: Phase = 'idle';
  /** Verificação automática: uma falha de rede não deve aparecer como erro para quem não pediu. */
  let silent = false;
  let notified: string | null = null;

  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = false;
  autoUpdater.forceDevUpdateConfig = !app.isPackaged;
  useGithubFeedInDev();
  autoUpdater.setFeedURL(GITHUB_FEED);

  const settle = (): void => {
    phase = 'idle';
    state.busy = false;
  };
  const clearVersion = (): void => {
    state.version = null;
    state.releaseDate = null;
  };

  // O electron-updater avisa por evento e também rejeita a promise. Só a primeira falha conta.
  const fail = (cause?: unknown): void => {
    if (phase === 'idle') return;
    // A mensagem da tela é genérica; o motivo real fica no log do processo principal.
    console.error('[updater]', phase, cause instanceof Error ? cause.message : cause);
    const checking = phase === 'checking';
    settle();
    state.progress = null;
    if (checking) clearVersion();
    state.error = silent ? null : checking ? 'Não foi possível verificar as atualizações. Confira a conexão e tente de novo' : 'Não foi possível baixar a atualização. Tente de novo';
    publish();
  };

  autoUpdater.on('update-available', (info: UpdateInfo) => {
    settle();
    state.checked = true;
    state.progress = null;
    if (!isNewer(info.version, app.getVersion())) {
      clearVersion();
      publish();
      return;
    }
    state.version = info.version.trim().replace(/^[vV]/, '');
    state.releaseDate = typeof info.releaseDate === 'string' && !Number.isNaN(Date.parse(info.releaseDate)) ? info.releaseDate : null;
    publish();
    if (silent && notified !== state.version) {
      notified = state.version;
      onAvailable?.(state.version);
    }
  });
  autoUpdater.on('update-not-available', () => {
    settle();
    state.checked = true;
    clearVersion();
    state.progress = null;
    publish();
  });
  autoUpdater.on('download-progress', (progress) => {
    state.progress = Math.max(0, Math.min(100, Math.round(progress.percent)));
    publish();
  });
  autoUpdater.on('update-downloaded', () => {
    settle();
    state.progress = 100;
    publish();
    autoUpdater.quitAndInstall(false, true);
  });
  autoUpdater.on('error', fail);

  return {
    snapshot: () => ({ ...state }),
    async check(options = {}) {
      if (phase !== 'idle') return { ...state };
      phase = 'checking';
      silent = options.silent === true;
      state.busy = true;
      state.progress = null;
      state.error = null;
      publish();
      try {
        const result = await autoUpdater.checkForUpdates();
        if (!result && phase === 'checking') {
          settle();
          state.checked = true;
          clearVersion();
          publish();
        }
      } catch (error) {
        fail(error);
      }
      return { ...state };
    },
    async download() {
      if (!state.version || phase !== 'idle') return { ...state };
      phase = 'downloading';
      silent = false;
      state.busy = true;
      state.progress = 0;
      state.error = null;
      publish();
      try {
        await autoUpdater.downloadUpdate();
      } catch (error) {
        fail(error);
      }
      return { ...state };
    },
  };
}

function parseVersion(version: string): [number, number, number, number] | null {
  let numeric = version.trim().replace(/^[vV]/, '');
  const metadata = numeric.search(/[+-]/);
  if (metadata >= 0) numeric = numeric.slice(0, metadata);
  if (!/^\d+(\.\d+){0,3}$/.test(numeric)) return null;
  const parts = numeric.split('.').map(Number);
  while (parts.length < 4) parts.push(-1);
  return [parts[0] ?? -1, parts[1] ?? -1, parts[2] ?? -1, parts[3] ?? -1];
}

function isNewer(candidate: string, current: string): boolean {
  const newer = parseVersion(candidate);
  const installed = parseVersion(current);
  if (!newer || !installed) return false;
  for (let index = 0; index < 4; index += 1) {
    if (newer[index] === installed[index]) continue;
    return newer[index] > installed[index];
  }
  return false;
}
