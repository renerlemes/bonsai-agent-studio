# Progresso

Última atualização: 10/11/2026.

## Resumo

O primeiro marco está cumprido: o aplicativo inicia, a navegação funciona, projetos são cadastrados e selecionados, configurações persistem no SQLite, o editor de workflows cria, conecta, valida e salva nós, e os componentes centrais têm testes automatizados. O orquestrador com o adapter do Codex está implementado e testado ponta a ponta com um dublê de teste; **ainda não foi executado com o Codex CLI real**, porque ele não está instalado neste computador.

## Feito

| Área | Estado | Onde |
|---|---|---|
| Monorepo, TypeScript estrito, turbo, Vitest | ✅ | raiz |
| Contratos zod + IPC (allowlist, validação, origem) | ✅ | `packages/contracts`, `apps/desktop/src/main/dispatch.ts`, `src/preload` |
| SQLite com migrações, repositórios, segredos cifrados | ✅ | `packages/persistence` |
| Motor de workflows: validação, máquina de estados, DAG paralelo, retries, timeout, cancelamento, aprovações, condições, retomada | ✅ | `packages/workflow-engine` |
| Process Supervisor (sem shell, shims `.cmd`, árvore de processos, redação) | ✅ Windows · ⏳ macOS/Linux | `packages/agent-runtime` |
| Adapters Codex, Claude Code, Gemini CLI, OpenCode | 🟡 testados com dublê/parsers; CLIs reais não validadas. O Codex que recusa a pasta pede aprovação e, ao aprovar, segue com `--skip-git-repo-check`. Enquanto aguarda, a tarefa fica na mesma coluna com status Aguardando aprovação. Um `.git` que o Git não aceita segue como pasta comum, sem pausa nem aviso | `packages/agent-adapters`, `packages/orchestrator` |
| Política de segurança em camadas (projeto só restringe) | ✅ | `packages/config`, `packages/tool-registry` |
| RuntimeService (execuções, aprovações, recuperação, locks de workspace) | ✅ | `packages/orchestrator` |
| Integrações Azure DevOps (conexão no aplicativo, projeto e time no projeto, sprint no modal da importação, coluna de destino da importação, colunas de estado no projeto, importação seletiva). O modal lista os requisitos da sprint por consulta direta, sem filtro de estado, inclusive as user stories sem task, sem ícone de expandir nesse caso, e as tasks filhas, com campo Título, select de usuário montado pelos responsáveis da sprint (Assigned To), com o nome antes do sobrenome, select de status com várias badges dos estados das user stories, botão Abrir no board no detalhe, em tamanho fixo, em tabela com o ID abrindo o work item, o título quebrando a linha, cabeçalho fixo ao rolar e descrição ao clicar. A listagem não usa System.StateCategory, ausente no Azure DevOps Server (TF51005) | 🟡 testadas com fetch simulado; APIs reais não validadas | `packages/integrations`, `TaskSyncService` |
| App desktop: janela endurecida, árvore de grupos/projetos, Board com colunas por projeto (reordenar pela alça, lápis abre o gerenciamento com visão geral e reordenação na lista, sem o grupo de agente; a tarefa exige tipo de execução (workflow ou agente); o cartão mostra verde em execução, amarelo na aprovação, vermelho no erro e o check verde ao concluir, e o projeto na árvore mostra cada indicador das tarefas em execução, sem repetir o mesmo ícone e sem o check de concluído, sem coluna de adicionar no quadro, Backlog fixa, tarefa nova no rodapé, clique no cartão abre o acompanhamento da execução, com barra de status em pílulas (agente, modelo, tokens de entrada e saída, valor e tempo), o lápis do cartão abre a edição da tarefa, e a lixeira do cartão e a do acompanhamento excluem a tarefa), lista de tarefas na ordem do quadro com o status em badge colorido, a coluna Tipo de execução (Workflow ou Agente e o nome abaixo) e Criada no formato 27/10/2026 13:15h, com hoje, ontem ou há N dias na linha de baixo, execuções do projeto em tabela (tarefa, agente e workflow) com busca; execução da coluna entra na lista com a aba de nós vazia, filtro de status, detalhe em modal e Limpar no cabeçalho, workflows em tabela (nome, descrição e atualização) com ícones de exportar, editar e excluir e botões Importar e Novo Workflow com ícone (Novo Workflow e editar abrem o editor num modal, com o mesmo cabeçalho e os botões Cancelar e Salvar. Excluir um nó pede confirmação. A paleta e o formulário do nó têm a mesma largura. O select de agente lista só os agentes daquele projeto; em Executar, grupo, projeto e tarefa são obrigatórios, nessa ordem e em cascata; iniciar execução permanece no editor, trava a interatividade e pisca a borda do nó em execução), barra de status com Configurações à esquerda da versão, tema escuro. Formulários marcam campo obrigatório com asterisco vermelho e habilitam Salvar só depois do preenchimento | ✅ | `apps/desktop` |
| Projetos, Agentes, Skills, Tarefas, Execuções, Assistentes, Integrações, Configurações do sistema (Sistema, em ordem alfabética: Aparência, Assistentes, Banco de dados, Projetos, Segurança, Sobre; Biblioteca, em ordem alfabética: Agentes, Integrações, MCP e Skills; o ícone de configurações solta o projeto e a barra superior mostra Configurações do Aplicativo; Agentes, Skills, MCP e Integrações usam o botão + Adicionar; em Integrações ele abre o tipo, por enquanto só Tarefas, depois a escolha, por enquanto só Azure DevOps, e a configuração; a lista agrupa por categoria e, vazia, mostra Nenhuma integração; no projeto, o mesmo fluxo de adicionar e a mesma lista, e Editar abre o modal da configuração, com Testar conexão e Excluir no cartão; workflows ficam só no projeto) | ✅ | `apps/desktop/src/renderer/src/pages` |
| Editor de workflow (React Flow), importar/exportar, templates | ✅ | `apps/desktop/src/renderer/src/workflow` |
| Revisão de alterações: diff, aceitar/rejeitar por arquivo, auditoria | ✅ | `packages/orchestrator/src/git.ts`, `ProjectsPage` / `RunsPage` |
| Cofre de segredos na API assíncrona do `safeStorage` (com recifragem) | ✅ | `packages/persistence/src/repositories/secrets.ts`, `apps/desktop/src/main/index.ts` |
| Runtime headless (CLI) | ✅ | `apps/runtime` |
| Instalador Windows (NSIS x64, não assinado; cada build novo abre com banco vazio) | ✅ gerado antes; o reset do banco ainda não foi exercido num instalador | `apps/desktop/electron-builder.yml`, `apps/desktop/src/main/installer-database.ts` |
| Release manual no GitHub (Windows x64/ARM64, Linux x64, macOS x64/ARM64) | 🟡 workflow criado; não executado | `.github/workflows/release.yml` |

