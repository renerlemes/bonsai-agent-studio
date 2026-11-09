# Roadmap

Legenda: ✅ concluído e testado · 🟡 implementado com validação parcial · ⏳ pendente

## Fase 1 — Fundação executável ✅

- Monorepo pnpm + turbo, TypeScript estrito, Vitest.
- Electron 45 + React 19 + Vite 8; main/preload em bundle via esbuild.
- Janela principal com árvore de grupos e projetos à esquerda, navegação no topo (sem projeto, a barra fica vazia e a tela é o Dashboard; com um projeto, o padrão mostra o grupo e o nome em negrito, e a opção Projetos pode trazer o menu com Board, Tarefas e Agentes), barra de status no rodapé com o ícone de configurações à esquerda da versão (separado por um traço vertical) e tema escuro padrão.
- SQLite (`node:sqlite`, embutido no Node 24 do Electron 45) com migrações transacionais.
- Contratos zod e IPC seguro (allowlist no preload, validação no main, verificação de origem).

**Critérios de aceite:** o app inicia localmente; a navegação funciona; as configurações persistem no SQLite.
**Evidência:** smoke test real (`pnpm --filter @agent-studio/desktop smoke`) com reinício e verificação de persistência.

## Fase 2 — Interface e projetos ✅

- Projetos: cadastrar pasta (diálogo nativo), agrupar sob um nome de produto, mover entre grupos pelo menu ou arrastando, selecionar o projeto na árvore (abre o Board). O board de cada projeto começa com Backlog, Planejamento, Executando, Testes e Concluída. As colunas podem ser adicionadas, reordenadas pela alça e editadas pelo lápis (nome, descrição, ícone com o desenho em cada opção, cor e repasse de contexto). O meio do modal tem metade da largura; a lista e as automações mantêm a largura. A seção Status tem o interruptor Limpar status. Criar ou editar uma tarefa exige o tipo de execução, workflow ou agente, e a opção correspondente. O cartão mostra um indicador verde enquanto ela está em andamento, um triângulo amarelo quando aguarda aprovação, um ícone vermelho quando falha ou estoura o tempo e um check verde quando conclui com sucesso. O projeto na árvore mostra cada indicador das tarefas em execução, sem repetir o mesmo ícone e sem o check de concluído. Mudar a tarefa de coluna cancela essa execução e tira o indicador. O gerenciamento mostra todas as colunas na visão geral e reordena pela alça, gravando a ordem ao salvar. Adicionar automação abre um modal em painéis. As triggers são Ao entrar uma tarefa, Quando o agente finaliza e Ao sair uma tarefa. O painel Status tem um interruptor e, ligado, filtra o resultado da execução. A ação executa a tarefa, envia uma mensagem ao agente, notifica com título e conteúdo, ou move para uma coluna. Mensagem, título e conteúdo aceitam `{{task_title}}`, `{{task_id}}`, `{{task_number}}`, `{{task_status}}` e `{{project_name}}`, trocados na execução. O select Tipo mostra o mesmo ícone da lista. No Windows, essa notificação aparece com o nome Agent Studio. Cada automação listada mostra a trigger e tem a mesma alça das colunas para reordenar, além de editar, excluir e o interruptor para habilitar. A ordem da lista é a ordem em que as automações rodam. A automação habilitada move a tarefa quando a execução chega nesse status. O quadro e a lista de tarefas movem o cartão assim que a automação grava a nova coluna. Arrastar esse cartão para outra coluna continua valendo. O status pode ser um resultado ou Qualquer status. A exclusão fica no gerenciamento, exceto a coluna inicial, que permanece na primeira posição. A tarefa nova abre pelo formulário no rodapé da Backlog. Clicar num cartão abre o acompanhamento da execução (identificador e título, terminal e barra de status com pílulas de agente e modelo, tokens de entrada e saída, valor e tempo). O lápis do cartão, à esquerda da lixeira, abre a edição da tarefa. A lixeira do cartão e a do acompanhamento excluem a tarefa, com confirmação. Arrastar continua mudando a coluna. Abrir a tela do projeto por Configurações no menu da árvore, com o menu à esquerda (grupo Projeto, em ordem alfabética: Agentes, Execuções, Geral, MCP, Skills e Workflows) no formato das configurações do aplicativo; Geral reúne o que essa tela já mostrava e continua sendo a seção inicial. A tela do projeto se chama Tarefas e alterna Quadro e Lista. Na lista, Adicionar Tarefa fica na mesma linha dos filtros, à direita. Configurações no menu do projeto marca esse projeto na árvore. Detectar repositórios Git, editar, remover com confirmação.
- Política de segurança por projeto (só restringe a global).
- Agentes (CRUD, duplicar, exportar/importar), Skills (Markdown, exportar/importar), Tarefas (tarefas locais, busca e filtro por coluna, sem filtro por origem; coluna Tipo de execução depois do Título com Workflow ou Agente e o nome correspondente abaixo; coluna Execução com o mesmo indicador do cartão; Criada no formato 27/10/2026 13:15h e, abaixo, hoje, ontem ou há N dias; no formulário, Agente e Workflow em ordem alfabética), Execuções (tabela do projeto com tarefa, agente e workflow, busca, filtro de status, detalhe em modal e Limpar no cabeçalho, que também zera o contador de aprovações; execução da coluna sem workflow entra na lista e a aba de nós fica vazia), Configurações globais em páginas (Aparência, Assistentes, Banco de dados, Projetos, Segurança e Sobre, em ordem alfabética; Projetos tem o interruptor Mostrar menu superior ao selecionar um projeto, desligado por padrão e gravado na hora; Banco de dados remove projetos, grupos e o que está ligado a eles, sem apagar as pastas; em Sobre, um ícone ao lado do caminho do banco abre a pasta) num menu à esquerda, com a categoria Biblioteca para Agentes, Skills e MCP globais, com MCP depois de Skills. Workflows ficam só no projeto, sem biblioteca global. No menu do projeto, MCP também fica depois de Skills. No modal de MCP, a autenticação de HTTP e SSE é Nenhuma, Bearer ou OAuth no navegador, e Testar conexão lista as tools no painel à direita. Agentes globais ficam em lista, no formato da tela de tarefas. Desenvolvedor (Codex) e Revisor (Codex, somente leitura) nascem como agentes globais e o template de workflow reutiliza esses registros; Novo Agente abre o formulário em um modal mais largo, só com o modo de permissão e com as skills numa coluna ao lado e os MCP abaixo delas; exportar é um ícone na lista. A tela de Agentes do projeto usa a mesma lista e o mesmo modal, apenas com os agentes daquele projeto. Ao lado de Importar, o select lista os agentes globais das configurações e instalar copia o escolhido para o projeto, junto com as skills de que ele depende. Skills globais usam a mesma lista. Revisão de código nasce como skill global e uma skill já existente com o mesmo nome não é substituída. Nova Skill abre o formulário em um modal. A tela de Skills do projeto usa a mesma lista e o mesmo modal; a skill criada ou importada fica no projeto atual, e a das configurações continua global. Ao lado de Importar, o select lista as skills globais das configurações e instalar copia a escolhida para o projeto. Importar, nas duas telas, tem ícone de upload. Um JSON inválido na importação informa apenas que o arquivo não é válido. Em Assistentes, Codex CLI e Gemini CLI instalam e removem pelo npm, e o Claude Code pelo instalador nativo do Windows, sem terminal. No Codex e no Claude Code, Autenticar executa `codex login` e `claude auth login`, e a conta é confirmada no navegador. OpenCode segue a documentação oficial. O aplicativo não vê a senha nem grava o token. Campos obrigatórios dos formulários levam asterisco vermelho, e Salvar só habilita quando eles estão preenchidos.

