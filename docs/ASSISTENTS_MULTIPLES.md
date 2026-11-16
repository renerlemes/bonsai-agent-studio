---
name: Contas dos assistentes
overview: Cada CLI passa a ter várias contas. O select de modelo vira Assistente - Conta - Modelo, e o consumo filtra por Assistente - Conta.
todos:
  - id: accounts-store
    content: Migração, repositório e IPC das contas, com login e verificação no diretório isolado
    status: pending
  - id: assistants-table
    content: 'Tabela na tela de Assistentes: adicionar, editar, excluir e ícone verde/vermelho'
    status: pending
  - id: run-with-account
    content: Chat, agente e execução gravam a conta e usam o ambiente dela
    status: pending
  - id: model-select
    content: Select único Assistente - Conta - Modelo no chat, na tarefa de chat e na edição do agente
    status: pending
  - id: usage-by-account
    content: Consumo filtra por Assistente - Conta e o uso novo grava a conta
    status: pending
isProject: false
---

# Contas dos assistentes

Cada assistente instalado pode ter várias contas. A conta escolhida define o diretório da CLI. O modelo continua sendo o daquela CLI.

## Tela de Assistentes

Em [apps/desktop/src/renderer/src/pages/AssistantsPage.tsx](apps/desktop/src/renderer/src/pages/AssistantsPage.tsx), o botão Autenticar sai. Com o assistente instalado, a carta mostra uma tabela: Nome, e os ícones Autenticado, Editar e Excluir.

- Adicionar conta pede o nome e inicia o login da CLI. Editar repete o login na mesma conta.
- O ícone Autenticado só consulta o estado. Verde com `is-ok` quando autenticada, vermelho com `is-error` quando não. Durante a consulta, o mesmo giro do botão de testar integração.
- Excluir pede confirmação e apaga a conta e o diretório dela. O consumo já gravado dessa conta deixa de aparecer no filtro.
- O token continua só nos arquivos da CLI. O banco guarda nome, assistente e o caminho do diretório.

## Isolamento de cada conta

Nova migração `39` em [packages/persistence/src/migrations.ts](packages/persistence/src/migrations.ts). A tabela `assistant_accounts` tem `id`, `adapter_id`, `name`, `home_path`, `auth` e as datas. Cada conta usa uma pasta em `userData/assistant-accounts/<id>`.

A mesma migração acrescenta `account_id` em `agents`, `tasks` e `usage_events`. A migração `34` de `usage_events` não é editada.

O login e a verificação rodam com o diretório documentado da CLI:

- Codex: `CODEX_HOME` ([referência já citada no adapter](https://developers.openai.com/codex/cli/reference))
- Claude Code: `CLAUDE_CONFIG_DIR` ([settings](https://code.claude.com/docs/en/settings)), citado em [packages/agent-adapters/src/claude.ts](packages/agent-adapters/src/claude.ts)

Gemini e OpenCode continuam sem login automático (`loginArgs` nulo). A tabela aparece, e adicionar conta informa que a autenticação automática dessa CLI ainda não está disponível. `verifiedWithRealCli` permanece `false`.

Canais novos, no contrato, em `IPC_CHANNELS` e em [apps/desktop/src/main/handlers.ts](apps/desktop/src/main/handlers.ts): listar, salvar (nome + login), verificar e excluir. O chat, o agente e a execução do workflow recebem o `accountId` e colocam a variável de ambiente daquela pasta ao iniciar a CLI.

## Select Assistente - Conta - Modelo

Continua um único [MenuSelect](apps/desktop/src/renderer/src/ui.tsx), o mesmo de [model-options.ts](apps/desktop/src/renderer/src/model-options.ts). O grupo é o assistente. Cada linha é uma conta com um modelo.

Aberto:

```
Codex
  Pessoal - gpt-5.4
  Pessoal - gpt-5.3-codex
  Trabalho - gpt-5.4
Claude
  Principal - Opus
```

- A linha aberta mostra `CONTA - MODELO`. A descrição do modelo permanece.
- Fechado, o texto é `ASSISTENTE - CONTA - MODELO`, pelo `closedLabel`.
- Conta não autenticada: as linhas dessa conta ficam desabilitadas.
- Assistente sem conta: uma linha desabilitada, `Nenhuma conta`.
- O valor da opção é `accountId:model`. A conta já indica o assistente.

Entra nesse select:

- Chat, no compositor.
- Tarefa do tipo chat, no campo Modelo de [TasksPage.tsx](apps/desktop/src/renderer/src/pages/TasksPage.tsx). `tasks.setChatModel` passa a gravar a conta junto com o modelo.
- Edição do agente, no campo Assistente de [AgentsPage.tsx](apps/desktop/src/renderer/src/pages/AgentsPage.tsx). O agente guarda `accountId` e `model`.

Na tabela de agentes, a coluna Assistente mostra `ASSISTENTE - CONTA`. O workflow e a tarefa do tipo agente escolhem o agente; a conta sai do agente, sem outro select.

## Consumo

Em [UsagePage.tsx](apps/desktop/src/renderer/src/pages/UsagePage.tsx), o segmento de assistentes vira um select. O período de 7 e 30 dias permanece.

- Grupo: nome do assistente. Item: nome da conta.
- Fechado: `ASSISTENTE - CONTA`.
- Toda conta salva pode ser escolhida, autenticada ou não.
- `usage.summary` filtra por `accountId`. Cada uso novo grava essa conta.
- Uso anterior, sem conta, não entra em nenhuma conta do filtro.