## Testes executados (nesta data)

| Comando | Resultado |
|---|---|
| `pnpm typecheck` | 12/12 pacotes sem erros |
| `pnpm test` | 21 arquivos, **149 passaram**, 1 falhou, 1 pulado (symlink, só POSIX). A falha era `instala o Claude Code com o comando do quickstart`: o `spawn` devolvia `EPERM` porque a linha de comando contém o quickstart oficial e o Defender classifica isso como Trojan:Win32/Command.A!ml. O teste deixou de iniciar esse processo. A suíte não foi executada de novo depois dessa mudança |
| `vitest run packages/agent-adapters/src/adapters.test.ts packages/contracts/src/ipc.test.ts` | 22 testes passaram antes do login do Codex. Os casos com CLI falsa para `codex login` e `claude auth login` ainda não foram executados. O login real não foi disparado |
| `tsc -p apps/desktop/tsconfig.json` | sem erros nesta alteração da visão geral das colunas |
| `vitest run apps/desktop/src/renderer/src/column-order.test.ts` | 4 testes passaram (troca com a vizinha, backlog fixo, ordem do rascunho) |
| `pnpm test` | 15 arquivos, **122 testes passaram**, 1 pulado (symlink, só POSIX). Inclui reordenar colunas e a proteção da coluna Backlog |
| `pnpm --filter @agent-studio/desktop smoke` | OK nas duas fases (setup e verify após reinício). Não repetido nesta alteração: o `pnpm dev` está com a janela aberta e o app não abre uma segunda instância |
| `node apps/desktop/scripts/smoke.mjs --packaged` | OK com o executável empacotado (asar) |
| `pnpm dist:win` | gerou `Agent-Studio-Setup-0.1.0-x64.exe` (115,9 MB) |
| `pnpm headless status` | executa; nenhuma CLI de agente encontrada neste computador |

