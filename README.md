# Agent Studio

Aplicativo desktop (Windows primeiro; macOS e Linux depois) para criar agentes de IA, organizar skills, montar workflows visuais e executar agentes de linha de comando (Codex CLI, Claude Code, Gemini CLI, OpenCode) sobre projetos locais, com supervisão de processos, aprovações humanas, histórico e revisão de alterações.

> Estado atual: veja [docs/PROGRESS.md](docs/PROGRESS.md). O que foi testado e o que ainda não foi validado (por exemplo, CLIs reais e APIs reais de Azure DevOps/Linear/Jira) está descrito lá.

![Editor de workflow](docs/screenshots/workflow-editor.png)

## Requisitos

- Windows 10/11 x64 (macOS/Linux: código preparado, ainda não testado)
- Node.js **24** ou superior (`node --version`)
- pnpm **12** (`npm i -g pnpm`; o projeto declara `packageManager: pnpm@12.15.0`)
- Git (opcional, necessário para revisão de alterações)
- Para executar agentes: a CLI correspondente instalada e autenticada por você. Em Assistentes, Codex CLI e Gemini CLI instalam pelo npm, e o Claude Code pelo instalador nativo do Windows ([quickstart](https://code.claude.com/docs/en/quickstart)), que inclui `%USERPROFILE%\.local\bin` no PATH do usuário, sem terminal. No Codex e no Claude Code, Autenticar executa `codex login` e `claude auth login`. A confirmação da conta abre no navegador. OpenCode segue a documentação oficial. O Agent Studio não vê a senha nem grava o token.

## Instalação

```powershell
git clone <repo> agent-studio
cd agent-studio
pnpm install
```

O pnpm só executa scripts de instalação dos pacotes liberados em `pnpm-workspace.yaml` (`allowBuilds`: electron, esbuild, electron-winstaller). Se o binário do Electron não tiver sido baixado (erro "Electron failed to install correctly"), rode:

```powershell
node apps/desktop/node_modules/electron/install.js
```

## Executar

```powershell
pnpm dev        # Vite (renderer) + esbuild em watch (main/preload) + Electron
```

Ou com o build de produção:

```powershell
pnpm build      # gera apps/desktop/dist
pnpm start      # abre o Electron com o build
```

Os dados ficam em `%APPDATA%\Agent Studio\agent-studio.db` (SQLite). Para usar outro diretório: `$env:AGENT_STUDIO_DATA_DIR = "C:\caminho"`.

### Runtime headless (CLI)

```powershell
pnpm headless --help
pnpm headless status                                    # detecta CLIs instaladas
pnpm headless workflows                                 # usa o banco do app desktop
pnpm headless run --workflow <id> --project <id>        # executa e mostra eventos
pnpm headless validate templates/workflows/implement-review-approve.json
```

## Testes

```powershell
pnpm typecheck  # tsc --noEmit em todos os pacotes (turbo)
pnpm test       # Vitest: unidade + integração (SQLite real, processos reais, git real)
pnpm check      # typecheck + testes
```

Teste de fumaça da aplicação real (abre o Electron, percorre a navegação e usa o IPC de ponta a ponta, reinicia e verifica a persistência):

```powershell
pnpm build
pnpm --filter @agent-studio/desktop smoke              # build de desenvolvimento
node apps/desktop/scripts/smoke.mjs --packaged          # executável empacotado (após dist:win)
```

## Gerar o instalador Windows

```powershell
pnpm dist:win   # apps/desktop/release/Agent-Studio-Setup-<versão>-x64.exe (NSIS, não assinado)
```

Assinatura de código e atualização automática ainda não estão configuradas; o plano está em [docs/DISTRIBUTION.md](docs/DISTRIBUTION.md).

## Documentação

- [docs/ROADMAP.md](docs/ROADMAP.md): fases, critérios de aceite e status
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): arquitetura, segurança e limites do isolamento
- [docs/PROGRESS.md](docs/PROGRESS.md): o que foi feito, testes executados, falhas e próximo passo
- [docs/DISTRIBUTION.md](docs/DISTRIBUTION.md): instalador, assinatura e auto-update
- [AGENTS.md](AGENTS.md): regras permanentes de desenvolvimento
