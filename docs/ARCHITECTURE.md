# Arquitetura

## Visão geral

```
apps/desktop (Electron)
├─ main      → compõe serviços, IPC validado, janela endurecida, safeStorage
├─ preload   → ponte mínima (allowlist de canais), sem APIs do Node
└─ renderer  → React + React Flow (somente apresentação; fala via window.agentStudio)

apps/runtime → host headless (CLI) usando os mesmos pacotes

packages/
├─ contracts        tipos e schemas zod (domínio, workflow, execução, integrações, IPC)
├─ persistence      SQLite (node:sqlite), migrações, repositórios, SecretStore cifrado
├─ workflow-engine  validação de grafos, máquina de estados, executor DAG
├─ agent-runtime    ProcessSupervisor, resolução de executáveis, redação de segredos, locks
├─ agent-adapters   Codex, Claude Code, Gemini CLI, OpenCode (protocolos documentados)
├─ tool-registry    catálogo de ferramentas e avaliação de comandos (allowlist/sensíveis)
├─ config           precedência global → arquivo do repositório → projeto (só restringe)
├─ integrations     Azure DevOps, Linear, Jira (leitura)
├─ orchestrator     RuntimeService, TaskSyncService, git, templates
└─ testing          dublês de teste (fake Codex) e utilitários
```

O runtime roda **dentro do processo principal do Electron** como biblioteca sem UI (`RuntimeService`). O mesmo código roda no `apps/runtime` (CLI). Não há um processo de runtime separado nesta fase, o que mantém a superfície IPC menor e simplifica o empacotamento. Se o isolamento de falhas exigir, o `RuntimeService` pode ser movido para um `utilityProcess` sem mudar os pacotes.

### Desvios em relação ao plano inicial

- `electron-vite` não foi usado: main/preload são empacotados com esbuild (`apps/desktop/scripts/build-main.mjs`) e o renderer com Vite.
- SQLite via `node:sqlite` (embutido no Node 24 do Electron 45, verificado com SQLite 3.53.4): sem módulo nativo, sem recompilação.
- Skills e Central de tarefas não têm pacotes próprios; ficam em `contracts` + `persistence` + `orchestrator`.
- O pacote `orchestrator` compõe os serviços (não previsto no plano original).

## Fluxo de uma execução

1. A interface chama `runs.start` (IPC) → `RuntimeService.startRun`.
2. O workflow é revalidado com a **política efetiva** do projeto; o grafo é congelado na execução (`workflow_runs.graph_json`, versão referenciada).
3. `WorkflowExecutor` percorre o DAG: nós prontos rodam em paralelo até `maxParallel`; o semáforo global limita execuções simultâneas.
4. Nó `agent`: permissão efetiva (mínimo entre agente e política) → skills + instruções + prompt renderizado → lock do workspace → `runAgentProcess` (adapter + ProcessSupervisor) → eventos normalizados → arquivos alterados via git.
5. Nó `command`: `evaluateCommand` (allowlist, padrões sensíveis) → aprovação humana se sensível → `cwd` restrito ao projeto → execução sem shell.
6. Cada transição e evento é gravado (`node_runs`, `run_events` com `seq`) e transmitido ao renderer (`run.event`, `run.updated`).

## Estados

- **Execução/nó:** `PENDING → STARTING → RUNNING → (WAITING_INPUT | WAITING_APPROVAL) → SUCCEEDED | FAILED | CANCELLED | TIMED_OUT`; nós também `SKIPPED`. Transições validadas por `StateMachine` (`RUN_TRANSITIONS`/`NODE_TRANSITIONS`).
- **Processo do SO** (`ProcessState`) e **status de negócio da tarefa** (`TaskStatus`) são separados do estado de execução.
- **Reinício:** execuções ativas ficam marcadas como interrompidas (`run.interrupted`). O usuário escolhe *Retomar* (nós concluídos são preservados; nós em andamento seguem `onInterrupt: fail|rerun`; aprovações de nós `approval` voltam a aguardar) ou *Cancelar*.

## Persistência

Tabelas: `settings`, `projects`, `agent_definitions`, `skill_definitions`, `skill_versions`, `agent_skills`, `agent_tools`, `workflow_definitions`, `workflow_versions`, `workflow_runs`, `node_runs`, `run_events`, `approvals`, `tasks`, `external_projects`, `external_tasks`, `task_sync_events`, `integration_connections`, `secrets`. Chaves estrangeiras ativas, WAL, migrações em transação.

## Segurança