O smoke test abre a janela real do Electron e verifica:

- a ponte exposta e a ausência de Node no renderer;
- ao abrir, nenhum projeto vem selecionado e a barra superior fica vazia; a tela é o Dashboard e a marca Agent Studio volta a esse estado; com um projeto, o padrão mostra o grupo e o nome, em negrito e sem link, abre a tela Tarefas e esconde Board, Tarefas, Integrações, Agentes, Skills, MCP, Workflows, Execuções e Configurações. O interruptor em Projetos, no grupo Sistema, mostra esse menu de novo quando ligado, sem o item Dashboard, e começa desmarcada. O ícone de configurações solta o projeto selecionado e a barra superior mostra Configurações do Aplicativo. A tela Tarefas alterna Quadro e Lista; nos dois modos, a busca, o filtro de coluna, Adicionar Tarefa e Importar Tarefa ficam na mesma linha, e a tabela tem uma margem acima. O formulário da tarefa não tem prioridade. Os formulários têm Cancelar e Salvar. Um select sem registros mostra Nenhum registro.... Configurações do menu de três pontos seleciona o projeto, marca ele na árvore e abre a tela do projeto, com o grupo Projeto em ordem alfabética (Agentes, Execuções, Geral, Integrações, MCP, Skills e Workflows); Geral reúne o que essa tela já mostrava e é a seção inicial. Configurações globais abrem pelo ícone na barra de status, à esquerda da versão. Assistentes fica no menu dessas configurações. Nas configurações do sistema, o menu Sistema abre, em ordem alfabética, Aparência (tema grava ao clicar; seguir o sistema marca o cartão correspondente), Assistentes (Codex CLI e Gemini CLI pelo npm, Claude Code pelo instalador nativo do Windows, que inclui `%USERPROFILE%\.local\bin` no PATH do usuário, Autenticar no Codex executa `codex login` e no Claude Code executa `claude auth login`), Banco de dados (exporta uma cópia SQLite, importa uma cópia no lugar do banco atual e limpa projetos, grupos e o que está ligado a eles; as pastas no disco permanecem), Projetos (checkbox do menu superior, desmarcado por padrão), Segurança e Sobre (ícone ao lado do caminho do banco abre a pasta); a categoria Biblioteca abre Agentes, Skills e MCP globais, com MCP depois de Skills; workflows ficam só no projeto (lista no formato de tarefas; Desenvolvedor e Revisor já vêm como agentes globais; Revisão de código já vem como skill global; Novo Agente abre o formulário em um modal mais largo, só com o modo de permissão e com as skills numa coluna ao lado e os MCP abaixo delas, e a exportação é um ícone na lista; a tela de Agentes do projeto repete essa lista e esse modal, apenas com os agentes do projeto, e ao lado de Importar o select lista os agentes globais das configurações e instalar copia o escolhido para o projeto, junto com as skills de que ele depende; Nova Skill abre o formulário em um modal; JSON inválido de agente só informa que não é válido);
- a rejeição de entrada inválida e de canais fora da allowlist;
- o cadastro e a seleção de projeto e a detecção de repositórios;
- a instalação e validação do template de workflow;
- no editor, pela interface: adicionar nó pela paleta, validar (destaca nós com erro) e salvar;
- após reiniciar: configuração, projeto e workflow persistidos e o projeto visível na interface;
- cofre real do SO (`safeStorage` assíncrono/DPAPI): segredo gravado só cifrado no setup e decifrado após o reinício;
- revisão pela interface num repositório git real: alteração listada, diff exibido, botão Aceitar (`git add`) e registro na auditoria;
- árvore de projetos: o projeto aparece sem tarefas, a pesquisa filtra ao digitar e o clique abre o Board daquele projeto. A pasta só é adicionada dentro de um grupo. O grupo novo abre pelo ícone + do título (“Adicionar um grupo”) e já entra na lista no modo de renomear, com o texto selecionado. Renomear um grupo ou projeto seleciona o texto no próprio lugar. Um projeto recém-adicionado abre na lista com o nome selecionado para renomear, e esse modo permanece depois da escolha da pasta. O menu do projeto (Renomear, Abrir pasta, Configurações, Excluir e Mover para) abre a pasta, as configurações e exclui o cadastro. Arrastar o projeto para outro grupo também muda o grupo.

