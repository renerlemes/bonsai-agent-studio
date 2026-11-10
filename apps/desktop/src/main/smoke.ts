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
    const statusVersion = await waitFor(() => {
      const el = document.querySelector('[data-testid="status-version"]');
      return el && el.textContent.trim() === 'v' + info.version ? el : null;
    });
    const statusBar = document.querySelector('.status-bar');
    const barBox = statusBar?.getBoundingClientRect();
    const versionBox = statusVersion?.getBoundingClientRect();
    check(
      'barra de status: versão no canto direito',
      !!statusVersion && !!barBox && !!versionBox && barBox.width >= window.innerWidth - 2 && versionBox.right >= barBox.right - 20 && versionBox.left > barBox.left + barBox.width / 2,
      statusVersion ? statusVersion.textContent.trim() : null,
    );

    const navLabels = () => [...document.querySelectorAll('[data-testid="nav-item"]')].map((n) => n.getAttribute('data-label'));
    const projectNav = ['Board', 'Tarefas', 'Integrações', 'Agentes', 'Skills', 'MCP', 'Workflows', 'Execuções', 'Configurações'];
    const initialNav = navLabels();
    check('sem projeto: menu superior vazio', initialNav.length === 0, initialNav);
    check('sem projeto: seções do projeto ocultas', projectNav.every((label) => !initialNav.includes(label)));
    check(
      'Configurações, Assistentes e Integrações fora do menu superior',
      !initialNav.some((label) => ['Configurações', 'Assistentes', 'Integrações'].includes(label)),
    );
    check('navegar: Dashboard', !!(await waitFor(() => { const e = document.querySelector('[data-testid="page-title"]'); return e && e.textContent.trim() === 'Dashboard' ? e : null; })));
    const settingsBtn = document.querySelector('[data-testid="status-settings"]');
    const sep = document.querySelector('[data-testid="status-sep"]');
    const settingsBox = settingsBtn?.getBoundingClientRect();
    const sepBox = sep?.getBoundingClientRect();
    const versionAfter = document.querySelector('[data-testid="status-version"]')?.getBoundingClientRect();
    check(
      'barra de status: configurações à esquerda da versão, com separador',
      !document.querySelector('[data-testid="status-assistants"]') && !document.querySelector('[data-testid="status-integrations"]')
        && !!settingsBtn && !!sep && !!settingsBox && !!sepBox && !!versionAfter
        && settingsBox.right <= sepBox.left + 1
        && sepBox.right <= versionAfter.left + 1
        && sepBox.height >= 8 && sepBox.width <= 2,
    );
    const openStatus = async (btn, title) => {
      btn?.click();
      return waitFor(() => {
        const e = document.querySelector('[data-testid="page-title"]');
        return e && e.textContent.trim() === title ? e : null;
      });
    };
    check('navegar: Configurações pelo ícone da barra de status', !!(await openStatus(settingsBtn, 'Configurações')));
    const settingsNav = () => [...document.querySelectorAll('[data-testid="settings-nav"]')].map((n) => n.textContent.trim());
    const settingsKickers = () => [...document.querySelectorAll('[data-testid="settings-kicker"]')].map((n) => n.textContent.trim());
    check(
      'configurações: menu Sistema em ordem alfabética',
      settingsKickers()[0] === 'Sistema' && settingsNav().slice(0, 6).join('|') === 'Aparência|Assistentes|Banco de dados|Projetos|Segurança|Sobre',
      settingsNav(),
    );
    check(
      'configurações: Biblioteca com Agentes, Skills, MCP e Integrações',
      settingsKickers()[1] === 'Biblioteca' && settingsNav().slice(6).join('|') === 'Agentes|Integrações|MCP|Skills',
      settingsKickers(),
    );
    check('configurações: Aparência é a página inicial', !!(await waitFor(() => {
      const panel = document.querySelector('[data-testid="settings-panel"][data-section="appearance"]');
      return panel && panel.textContent.includes('Tema') ? panel : null;
    })));
    document.querySelector('[data-testid="settings-nav"][data-section="projects"]')?.click();
    check('configurações: Projetos deixa o menu superior oculto', !!(await waitFor(() => {
      const box = document.querySelector('[data-testid="show-project-top-menu"]');
      const panel = document.querySelector('[data-testid="settings-panel"][data-section="projects"]');
      return box instanceof HTMLInputElement && !box.checked && panel && panel.textContent.includes('Mostrar menu superior ao selecionar um projeto') ? box : null;
    })));
    document.querySelector('[data-testid="settings-nav"][data-section="security"]')?.click();
    check('configurações: abre Segurança', !!(await waitFor(() => {
      const panel = document.querySelector('[data-testid="settings-panel"][data-section="security"]');
      return panel && panel.textContent.includes('Permissão máxima de agentes') ? panel : null;
    })));
    document.querySelector('[data-testid="settings-nav"][data-section="about"]')?.click();
    check('configurações: abre Sobre', !!(await waitFor(() => {
      const panel = document.querySelector('[data-testid="settings-panel"][data-section="about"]');
      return panel && panel.textContent.includes('Versão') ? panel : null;
    })));
    document.querySelector('[data-testid="settings-nav"][data-section="assistants"]')?.click();
    check('configurações: abre Assistentes', !!(await waitFor(() => {
      const panel = document.querySelector('[data-testid="settings-panel"][data-section="assistants"]');
      return panel && panel.textContent.includes('Codex CLI') && panel.textContent.includes('Gemini CLI') && (panel.textContent.includes('Instalar') || panel.textContent.includes('Remover')) ? panel : null;
    })));
    document.querySelector('[data-testid="settings-nav"][data-section="agents"]')?.click();
    check('configurações: abre Agentes globais', !!(await waitFor(() => {
      const panel = document.querySelector('[data-testid="settings-panel"][data-section="agents"]');
      return panel && panel.textContent.includes('Agentes globais') ? panel : null;
    })));
    document.querySelector('[data-testid="settings-nav"][data-section="skills"]')?.click();
    check('configurações: abre Skills globais', !!(await waitFor(() => {
      const panel = document.querySelector('[data-testid="settings-panel"][data-section="skills"]');
      return panel && panel.textContent.includes('Skills globais') ? panel : null;
    })));
    document.querySelector('[data-testid="settings-nav"][data-section="mcp"]')?.click();
    check('configurações: abre MCP globais', !!(await waitFor(() => {
      const panel = document.querySelector('[data-testid="settings-panel"][data-section="mcp"]');
      return panel && panel.textContent.includes('MCP globais') ? panel : null;
    })));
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
      window.dispatchEvent(new Event('agent-studio:reload-projects'));
      const createdItem = await waitFor(() => [...document.querySelectorAll('[data-testid="tree-project"]')].find((e) => e.textContent.includes('Projeto smoke')));
      check('árvore: projeto criado aparece na lista', !!createdItem);
      if (createdItem) createdItem.click();
      await waitFor(() => document.querySelector('[data-testid="page-title"]')?.textContent.trim() === 'Tarefas');
      const openNav = navLabels();
      check('com projeto: menu superior oculto', openNav.length === 0, openNav);
      check('com projeto: título na barra', document.querySelector('[data-testid="project-title"]')?.textContent.trim() === 'Sem grupo · Projeto smoke');
      check('com projeto: título sem link', document.querySelector('[data-testid="project-title"]')?.tagName === 'SPAN');
      check('com projeto: abre Tarefas', document.querySelector('[data-testid="page-title"]')?.textContent.trim() === 'Tarefas');
      const viewLabels = () => [...document.querySelectorAll('[data-testid="board-view"] button')].map((button) => button.textContent.trim());
      check('board: Quadro e Lista', viewLabels().join('|') === 'Quadro|Lista', viewLabels());
      document.querySelector('[data-testid="board-view"] [data-view="list"]')?.click();
      check('board: lista', !!(await waitFor(() => document.querySelector('[data-testid="board-view"][data-mode="list"]') && document.querySelector('.board-list .toolbar input'))));
      document.querySelector('[data-testid="board-view"] [data-view="board"]')?.click();
      check('board: quadro', !!(await waitFor(() => document.querySelector('[data-testid="board-view"][data-mode="board"]') && document.querySelector('.board'))));
      document.querySelector('.brand')?.click();
      check('marca volta ao Dashboard', !!(await waitFor(() => {
        const title = document.querySelector('[data-testid="page-title"]');
        return title && title.textContent.trim() === 'Dashboard' && !document.querySelector('[data-testid="project-title"]') ? title : null;
      })));
      createdItem.click();
      await waitFor(() => document.querySelector('[data-testid="project-title"]'));
      const openProjectSettings = async () => {
        document.querySelector('[aria-label="Opções de Projeto smoke"]')?.click();
        (await waitFor(() => [...document.querySelectorAll('[role="menuitem"]')].find((item) => item.textContent.trim() === 'Configurações')))?.click();
        await waitFor(() => document.querySelector('[data-testid="project-settings-panel"][data-section="general"]'));
      };
      await openProjectSettings();
      const projectSections = () => [...document.querySelectorAll('[data-testid="project-settings-nav"]')].map((item) => item.textContent.trim());
      check(
        'projeto: menu em ordem alfabética',
        projectSections().join('|') === 'Agentes|Execuções|Geral|Integrações|MCP|Skills|Workflows',
        projectSections(),
      );
      const sectionTitle = { agents: 'Agentes', skills: 'Skills', mcp: 'MCP', workflows: 'Workflows', runs: 'Execuções', integrations: 'Integrações' };
      for (const id of Object.keys(sectionTitle)) {
        document.querySelector('[data-testid="project-settings-nav"][data-section="' + id + '"]')?.click();
        const heading = await waitFor(() => {
          const title = document.querySelector('[data-testid="page-title"]');
          return title && title.textContent.trim() === sectionTitle[id] ? title : null;
        });
        check('projeto: ' + sectionTitle[id], !!heading);
      }
      document.querySelector('[data-testid="project-settings-nav"][data-section="workflows"]')?.click();
      (await waitFor(() => byText('button', 'Novo Workflow'))).click();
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
      document.querySelector('[aria-label="Opções de Projeto smoke"]')?.click();
      (await waitFor(() => [...document.querySelectorAll('[role="menuitem"]')].find((item) => item.textContent.trim() === 'Configurações')))?.click();
      const opened = await waitFor(() => {
        const title = document.querySelector('[data-testid="page-title"]');
        const name = document.querySelector('[data-testid="project-settings"]');
        return title && title.textContent.trim() === 'Configurações' && name && name.textContent.includes('Projeto smoke') ? name : null;
      });
      check('projeto aparece na interface', !!opened);

      const byText = (sel, text) => [...document.querySelectorAll(sel)].find((e) => e.textContent.trim() === text);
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

      const sidebar = document.querySelector('.sidebar');
      const looseAdd = [...(sidebar?.querySelectorAll('button') ?? [])].some((b) => b.textContent.trim() === 'Adicionar pasta…');
      check('árvore: pasta só pode ser adicionada dentro de um grupo', !looseAdd);
      const search = document.querySelector('[aria-label="Pesquisar projeto"]');
      const setSearch = async (value) => {
        const proto = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value');
        proto.set.call(search, value);
        search.dispatchEvent(new Event('input', { bubbles: true }));
      };
      await setSearch('nao-existe-xyz');
      const hidden = await waitFor(() => document.querySelectorAll('[data-testid="tree-project"]').length === 0);
      check('árvore: pesquisa esconde o que não casa', !!search && hidden);
      await setSearch('smoke');
      const treeItem = await waitFor(() => [...document.querySelectorAll('[data-testid="tree-project"]')].find((e) => e.textContent.includes('Projeto smoke')));
      check('árvore: pesquisa filtra enquanto digita', !!treeItem);
      await setSearch('');
      const listed = await waitFor(() => [...document.querySelectorAll('[data-testid="tree-project"]')].find((e) => e.textContent.includes('Projeto smoke')));
      check('árvore: projeto listado sem as tarefas', !!listed && document.querySelectorAll('[data-testid="tree-task"]').length === 0);
      if (listed) listed.click();
      const boardTitle = await waitFor(() => {
        const e = document.querySelector('[data-testid="page-title"]');
        return e && e.textContent.trim() === 'Tarefas' ? e : null;
      });
      check('árvore: clique no projeto abre as tarefas', !!boardTitle);
      const projectTitle = await waitFor(() => document.querySelector('[data-testid="project-title"]'));
      check('barra corresponde ao projeto clicado', !!(projectTitle && projectTitle.textContent.includes('Projeto smoke')));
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
    { file: 'dashboard.png', script: `document.querySelector('.brand')?.click()` },
    { file: 'board.png', script: `document.querySelector('[data-testid="tree-project"]')?.click()` },
    {
      file: 'projetos.png',
      script: `document.querySelector('[aria-label="Opções de Projeto smoke"]')?.click();
        setTimeout(() => [...document.querySelectorAll('[role="menuitem"]')].find((item) => item.textContent.trim() === 'Configurações')?.click(), 200)`,
    },
    {
      file: 'revisao.png',
      script: `[...document.querySelectorAll('[role="tab"]')].find((t) => t.textContent.trim() === 'Revisão de alterações')?.click();
        setTimeout(() => document.querySelector('.review-files .select-item')?.click(), 1000)`,
      delayMs: 3500,
    },
    {
      file: 'workflow-editor.png',
      script: `document.querySelector('[aria-label="Opções de Projeto smoke"]')?.click();
        setTimeout(() => {
          [...document.querySelectorAll('[role="menuitem"]')].find((item) => item.textContent.trim() === 'Configurações')?.click();
          setTimeout(() => {
            document.querySelector('[data-testid="project-settings-nav"][data-section="workflows"]')?.click();
            setTimeout(() => document.querySelector('.workflow-table .task-icon[title="Editar"]')?.click(), 400);
          }, 400);
        }, 200)`,
      delayMs: 2500,
    },
    { file: 'assistants.png', script: `document.querySelector('[data-testid="status-settings"]').click(); setTimeout(() => document.querySelector('[data-testid="settings-nav"][data-section="assistants"]')?.click(), 300)` },
  ];
  for (const shot of shots) {
    await win.webContents.executeJavaScript(`${shot.script}; true`, true);
    await new Promise((r) => setTimeout(r, shot.delayMs ?? 1500));
    const image = await win.webContents.capturePage();
    writeFileSync(path.join(dir, shot.file), image.toPNG());
  }
}
