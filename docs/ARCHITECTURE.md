# Arquitetura

Monorepo. O aplicativo desktop e um CLI sem interface usam os mesmos pacotes. A regra de negócio fica nos pacotes, sem Electron e sem React.

## Pastas

```
apps/desktop              aplicativo Electron
├─ main                   janela, IPC e acesso ao sistema
├─ preload                ponte entre a janela e o processo principal
└─ renderer               interface React

apps/runtime              CLI sem interface, com os mesmos pacotes do desktop

packages/contracts        tipos e validação (zod) compartilhados
packages/persistence      banco SQLite, migrações e repositórios
packages/config           política de segurança; cada camada só restringe a anterior
packages/workflow-engine  executa o grafo de um workflow
packages/agent-runtime    sobe e controla os processos dos agentes
packages/agent-adapters   fala com Codex, Claude Code, Cursor e OpenCode
packages/tool-registry    catálogo de ferramentas e checagem de comandos
packages/integrations     leitura de tarefas no Azure DevOps, Linear e Jira
packages/orchestrator     junta os pacotes acima em serviços usados pelo desktop e pelo CLI
packages/testing          dublês de teste, como o fake Codex
```

Skills e tarefas não têm pacote próprio. O tipo fica em `contracts`, a gravação em `persistence` e o uso em `orchestrator`.

## Como as partes se ligam

A interface só apresenta dados. Ela chama o preload, que expõe uma lista fixa de canais e não tem API do Node. O processo principal valida cada chamada e usa o orchestrator.

Os outros pacotes são peças separadas: banco, workflow, processos, adapters e integrações. O orchestrator monta essas peças em serviços, como iniciar uma execução ou sincronizar tarefas. O desktop e o CLI chamam o mesmo serviço.

Esse serviço roda dentro do processo principal do Electron e, no CLI, dentro do processo do Node. Não há um processo de runtime separado.

O chat usa o `ChatService` do orchestrator. Ele roda a CLI escolhida na pasta do projeto e manda os eventos para a interface. Ao abrir uma conversa nova, o serviço lê a configuração global `chatCreatesTask`: com `true`, a primeira mensagem cria uma tarefa local na coluna definida nas configurações do projeto (histórico em `task_conversations`/`task_messages`); com `false` (padrão), a conversa fica em `chat_threads`/`chat_thread_messages`, sem tarefa. As abas abertas dessas conversas (`chat_threads.is_open`) são reabertas ao iniciar o chat do projeto. Fechar a aba só marca a conversa como fechada (canal `chat.setOpen`): ela continua no histórico do projeto, de onde pode ser reaberta ou excluída (`chat.delete`). Cada mensagem leva o histórico no prompt, ou retoma a sessão da CLI quando possível. Agente pode ler e alterar arquivos do projeto. Plano e Perguntar rodam em somente leitura: Perguntar só responde no chat, e Plano grava a resposta num único markdown em `bonsai-agent-studio/plans`, sem a CLI alterar os outros arquivos.

A página Arquivos usa os canais `git.*`, que chamam o `git` do sistema na pasta do projeto (`ProcessSupervisor`, sem shell). Ela separa staged e unstaged pelo `git status --porcelain`, mostra o diff de cada lado e permite `stage`, `unstage` e descartar as alterações unstaged (`git restore --worktree` ou `git clean -f` para não rastreado). Cada ação fica no `audit_log`. Descartar pede confirmação e é recusado enquanto houver execução ativa no projeto. Na área de commit é possível trocar de branch ou criar um novo (`git.branches`, `git.checkout` via `git switch`); a troca também é auditada e recusada com execução ativa.

## Banco e segredos

O banco é SQLite pelo `node:sqlite` do Node 24, já incluso no Electron 45. Não há módulo nativo para recompilar. Cada conta de assistente fica em `assistant_accounts`, com a pasta `assistant-accounts/<id>` no diretório de dados. Codex usa `CODEX_HOME` e Claude Code usa `CLAUDE_CONFIG_DIR` nessa pasta; o token continua só nos arquivos da CLI. O consumo de cada turno fica em `usage_events`: tokens e, quando a CLI informa, o custo em dólares. A página de Consumo lê só essa tabela.

Segredos só entram no banco cifrados, pelo cofre do sistema (`safeStorage` no Electron). O CLI não tem esse cofre.

Uma integração importada para um projeto vira uma cópia dessa conexão, com o próprio segredo cifrado. Editar a cópia não altera a integração global.

A conversa de uma tarefa fica nesse banco: as mensagens, o assistente, o modelo e o id da sessão da CLI. Ela permanece se o tipo de execução mudar e some só quando a tarefa é excluída. O mesmo assistente retoma a sessão da CLI; trocar de assistente continua a partir do histórico gravado.

## Segurança

- A janela isola a interface: `contextIsolation`, sem `nodeIntegration`, com `sandbox`.
- Todo IPC passa por um canal, com a entrada validada por zod.
- A configuração do projeto só aperta a política global.
- A pasta do projeto não é uma sandbox. Agentes e comandos rodam com o usuário do sistema. Arquivo e rede ficam limitados pela sandbox da própria CLI do agente.
- Processos de agente e de comando sobem sem shell.

## Build

A interface é empacotada com Vite. O processo principal e o preload são empacotados com esbuild, em CommonJS (`apps/desktop/scripts/build-main.mjs`).

## Distribuição

`pnpm dist:win` gera o instalador NSIS em `apps/desktop/release/`. O workflow `.github/workflows/release.yml` é manual e publica Windows (x64 e ARM64), Linux x64 (AppImage e deb) e macOS (x64 e ARM64) numa GitHub Release. Ainda não foi executado. O gatilho `push` na `main` está comentado; só o `workflow_dispatch` está ativo.

A versão publicada é semver (`major.minor.patch`): major.minor vem de `RELEASE_MAJOR_MINOR` no workflow (alterado à mão) e o patch é o maior das tags `vMAJOR.MINOR.*` mais 1 (começa em 0). Ela é gravada no `package.json` do desktop antes do build. A data do instalador (`BUILD_DATE`) vai em `build-stamp.json` (`builtAt`) e é mostrada em Configurações > Sobre; a data da versão disponível vem do `releaseDate` do `latest.yml`. Atualizar o instalador não apaga o banco de dados: o esquema evolui só por migrações aditivas. O aplicativo empacotado consulta as releases do GitHub 15 segundos depois de abrir e a cada 6 horas (`apps/desktop/src/main/updater.ts`). Se há versão mais nova, mostra uma notificação e um ponto no ícone de Configurações. O download e a instalação são feitos em Configurações > Sobre. Em desenvolvimento a verificação e o download usam o mesmo feed do GitHub; o `dev-app-update.yml` exigido pelo electron-updater é gerado na pasta de dados do app, sem arquivo no repositório.

Não há assinatura nem notarização. No Windows o SmartScreen avisa editor desconhecido. A atualização automática usa electron-updater e, no Windows, depende de build assinado. No macOS falta notarização. No Linux, o cofre de segredos depende de libsecret ou kwallet.