Testes de integração relevantes:

- Execução ponta a ponta com o dublê do Codex e git real: arquivos alterados, falha, cancelamento, aprovação/rejeição de comando sensível, executável bloqueado, recuperação após reinício.
- Comando real (`node`) com aprovação via CLI headless.
- Shim `.cmd` real no Windows com argumentos hostis (`a b`, `&calc`, `"x"`) passados literalmente.
- Credencial de integração gravada apenas cifrada e redigida em respostas; recifragem quando o SO sinaliza rotação de chave.
- Aceitar/rejeitar com git real: arquivo modificado, não rastreado, já indexado, renomeado (restaura a origem) e nomes com colchetes (`--literal-pathspecs`); recusa de arquivos fora do `git status` e de caminhos fora do projeto; auditoria via IPC.

## Falhas encontradas e corrigidas nesta etapa

- `pnpm` 12 ignorou scripts de build com `onlyBuiltDependencies`: migrado para `allowBuilds`. O binário do Electron precisou de `node node_modules/electron/install.js` (documentado no README).
- `node:sqlite` dentro do Electron 45: **verificado** (SQLite 3.53.4, Node 24.22), sem necessidade de módulo nativo.
- `packages/contracts/src/domain.ts` estava em ANSI (edição antiga via PowerShell) e quebrava o bundler: conteúdo movido para `entities.ts` em UTF-8; regra registrada no `AGENTS.md`.
- O `pnpm` 12 tem um comando nativo `runtime`: o script da raiz passou a se chamar `headless`.
- Corrida no CLI: a aprovação podia ser respondida antes de o executor registrar a espera. Corrigido.
- O rótulo "Prompt via stdin" na interface descrevia errado a capacidade `stdinInput` (entrada interativa durante a execução). Corrigido.
- Com `core.autocrlf` ativo (padrão do Git para Windows), arquivos restaurados voltam com CRLF; os testes normalizam fim de linha.
- A primeira captura da tela de revisão saiu com o diff ainda carregando; o smoke agora verifica que o diff é exibido e a captura espera mais.
- `pnpm check` disparava o Defender (Trojan:Win32/Command.A!ml) no teste de instalação do Claude Code: o processo falso ainda nascia com a linha de comando do quickstart oficial (`irm` + `iex`). O teste agora só confere esses argumentos em memória. O botão Instalar do aplicativo continua usando esse comando; o Defender pode alertar nessa hora.

## Limitações conhecidas e dívida técnica

