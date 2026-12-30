# Bonsai Agent Studio

Aplicativo desktop (Windows primeiro; macOS e Linux depois) para criar agentes de IA, organizar skills, montar workflows visuais e executar agentes de linha de comando (Codex CLI, Claude Code, Cursor, OpenCode) sobre projetos locais, com supervisão de processos, aprovações humanas, histórico e revisão de alterações.

> Arquitetura, segurança e distribuição: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Requisitos

- Windows 10/11 x64 (macOS/Linux: código preparado, ainda não testado)
- Node.js **24** ou superior (`node --version`)
- pnpm **12** (`npm i -g pnpm`; o projeto declara `packageManager: pnpm@12.15.0`)
- Git (opcional, necessário para revisão de alterações)
- Para executar agentes: a CLI correspondente instalada e autenticada por você. Em Assistentes, o Codex CLI instala pelo npm, e o Claude Code pelo instalador nativo do Windows ([quickstart](https://code.claude.com/docs/en/quickstart)), que inclui `%USERPROFILE%\.local\bin` no PATH do usuário, sem terminal. No Codex e no Claude Code, Autenticar executa `codex login` e `claude auth login`. A confirmação da conta abre no navegador. O Bonsai Agent Studio não vê a senha nem grava o token.

## Instalação

```powershell
git clone <repo> bonsai-agent-studio
cd bonsai-agent-studio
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

Os dados ficam em `%APPDATA%\Bonsai Agent Studio\bonsai-agent-studio.db` (SQLite). Para usar outro diretório: `$env:BONSAI_AGENT_STUDIO_DATA_DIR = "C:\caminho"`.

### Runtime headless (CLI)

```powershell
pnpm headless --help
pnpm headless status                                    # detecta CLIs instaladas
pnpm headless workflows                                 # usa o banco do app desktop
pnpm headless run --workflow <id> --project <id>        # executa e mostra eventos
pnpm headless validate templates/workflows/implement-review-approve.json
```

## Verificação de tipos

```powershell
pnpm typecheck  # tsc --noEmit em todos os pacotes (turbo)
pnpm check      # o mesmo que typecheck
```

## Gerar o instalador Windows

```powershell
pnpm dist:win   # apps/desktop/release/Bonsai-Agent-Studio-Setup-<versão>-x64.exe (NSIS, não assinado)
```

Assinatura de código ainda não está configurada. O instalador e a atualização estão em [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Documentação

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): arquitetura, segurança, isolamento e distribuição
- [AGENTS.md](AGENTS.md): regras permanentes de desenvolvimento
