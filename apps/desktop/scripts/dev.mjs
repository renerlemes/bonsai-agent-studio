// Modo desenvolvimento: servidor Vite (renderer) + esbuild em watch (main/preload) + Electron reiniciado a cada build.
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { createServer } from 'vite';
import { watchAll } from './build-main.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const electronPath = createRequire(import.meta.url)('electron');

const server = await createServer({ configFile: path.join(root, 'vite.config.ts') });
await server.listen();
const url = server.resolvedUrls?.local[0];
if (!url) throw new Error('Servidor Vite sem URL local');
console.log(`[dev] renderer em ${url}`);

// Mesmo valor de DEV_RESTART_EXIT_CODE em src/main/index.ts (botão Reiniciar do app).
const RESTART_EXIT_CODE = 75;

let child = null;
let restarting = false;
let reload = false;
function startElectron() {
  const env = { ...process.env, VITE_DEV_SERVER_URL: url };
  if (reload) env.BONSAI_AGENT_STUDIO_START_MINIMIZED = '1';
  child = spawn(electronPath, [root], { stdio: 'inherit', env });
  child.on('exit', (code) => {
    if (restarting) return;
    if (code === RESTART_EXIT_CODE) {
      console.log('[dev] Reiniciando o Electron a pedido do app.');
      reload = false;
      startElectron();
      return;
    }
    console.log(`[dev] Electron encerrado (código ${code}).`);
    void server.close().then(() => process.exit(code ?? 0));
  });
}

let timer = null;
await watchAll(() => {
  clearTimeout(timer);
  timer = setTimeout(() => {
    if (child) {
      restarting = true;
      child.once('exit', () => {
        restarting = false;
        reload = true;
        startElectron();
      });
      child.kill();
    } else startElectron();
  }, 200);
});
