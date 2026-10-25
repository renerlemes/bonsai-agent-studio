// Teste de fumaça do aplicativo empacotado localmente (requer `pnpm build` antes).
// Executa o Electron duas vezes com o mesmo diretório de dados: "setup" grava dados, "verify" confirma a persistência.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, existsSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// `--packaged`: testa o executável gerado pelo electron-builder (release/win-unpacked) em vez do build de desenvolvimento.
const packaged = process.argv.includes('--packaged');
const packagedExe = path.join(root, 'release', 'win-unpacked', 'Agent Studio.exe');
if (packaged ? !existsSync(packagedExe) : !existsSync(path.join(root, 'dist/main/index.cjs')) || !existsSync(path.join(root, 'dist/renderer/index.html'))) {
  console.error(packaged ? 'Executável empacotado não encontrado. Rode `pnpm dist:win`.' : 'Build não encontrado. Rode `pnpm build` antes do smoke.');
  process.exit(1);
}
const command = packaged ? packagedExe : createRequire(import.meta.url)('electron');
const commandArgs = packaged ? [] : [root];
const work = mkdtempSync(path.join(os.tmpdir(), 'agent-studio-smoke-'));
const dataDir = path.join(work, 'data');
const projectDir = mkdtempSync(path.join(work, 'project-'));
// Repositório com uma alteração pendente, usado para testar a revisão (aceitar) pela interface.
const git = (...args) => {
  const r = spawnSync('git', ['-C', projectDir, ...args], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args[0]} falhou: ${r.stderr || r.error?.message}`);
};
git('init', '-q');
git('config', 'user.email', 'smoke@agent-studio.local');
git('config', 'user.name', 'smoke');
writeFileSync(path.join(projectDir, 'leia-me.txt'), 'versão inicial\n');
git('add', '.');
git('commit', '-q', '-m', 'inicial');
writeFileSync(path.join(projectDir, 'leia-me.txt'), 'versão alterada\n');

let failed = false;
for (const phase of ['setup', 'verify']) {
  const out = path.join(work, `${phase}.json`);
  const r = spawnSync(command, commandArgs, {
    env: {
      ...process.env,
      AGENT_STUDIO_DATA_DIR: dataDir,
      AGENT_STUDIO_SMOKE_OUT: out,
      AGENT_STUDIO_SMOKE_PHASE: phase,
      AGENT_STUDIO_SMOKE_PROJECT: projectDir,
      AGENT_STUDIO_SMOKE_SHOTS: phase === 'verify' && process.env.SMOKE_SCREENSHOTS ? path.resolve(process.env.SMOKE_SCREENSHOTS) : '',
      VITE_DEV_SERVER_URL: '',
    },
    stdio: ['ignore', 'inherit', 'inherit'],
    timeout: 90_000,
  });
  if (!existsSync(out)) {
    console.error(`[smoke:${phase}] sem resultado (status ${r.status}, sinal ${r.signal}, erro ${r.error?.message ?? '-'})`);
    failed = true;
    break;
  }
  const result = JSON.parse(readFileSync(out, 'utf8'));
  console.log(`\n[smoke:${phase}] ${result.ok ? 'OK' : 'FALHOU'}${result.error ? ` — ${result.error}` : ''}`);
  for (const c of result.checks) console.log(`  ${c.ok ? '✔' : '✘'} ${c.name}${c.detail !== null && !c.ok ? ` — ${JSON.stringify(c.detail)}` : ''}`);
  if (!result.ok) {
    failed = true;
    break;
  }
}
rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
process.exit(failed ? 1 : 0);