- **CLIs reais não validadas** (Codex, Claude Code, Gemini CLI, OpenCode): nenhuma está instalada; instalar e autenticar exige autorização do usuário. Os adapters seguem a documentação oficial e estão marcados `verifiedWithRealCli: false`.
- **APIs reais de Azure DevOps/Linear/Jira não validadas** (sem credenciais).
- Escrita nas plataformas de tarefas (comentar, mudar estado) não implementada; o campo `allowWrite` existe, mas a interface sempre grava `false`.
- Revisão: aceitar/rejeitar é por arquivo; não há seleção por trecho (hunk). Rejeitar exige um commit no HEAD (exceto arquivos não rastreados).
- Sem testes de componentes React isolados; a interface é coberta pelo smoke test e pelos testes de lógica do editor.
- Conexões no editor por arrastar não são automatizadas no smoke (as regras de conexão são testadas em `graph.test.ts`).
- Criar ou editar uma tarefa exige o tipo de execução, workflow ou agente, e a opção correspondente. A coluna não inicia mais um agente. A ação Executar a tarefa roda o workflow ou o agente da tarefa. O meio do modal de colunas tem metade da largura. A seção Status tem o interruptor Limpar status, que esconde o indicador da execução quando a tarefa entra na coluna. O select de ícone mostra o desenho em cada opção. Na lista de tarefas, a coluna Tipo de execução fica depois do Título e mostra Workflow ou Agente, com o nome correspondente abaixo. A coluna Criada usa 27/10/2026 13:15h e, abaixo, hoje, ontem ou há N dias. O filtro por origem saiu da lista. No formulário, o tipo de execução lista Agente e Workflow em ordem alfabética. O cartão e a coluna Execução da lista de Tarefas mostram um indicador verde enquanto a execução está em andamento, um triângulo amarelo quando ela aguarda aprovação, um ícone vermelho quando falha ou estoura o tempo e um check verde quando conclui com sucesso. O projeto na árvore mostra cada indicador das tarefas em execução, sem repetir o mesmo ícone e sem o check de concluído. Mudar a tarefa de coluna cancela essa execução e tira o indicador. Adicionar automação abre um modal em painéis. As triggers são Ao entrar uma tarefa, Quando o agente finaliza e Ao sair uma tarefa. O painel Status filtra pelo resultado escolhido; Qualquer status permite todos. A ação executa a tarefa, envia uma mensagem ao agente, notifica com título e conteúdo, ou move para uma coluna. Mensagem, título e conteúdo aceitam `{{task_title}}`, `{{task_id}}`, `{{task_number}}`, `{{task_status}}` e `{{project_name}}`, trocados na execução. O select Tipo mostra o mesmo ícone da lista. No Windows, essa notificação aparece com o nome Agent Studio. Cada automação listada mostra a trigger e tem a mesma alça das colunas para reordenar, além de editar, excluir e o interruptor para habilitar. A ordem da lista é a ordem em que as automações rodam. Só a automação habilitada move o cartão quando a execução chega nesse status. O quadro e a lista de tarefas movem o cartão assim que a automação grava a nova coluna. Arrastar esse cartão para outra coluna continua valendo. O status pode ser um resultado ou Qualquer status.
- Importar Tarefa abre a escolha da integração e, no Azure DevOps, um modal com sprint, busca, nome (Assigned To), user stories e tasks. O clique mostra a descrição. Na visão geral, sessão aparece como em implantação. Ao concluir mostra o destino da automação habilitada.
- Limpar execuções apaga as aprovações junto e avisa a tela. O contador ao lado de Execuções volta a zero. Na lista, uma execução de agente mostra só o erro, sem o prefixo do nó. Um banco que já tinha aplicado as colunas do quadro ganha `status_key` numa migração nova, para criar o projeto de novo.
- Servidores MCP podem ser cadastrados na biblioteca global e no projeto (STDIO, HTTP ou SSE; variáveis e cabeçalhos cifrados). Em HTTP e SSE, a autenticação é Nenhuma, Bearer (token cifrado) ou OAuth no navegador. No modal, Testar conexão lista as tools no painel à direita. Qualquer agente do projeto usa os MCPs desse projeto, sem escolha no formulário do agente. A execução do Codex recebe esses servidores numa chave `agent_studio_*`, para não misturar com um stdio de mesmo nome no config.toml. A sessão mostra o retorno da ferramenta MCP, inclusive o texto e o `structured_content`. Na linha do processo, os `-c mcp_servers.*` aparecem como `MCP: Nome`; o evento guarda o comando completo. Um relatório que diz que não foi possível executar fica como erro. Claude, Gemini e OpenCode ainda não recebem MCP.
- macOS/Linux não testados; instalador não assinado; sem ícone; sem auto-update.
- Bundle do renderer ~590 KB (um único chunk; aceitável para app local).

## Próximo passo

1. Com autorização do usuário: instalar e autenticar o Codex CLI, executar o template "Implementar, revisar e aprovar" em um repositório de teste, ajustar o adapter ao comportamento real e marcar `verifiedWithRealCli: true`.
2. Validar uma integração (Linear é a mais simples) com credencial real fornecida pelo usuário.
3. Aceitar/rejeitar por trecho (hunk) via `git apply --cached`/`--reverse`.
4. Escrita auditada nas plataformas de tarefas (depende do item 2).
5. Ícone, assinatura de código e auto-update (ver `DISTRIBUTION.md`).