**Critérios de aceite:** um projeto pode ser registrado e selecionado. **Evidência:** smoke test + testes de IPC (`apps/desktop/src/main/dispatch.test.ts`).

## Fase 3 — Editor de workflows ✅

- React Flow com nós `task_input`, `agent`, `command`, `condition`, `approval`, `output`.
- Paleta, conexão com regras (sem ciclos, sem auto-conexão, saídas sim/não da condição), painel de propriedades por tipo.
- Validação completa no motor (`validateWorkflow`) com destaque dos nós com problema.
- Salvar, exportar/importar JSON, templates. O grafo atual fica no próprio workflow; não há histórico de versões.
- A lista segue o formato da tela de tarefas: nome, descrição e atualização, com exportar, editar e excluir. Importar e Novo Workflow têm ícone. Novo Workflow e editar abrem o editor num modal, com o mesmo cabeçalho e os botões Cancelar e Salvar. Excluir um nó pede confirmação. A paleta e o formulário do nó têm a mesma largura. O select de agente lista só os agentes daquele projeto. Em Executar, Grupo, Projeto e Tarefa são obrigatórios, nessa ordem e em cascata. Iniciar execução permanece no editor, trava a interatividade do canvas e pisca a borda do nó em execução.

**Critérios de aceite:** criar, conectar e salvar nós; a validação funciona. **Evidência:** `apps/desktop/src/renderer/src/workflow/graph.test.ts`, `packages/workflow-engine/src/validate.test.ts`, smoke test (template instalado e validado).

