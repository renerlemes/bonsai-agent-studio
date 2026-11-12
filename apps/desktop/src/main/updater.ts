import { app } from 'electron';
import { autoUpdater, type UpdateInfo } from 'electron-updater';
import type { UpdateStatus } from '@agent-studio/contracts';

/**
 * Feed das releases do GitHub. O repositório ainda não tem release publicada:
 * a consulta responde como "nenhuma atualização".
 * https://www.electron.build/auto-update
 * https://www.electron.build/publish#githuboptions
 */
const GITHUB_FEED = { provider: 'github' as const, owner: 'renerlemes', repo: 'agent-studio' };

export function createUpdater(onChange: (snapshot: UpdateStatus) => void): {
  snapshot: () => UpdateStatus;
  check: () => Promise<UpdateStatus>;
  download: () => Promise<UpdateStatus>;
} {
  const state: UpdateStatus = { version: null, progress: null, busy: false };
  const publish = (): void => onChange({ ...state });

  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = false;
  autoUpdater.forceDevUpdateConfig = !app.isPackaged;
  autoUpdater.setFeedURL(GITHUB_FEED);

  autoUpdater.on('update-available', (info: UpdateInfo) => {
    if (!isNewer(info.version, app.getVersion())) {
      state.version = null;
      state.busy = false;
      state.progress = null;
      publish();
      return;
    }
    state.version = info.version.trim().replace(/^[vV]/, '');
    state.busy = false;
    publish();
  });
  autoUpdater.on('update-not-available', () => {
    state.version = null;
    state.busy = false;
    state.progress = null;
    publish();
  });
  autoUpdater.on('download-progress', (progress) => {
    state.progress = Math.max(0, Math.min(100, Math.round(progress.percent)));
    publish();
  });
  autoUpdater.on('update-downloaded', () => {
    state.busy = false;
    state.progress = 100;
    publish();
    autoUpdater.quitAndInstall(false, true);
  });
  autoUpdater.on('error', () => {
    const checking = state.busy && state.progress === null;
    state.busy = false;
    if (checking) {
      state.version = null;
      state.progress = null;
    }
    publish();
  });

  return {
    snapshot: () => ({ ...state }),
    async check() {
      state.busy = true;
      state.progress = null;
      publish();
      try {
        const result = await autoUpdater.checkForUpdates();
        if (!result) {
          state.version = null;
          state.busy = false;
          state.progress = null;
          publish();
        }
      } catch {
        state.version = null;
        state.busy = false;
        state.progress = null;
        publish();
      }
      return { ...state };
    },
    async download() {
      if (!state.version) return { ...state };
      state.busy = true;
      state.progress = 0;
      publish();
      try {
        await autoUpdater.downloadUpdate();
      } catch {
        state.busy = false;
        state.progress = null;
        publish();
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
