import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { app, type BrowserWindow } from 'electron';
import type { AgentStudioDatabase } from '@agent-studio/persistence';

/**
 * Teste de fumaça da aplicação real (janela + preload + IPC + SQLite).
 * Executado somente quando AGENT_STUDIO_SMOKE_OUT está definido (ver scripts/smoke.mjs).
 * O código abaixo roda no renderer, usando apenas a API pública `window.agentStudio` e o DOM.
 */
const RENDERER_SCRIPT = String.raw`(async (cfg) => {
  const checks = [];
  const check = (name, ok, detail) => checks.push({ name, ok: !!ok, detail: detail === undefined ? null : detail });
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const waitFor = async (fn, ms = 5000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) { const v = fn(); if (v) return v; await sleep(50); }
    return null;
  };
  const api = window.agentStudio;
  const call = async (ch, input) => {
    const r = await api.invoke(ch, input);
    if (!r.ok) throw new Error(ch + ': ' + r.error.code + ' ' + r.error.message);
    return r.data;
  };
  try {
    check('bridge exposta', typeof api === 'object' && typeof api.invoke === 'function');
    check('sem Node no renderer', typeof window.require === 'undefined' && typeof window.process === 'undefined');
    await waitFor(() => document.querySelector('[data-testid="app-ready"]'));
    const info = await call('app.info', {});
    check('app.info', info.electron && info.sqliteVersion, { electron: info.electron, sqlite: info.sqliteVersion, secureStorage: info.secureStorageAvailable });

    const nav = [...document.querySelectorAll('[data-testid="nav-item"]')];
    check('9 itens de navegação', nav.length === 9, nav.map((n) => n.textContent.trim()));
    for (const item of nav) {
      item.click();
      const label = item.getAttribute('data-label');
      const h = await waitFor(() => { const e = document.querySelector('[data-testid="page-title"]'); return e && e.textContent.trim() === label ? e : null; });
      check('navegar: ' + label, !!h);
    }

    let r = await api.invoke('projects.create', { name: '' , path: '' });
    check('validação IPC rejeita entrada inválida', !r.ok && r.error.code === 'VALIDATION', r.ok ? null : r.error.code);
    let threw = false;
    try { await api.invoke('fs.readAnything', {}); } catch { threw = true; }
    check('preload bloqueia canal fora da allowlist', threw);

    if (cfg.phase === 'setup') {
      const settings = await call('settings.get', {});
      settings.security.maxConcurrentRuns = 3;
      await call('settings.save', settings);
      const project = await call('projects.create', { name: 'Projeto smoke', path: cfg.projectPath });
      await call('projects.open', { id: project.id });
      const wf = await call('templates.install', { kind: 'workflow', id: 'implement-review-approve', projectId: null });
      const def = await call('workflows.get', { id: wf.id });
      const validation = await call('workflows.validate', { graph: def.graph });
      check('template de workflow instalado e válido', validation.valid, validation.issues);
      const repos = await call('projects.repositories', { id: project.id });
      check('repositórios detectados', Array.isArray(repos), repos.length);

      const byText = (sel, text) => [...document.querySelectorAll(sel)].find((e) => e.textContent.trim() === text);
      document.querySelector('[data-testid="nav-item"][data-label="Workflows"]').click();
      (await waitFor(() => byText('button', 'Novo workflow'))).click();
      await waitFor(() => document.querySelectorAll('.react-flow__node').length === 2);
      byText('.wf-palette-item', '◉ Agente')?.click();
      check('editor: nó adicionado pela paleta', await waitFor(() => document.querySelectorAll('.react-flow__node').length === 3));
      byText('button', 'Validar').click();
      const invalid = await waitFor(() => document.querySelectorAll('.wf-node.has-error').length > 0);
      check('editor: validação destaca nós com erro', invalid);
      byText('button', 'Salvar').click();
      await sleep(800);
      const wfs = await call('workflows.list', {});
      const created = wfs.find((w) => w.name === 'Novo workflow');
      check('editor: workflow salvo pela interface', created && created.graph.nodes.length === 3, wfs.map((w) => w.name));
    } else {
      const settings = await call('settings.get', {});
      check('configuração persistida no SQLite após reinício', settings.security.maxConcurrentRuns === 3, settings.security.maxConcurrentRuns);
      const projects = await call('projects.list', {});
      check('projeto persistido após reinício', projects.some((p) => p.name === 'Projeto smoke'), projects.length);
      const workflows = await call('workflows.list', {});
      check('workflow persistido após reinício', workflows.length >= 1, workflows.length);
      document.querySelector('[data-testid="nav-item"][data-label="Projetos"]').click();
      const row = await waitFor(() => [...document.querySelectorAll('[data-testid="project-row"]')].find((e) => e.textContent.includes('Projeto smoke')));
      check('projeto aparece na interface', !!row);

      const byText = (sel, text) => [...document.querySelectorAll(sel)].find((e) => e.textContent.trim() === text);
      row.click();
      (await waitFor(() => byText('[role="tab"]', 'Revisão de alterações'))).click();
      const fileItem = await waitFor(() => [...document.querySelectorAll('.review-files .select-item')].find((e) => e.textContent.includes('leia-me.txt')));
      check('revisão: alteração pendente listada', !!fileItem);
      fileItem.click();
      const diffShown = await waitFor(() => [...document.querySelectorAll('.review-diff .diff-line')].some((l) => l.textContent.includes('versão alterada')));
      check('revisão: diff exibido', diffShown, document.querySelector('.review-diff')?.textContent.slice(0, 200));
      (await waitFor(() => byText('[data-testid="review-actions"] button', 'Aceitar'))).click();
      const accepted = await waitFor(() => byText('[data-testid="review-actions"] button', 'Aceito'));
      check('revisão: arquivo aceito pela interface (git add)', !!accepted);
      const diffAfter = await waitFor(() => [...document.querySelectorAll('.review-diff .diff-line')].some((l) => l.textContent.includes('versão alterada')));
      check('revisão: diff continua exibido após aceitar', diffAfter, document.querySelector('.review-diff')?.textContent.slice(0, 200));
      const project = projects.find((p) => p.name === 'Projeto smoke');
      const audit = await call('projects.audit', { id: project.id, limit: 5 });
      check('revisão: ação registrada na auditoria', audit.some((e) => e.action === 'review.accept' && e.target === 'leia-me.txt' && e.outcome === 'ok'), audit);
    }
  } catch (err) {
    check('exceção', false, String(err && err.message || err));
  }
  return checks;
})`;