## Fase 4 — Primeiro agente real 🟡

- Process Supervisor: `shell: false`, resolução de shims `.cmd` do npm no Windows, timeout, cancelamento com encerramento da árvore de processos, limite de concorrência, redação de segredos, limite de saída.
- Adapter Codex CLI (`codex exec --json`, prompt via stdin, sandbox por modo de permissão). Um `.git` que o Git não aceita segue como pasta comum. Se o Codex recusar um repositório de verdade, a execução aguarda aprovação e, ao aprovar, continua com `--skip-git-repo-check`. Enquanto aguarda, a tarefa permanece na coluna e o status fica Aguardando aprovação.

**Critérios de aceite:** executar um agente real em um projeto, com logs e cancelamento.
**Status:** testado ponta a ponta com um **dublê de teste** que emula o JSONL documentado do Codex e com git real. **Ainda não validado com o Codex CLI real**, que não está instalado neste ambiente; instalar e autenticar exige autorização do usuário.

## Fase 5 — Orquestração ✅

- Máquina de estados explícita (execução e nó), execução DAG paralela, retries com backoff exponencial, timeout por nó, cancelamento, aprovações, ramos de condição.
- Recuperação após reinício: execuções interrompidas são marcadas e podem ser retomadas ou canceladas (sem retomada automática); política `onInterrupt` por nó.
- Lock de workspace: escrita exclusiva e leitura compartilhada por projeto.

**Evidência:** `packages/workflow-engine/src/executor.test.ts`, `packages/orchestrator/src/orchestrator.test.ts`.

## Fase 6 — Revisão, integrações e demais adapters 🟡

- ✅ Revisão de alterações: arquivos alterados (`git status`), diff por arquivo, aceitar (`git add`) e rejeitar (`git restore`/`git clean`, com confirmação) por arquivo, registrados em `audit_log`.
- 🟡 Integrações Azure DevOps, Linear e Jira: testar conexão, listar projetos, importar tarefas, credenciais cifradas pelo SO. Testadas com `fetch` simulado; **não validadas contra as APIs reais** (sem credenciais).
- 🟡 Adapters Claude Code, Gemini CLI e OpenCode implementados conforme a documentação oficial; **não validados com as CLIs reais**.
- ⏳ Operações de escrita nas plataformas (comentar, mudar estado): configuráveis, auditadas e protegidas por permissão.
- ⏳ Aceitar/rejeitar por trecho (hunk) na revisão.

## Fase 7 — Distribuição 🟡

- ✅ Instalador NSIS x64 via electron-builder (`pnpm dist:win`); executável empacotado aprovado no smoke test.
- ⏳ Assinatura de código, auto-update, ícone do aplicativo: plano em [DISTRIBUTION.md](DISTRIBUTION.md).
- 🟡 Workflow manual de release (Windows x64 e ARM64, Linux x64, macOS x64 e ARM64) em `.github/workflows/release.yml`. Não executado: o repositório remoto ainda não está configurado.
- ⏳ Builds e testes em macOS e Linux.