### Electron
- `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, `webSecurity: true`.
- CSP estrita no build de produção (`default-src 'none'; script-src 'self'; …`).
- Navegação externa e `window.open` bloqueados (links `https://` abrem no navegador do sistema); `<webview>` bloqueado; permissões (câmera, notificações…) negadas.
- IPC: um único canal `invoke`; o preload só aceita canais da allowlist; o main valida a origem do frame e a entrada (zod) e devolve `IpcResult` sem stack trace, com segredos redigidos.

### Processos
- `ProcessSupervisor` usa sempre `shell: false`. Shims `.cmd` do npm são resolvidos para `node <script>` ou `.exe`; shims desconhecidos são recusados (`UnsupportedLauncherError`), pois executar `.cmd` exige `cmd.exe`.
- Prompts vão por **stdin** quando a CLI suporta (Codex, Claude, Gemini), evitando injeção via argv. O OpenCode exige o prompt como argumento (passado como argumento literal, sem shell).
- Ambiente dos filhos: variáveis com aparência de segredo são removidas, exceto as liberadas pelo adapter para autenticação.
- Saída redigida (segredos conhecidos + padrões de tokens) antes de ir para o banco/UI; limite de bytes por processo.
- Cancelamento/timeout encerram a árvore (`taskkill /T /F` no Windows; grupo de processos em POSIX, ainda não testado em macOS/Linux).

### Segredos
- `SecretStore` grava apenas texto cifrado (BLOB) via `SecretCipher` (assíncrono); no app, a cifra é a API assíncrona do `safeStorage` do Electron (`encryptStringAsync`/`decryptStringAsync`, DPAPI no Windows). Quando o SO sinaliza `shouldReEncrypt` (rotação de chave), o segredo é recifrado na leitura. Dados gravados pela API síncrona antiga continuam legíveis. Sem armazenamento seguro disponível, salvar credenciais falha (`SecretStorageUnavailableError`); não há fallback em texto simples.
- Revisão de alterações: aceitar = `git add -A -- <arquivo>` (não altera conteúdo); rejeitar = `git restore --source=HEAD --staged --worktree` (rastreados, incluindo origem de renomeações) ou `git clean -f` (não rastreados), sempre após confirmação. Só arquivos presentes no `git status` atual são aceitos, caminhos passam por `resolveInside` e o git roda com `--literal-pathspecs`. Bloqueado enquanto houver execução ativa no projeto. Cada tentativa (sucesso ou erro) é registrada em `audit_log`.
- O CLI headless não tem acesso ao `safeStorage`, portanto integrações não funcionam nele.

### Políticas e precedência
`global` → `.agent-studio/config.json` do repositório → configuração local do projeto. Cada camada só restringe: executáveis por interseção, padrões sensíveis por união, `allowCommandNodes` com AND, permissão máxima e concorrência pelo mínimo. Valores que tentam afrouxar a política são ignorados e reportados.

### Limites do isolamento (importante)
- **O diretório do projeto não é uma sandbox.** Agentes e comandos rodam com o usuário do sistema operacional.
- O isolamento de arquivos/rede de um agente depende da sandbox da própria CLI (ex.: `--sandbox read-only|workspace-write` do Codex). O modo "acesso total" desativa essa proteção.
- Nós de comando: sem shell, executável na allowlist e `cwd` dentro do projeto; mas um executável permitido (ex.: `node`, `npm`) pode executar código arbitrário. Desabilite nós de comando (global ou por projeto) quando isso não for aceitável.
- O lock de workspace evita dois agentes escrevendo ao mesmo tempo no mesmo projeto pelo Agent Studio; não impede alterações externas.
- As variáveis `AGENT_STUDIO_DATA_DIR` e `AGENT_STUDIO_SMOKE_*` alteram o comportamento do executável (diretório de dados e modo de teste); quem pode defini-las já tem acesso ao usuário.

## Adapters de agentes

| Adapter | Invocação | Validação |
|---|---|---|
| Codex CLI | `codex exec --json --color never --sandbox <modo> --cd <dir> [--model] [--skip-git-repo-check] -` (stdin) | dublê de teste; CLI real pendente |
| Claude Code | `claude -p --output-format stream-json --verbose [--permission-mode] [--model]` (stdin) | parser testado; CLI real pendente |
| Gemini CLI | `gemini --output-format stream-json --approval-mode <modo>` (stdin) | parser testado; CLI real pendente |
| OpenCode | `opencode run --format json --dir <dir> [--model] <prompt>` + `OPENCODE_PERMISSION` | parser testado; CLI real pendente |

Links oficiais em cada adapter (`docsUrl`). Detecção: executável no PATH (ou caminho configurado), `--version` e verificação de login documentada (ex.: `codex login status`).