interface SmokeCheck {
  name: string;
  ok: boolean;
  detail: unknown;
}

const SMOKE_SECRET_REF = 'smoke-check';
const SMOKE_SECRET_VALUE = 'valor-de-teste-do-smoke';

/** Cofre real do SO, no processo principal: grava no setup e decifra no verify (após reinício). */
async function secretStoreChecks(db: AgentStudioDatabase, phase: string): Promise<SmokeCheck[]> {
  const checks: SmokeCheck[] = [];
  try {
    const available = await db.secrets.isAvailable();
    checks.push({ name: 'cofre do SO disponível (safeStorage assíncrono)', ok: available, detail: null });
    if (!available) return checks;
    if (phase === 'setup') {
      await db.secrets.put(SMOKE_SECRET_VALUE, SMOKE_SECRET_REF);
      const raw = db.sql.get<{ ciphertext: Uint8Array }>('SELECT ciphertext FROM secrets WHERE ref = ?', SMOKE_SECRET_REF);
      const leaked = !raw || Buffer.from(raw.ciphertext).includes(SMOKE_SECRET_VALUE);
      checks.push({ name: 'segredo gravado somente cifrado', ok: !leaked, detail: raw?.ciphertext.byteLength ?? null });
    } else {
      const value = await db.secrets.get(SMOKE_SECRET_REF);
      checks.push({ name: 'segredo decifrado após reinício', ok: value === SMOKE_SECRET_VALUE, detail: null });
      db.secrets.delete(SMOKE_SECRET_REF);
    }
  } catch (err) {
    checks.push({ name: 'cofre do SO', ok: false, detail: err instanceof Error ? err.message : String(err) });
  }
  return checks;
}

export async function runSmoke(win: BrowserWindow, outFile: string, db: AgentStudioDatabase): Promise<void> {
  const cfg = { phase: process.env.AGENT_STUDIO_SMOKE_PHASE ?? 'setup', projectPath: process.env.AGENT_STUDIO_SMOKE_PROJECT ?? '' };
  let result: { ok: boolean; checks: SmokeCheck[]; error?: string };
  try {
    if (win.webContents.isLoading()) await new Promise<void>((resolve) => win.webContents.once('did-finish-load', () => resolve()));
    const rendererChecks = (await win.webContents.executeJavaScript(`${RENDERER_SCRIPT}(${JSON.stringify(cfg)})`, true)) as SmokeCheck[];
    const checks = [...rendererChecks, ...(await secretStoreChecks(db, cfg.phase))];
    result = { ok: rendererChecks.length > 0 && checks.every((c) => c.ok), checks };
  } catch (err) {
    result = { ok: false, checks: [], error: err instanceof Error ? err.message : String(err) };
  }
  const shotsDir = process.env.AGENT_STUDIO_SMOKE_SHOTS;
  if (shotsDir && result.ok) {
    try {
      await captureScreens(win, shotsDir);
    } catch (err) {
      result.error = `Falha ao capturar telas: ${err instanceof Error ? err.message : String(err)}`;
    }
  }
  writeFileSync(outFile, JSON.stringify(result, null, 2), 'utf8');
  app.exit(result.ok ? 0 : 1);
}

/** Captura telas reais da janela para documentação (opcional). */
async function captureScreens(win: BrowserWindow, dir: string): Promise<void> {
  mkdirSync(dir, { recursive: true });
  win.setContentSize(1440, 900);
  const shots: { file: string; script: string; delayMs?: number }[] = [
    { file: 'dashboard.png', script: `document.querySelector('[data-testid="nav-item"][data-label="Dashboard"]').click()` },
    { file: 'projetos.png', script: `document.querySelector('[data-testid="nav-item"][data-label="Projetos"]').click()` },
    {
      file: 'revisao.png',
      script: `document.querySelector('[data-testid="project-row"]')?.click();
        setTimeout(() => [...document.querySelectorAll('[role="tab"]')].find((t) => t.textContent.trim() === 'Revisão de alterações')?.click(), 200);
        setTimeout(() => document.querySelector('.review-files .select-item')?.click(), 1200)`,
      delayMs: 3500,
    },
    {
      file: 'workflow-editor.png',
      script: `document.querySelector('[data-testid="nav-item"][data-label="Workflows"]').click(); setTimeout(() => document.querySelector('.card-button')?.click(), 300)`,
    },
    { file: 'integracoes.png', script: `document.querySelector('[data-testid="nav-item"][data-label="Integrações"]').click()` },
  ];
  for (const shot of shots) {
    await win.webContents.executeJavaScript(`${shot.script}; true`, true);
    await new Promise((r) => setTimeout(r, shot.delayMs ?? 1500));
    const image = await win.webContents.capturePage();
    writeFileSync(path.join(dir, shot.file), image.toPNG());
  }
}
