# Regras de desenvolvimento do Agent Studio

Regras permanentes para qualquer pessoa ou agente que trabalhe neste repositório.

## Forma de trabalho

1. Implemente, execute, teste, corrija e avance. Não entregue apenas planos.
2. Não afirme que uma funcionalidade está pronta sem executá-la ou testá-la adequadamente. Registre o que foi testado em `docs/PROGRESS.md`.
3. Mantenha `docs/ROADMAP.md`, `docs/PROGRESS.md` e `docs/ARCHITECTURE.md` atualizados com o estado real.
4. Antes de concluir uma mudança: `pnpm typecheck` e `pnpm test` devem passar. Mudanças no app desktop: rode também `pnpm build` e `pnpm --filter @agent-studio/desktop smoke`.
5. Não invente comandos, parâmetros ou protocolos de CLIs/APIs. Consulte a documentação oficial e cite o link no adapter (`docsUrl`). Marque `verifiedWithRealCli`/`verifiedAgainstRealApi` como `true` somente após validar com a ferramenta real.
6. Não use dados fictícios como se fossem reais. Dublês de teste (ex.: `packages/testing/fixtures/fake-codex.mjs`) devem ser identificados como tais e usados apenas em testes.
7. Não deixe botões que aparentem funcionar sem implementar sua ação. Funcionalidade ausente deve aparecer como indisponível ou explicada na interface.

## Segurança

8. Não instale agentes, não faça login em contas externas e não execute comandos destrutivos sem autorização.
9. Não exponha credenciais, tokens ou segredos (código, logs, testes, commits, mensagens de erro).
10. Nunca grave tokens, senhas ou chaves de API em texto simples no banco. Use o armazenamento seguro do SO (`SecretStore` + Electron `safeStorage`) e controle o acesso do runtime aos segredos.
11. Não use `shell: true` com comandos construídos a partir de conteúdo fornecido pelo modelo. Use argumentos separados e executáveis explicitamente autorizados (`ProcessSupervisor` sempre usa `shell: false`).
12. Não considere o diretório do projeto uma sandbox completa. Documente os limites do isolamento e permita desabilitar ferramentas de risco.
13. Um projeto não pode remover silenciosamente as proteções de segurança globais: camadas de projeto só restringem (`packages/config`).
14. Electron: `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`; o renderer só fala com o processo principal via preload + IPC validado por zod (`ipcContract`).
15. Integrações com plataformas de tarefas: leitura primeiro. Escrita deve ser configurável, auditada (`task_sync_events`) e protegida por permissão. Não simule autenticação nem sincronização.

## Código

16. TypeScript estrito; evite `any`. Valide entradas externas com zod (`packages/contracts`).
17. Regras de negócio ficam em pacotes sem dependência de Electron/React (`packages/*`); `apps/desktop` só compõe e apresenta.
18. Todo canal IPC novo: schema em `ipcContract`, tipo em `IpcOutputs`, nome em `IPC_CHANNELS` (o teste garante a correspondência) e handler em `apps/desktop/src/main/handlers.ts`.
19. Migrações SQLite são somente adicionadas (nunca edite uma migração já publicada).
20. Arquivos de código em UTF-8. Não use `Set-Content`/`Out-File` do PowerShell 5 para editar código (grava em ANSI).
21. Comentários explicam restrições que o código não mostra; não narre o que a próxima linha faz.
