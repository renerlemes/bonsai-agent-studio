---
name: Contas dos assistentes
overview: A tela de Assistentes deixa de autenticar por botão e passa a ter várias contas por CLI. O chat e a tarefa ganham um select de conta, agrupado pelo assistente, separado do select de modelo.
todos:
  - id: accounts-store
    content: Migração, repositório e IPC das contas, com login e verificação no diretório isolado
    status: pending
  - id: assistants-table
    content: 'Tabela na tela de Assistentes: adicionar, editar, excluir e ícone verde/vermelho'
    status: pending
  - id: run-with-account
    content: Chat e execução usam o ambiente da conta escolhida
    status: pending
  - id: account-select
    content: Select Assistente no chat e na tarefa, agrupado, com contas não autenticadas desabilitadas
    status: pending
isProject: false
---

# Contas dos assistentes

## Tela de Assistentes

Em [apps/desktop/src/renderer/src/pages/AssistantsPage.tsx](apps/desktop/src/renderer/src/pages/AssistantsPage.tsx), o botão Autenticar sai. Com o assistente instalado, a carta mostra uma tabela abaixo: Nome, e os ícones Autenticado, Editar e Excluir.

- Adicionar conta abre o nome e inicia o login da CLI. Editar faz o mesmo de novo, na mesma conta.
- O ícone Autenticado só consulta o estado. Verde com `is-ok` quando autenticada, vermelho com `is-error` quando não. Durante a consulta, o mesmo giro do botão de testar integração.
- Excluir pede confirmação e apaga a conta e o diretório dela.
- O token continua só nos arquivos da CLI. O banco guarda nome, assistente e o caminho do diretório.

## Isolamento de cada conta

Nova migração `39` em [packages/persistence/src/migrations.ts](packages/persistence/src/migrations.ts), tabela `assistant_accounts` (`id`, `adapter_id`, `name`, `home_path`, `auth`, datas). Cada conta usa uma pasta em `userData/assistant-accounts/<id>`.

O login e a verificação rodam com o diretório documentado da CLI:

- Codex: `CODEX_HOME` ([referência já citada no adapter](https://developers.openai.com/codex/cli/reference))
- Claude Code: `CLAUDE_CONFIG_DIR` ([settings](https://code.claude.com/docs/en/settings)), citado em [packages/agent-adapters/src/claude.ts](packages/agent-adapters/src/claude.ts)

Gemini e OpenCode continuam sem login automático (`loginArgs` nulo). A tabela aparece, e adicionar conta informa que a autenticação automática dessa CLI ainda não está disponível. `verifiedWithRealCli` permanece `false`.

Canais novos, no contrato, em `IPC_CHANNELS` e em [apps/desktop/src/main/handlers.ts](apps/desktop/src/main/handlers.ts): listar, salvar (nome + login), verificar e excluir. O chat e a execução do workflow recebem o `accountId` e colocam a variável de ambiente daquela pasta ao iniciar a CLI.

## Selects

O select de modelo do chat e da tarefa permanece. Ao lado, um select Assistente:

- Grupo: nome do assistente. Itens: contas.
- Conta não autenticada fica desabilitada.
- Fechado, o texto é `ASSISTENTE - NOME_DA_CONTA`, pelo `closedLabel` que o [MenuSelect](apps/desktop/src/renderer/src/ui.tsx) já usa.
- A conta escolhida define o assistente; a lista de modelos fica só desse assistente.

A tela de consumo continua por assistente, porque não é um select e o uso já está agregado pela CLI.
