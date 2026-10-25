# Roadmap

Legenda: ✅ concluído e testado · 🟡 implementado com validação parcial · ⏳ pendente

## Fase 1 — Fundação executável ✅

- Monorepo pnpm + turbo, TypeScript estrito, Vitest.
- Electron 45 + React 19 + Vite 8; main/preload em bundle via esbuild.
- Janela principal com navegação lateral (9 seções), tema escuro padrão.
- SQLite (`node:sqlite`, embutido no Node 24 do Electron 45) com migrações transacionais.
- Contratos zod e IPC seguro (allowlist no preload, validação no main, verificação de origem).

**Critérios de aceite:** o app inicia localmente; a navegação funciona; as configurações persistem no SQLite.
**Evidência:** smoke test real (`pnpm --filter @agent-studio/desktop smoke`) com reinício e verificação de persistência.

## Fase 2 — Interface e projetos ✅

- Projetos: cadastrar pasta (diálogo nativo), selecionar projeto atual (persistido), detectar repositórios Git, editar, remover com confirmação.
- Política de segurança por projeto (só restringe a global).
- Agentes (CRUD, duplicar, exportar/importar), Skills (Markdown, versões, exportar/importar), Central de tarefas (tarefas locais, filtros), Configurações globais.

**Critérios de aceite:** um projeto pode ser registrado e selecionado. **Evidência:** smoke test + testes de IPC (`apps/desktop/src/main/dispatch.test.ts`).

## Fase 3 — Editor de workflows ✅

- React Flow com nós `task_input`, `agent`, `command`, `condition`, `approval`, `output`.
- Paleta, conexão com regras (sem ciclos, sem auto-conexão, saídas sim/não da condição), painel de propriedades por tipo.
- Validação completa no motor (`validateWorkflow`) com destaque dos nós com problema.
- Salvar com versionamento imutável, histórico de versões, exportar/importar JSON, templates.

**Critérios de aceite:** criar, conectar e salvar nós; a validação funciona. **Evidência:** `apps/desktop/src/renderer/src/workflow/graph.test.ts`, `packages/workflow-engine/src/validate.test.ts`, smoke test (template instalado e validado).

## Fase 4 — Primeiro agente real 🟡

- Process Supervisor: `shell: false`, resolução de shims `.cmd` do npm no Windows, timeout, cancelamento com encerramento da árvore de processos, limite de concorrência, redação de segredos, limite de saída.
- Adapter Codex CLI (`codex exec --json`, prompt via stdin, sandbox por modo de permissão).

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
- ⏳ Builds e testes em macOS e Linux.
