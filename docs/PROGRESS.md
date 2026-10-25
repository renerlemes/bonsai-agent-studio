# Progresso

Última atualização: 25/10/2026.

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
| Adapters Codex, Claude Code, Gemini CLI, OpenCode | 🟡 testados com dublê/parsers; CLIs reais não validadas | `packages/agent-adapters` |
| Política de segurança em camadas (projeto só restringe) | ✅ | `packages/config`, `packages/tool-registry` |
| RuntimeService (execuções, aprovações, recuperação, locks de workspace) | ✅ | `packages/orchestrator` |
| Integrações Azure DevOps / Linear / Jira (leitura) | 🟡 testadas com fetch simulado; APIs reais não validadas | `packages/integrations`, `TaskSyncService` |
| App desktop: janela endurecida, 9 seções, tema escuro | ✅ | `apps/desktop` |
| Projetos, Agentes, Skills, Tarefas, Execuções, Integrações, Configurações | ✅ | `apps/desktop/src/renderer/src/pages` |
| Editor de workflow (React Flow), versões, importar/exportar, templates | ✅ | `apps/desktop/src/renderer/src/workflow` |
| Revisão de alterações (git status + diff) | ✅ somente visualização | `ProjectsPage` / `RunsPage` |
| Runtime headless (CLI) | ✅ | `apps/runtime` |
| Instalador Windows (NSIS x64, não assinado) | ✅ | `apps/desktop/electron-builder.yml` |

## Testes executados (nesta data)

| Comando | Resultado |
|---|---|
| `pnpm typecheck` | 12/12 pacotes sem erros |
| `pnpm test` | 13 arquivos, **110 testes passaram**, 1 pulado (symlink, só POSIX) |
| `pnpm --filter @agent-studio/desktop smoke` | OK nas duas fases (setup e verify após reinício) |
| `node apps/desktop/scripts/smoke.mjs --packaged` | OK com o executável empacotado (asar) |
| `pnpm dist:win` | gerou `Agent-Studio-Setup-0.1.0-x64.exe` (115,9 MB) |
| `pnpm headless status` | executa; nenhuma CLI de agente encontrada neste computador |

O smoke test abre a janela real do Electron e verifica:

- a ponte exposta e a ausência de Node no renderer;
- as 9 seções de navegação;
- a rejeição de entrada inválida e de canais fora da allowlist;
- o cadastro e a seleção de projeto e a detecção de repositórios;
- a instalação e validação do template de workflow;
- no editor, pela interface: adicionar nó pela paleta, validar (destaca nós com erro) e salvar;
- após reiniciar: configuração, projeto e workflow persistidos e o projeto visível na interface.

Testes de integração relevantes:

- Execução ponta a ponta com o dublê do Codex e git real: arquivos alterados, falha, cancelamento, aprovação/rejeição de comando sensível, executável bloqueado, recuperação após reinício.
- Comando real (`node`) com aprovação via CLI headless.
- Shim `.cmd` real no Windows com argumentos hostis (`a b`, `&calc`, `"x"`) passados literalmente.
- Credencial de integração gravada apenas cifrada e redigida em respostas.

## Falhas encontradas e corrigidas nesta etapa

- `pnpm` 12 ignorou scripts de build com `onlyBuiltDependencies`: migrado para `allowBuilds`. O binário do Electron precisou de `node node_modules/electron/install.js` (documentado no README).
- `node:sqlite` dentro do Electron 45: **verificado** (SQLite 3.53.4, Node 24.22), sem necessidade de módulo nativo.
- `packages/contracts/src/domain.ts` estava em ANSI (edição antiga via PowerShell) e quebrava o bundler: conteúdo movido para `entities.ts` em UTF-8; regra registrada no `AGENTS.md`.
- O `pnpm` 12 tem um comando nativo `runtime`: o script da raiz passou a se chamar `headless`.
- Corrida no CLI: a aprovação podia ser respondida antes de o executor registrar a espera. Corrigido.
- O rótulo "Prompt via stdin" na interface descrevia errado a capacidade `stdinInput` (entrada interativa durante a execução). Corrigido.

## Limitações conhecidas e dívida técnica

- **CLIs reais não validadas** (Codex, Claude Code, Gemini CLI, OpenCode): nenhuma está instalada; instalar e autenticar exige autorização do usuário. Os adapters seguem a documentação oficial e estão marcados `verifiedWithRealCli: false`.
- **APIs reais de Azure DevOps/Linear/Jira não validadas** (sem credenciais).
- Escrita nas plataformas de tarefas (comentar, mudar estado) não implementada; o campo `allowWrite` existe, mas a interface sempre grava `false`.
- Revisão de alterações é somente leitura (sem aceitar/rejeitar por arquivo ou trecho).
- `safeStorage.encryptString/decryptString/isEncryptionAvailable` estão depreciados no Electron 45 (ainda funcionam). Migrar para as versões assíncronas exige tornar `SecretCipher`/`SecretStore`/`TaskSyncService.save` assíncronos.
- Sem testes de componentes React isolados; a interface é coberta pelo smoke test e pelos testes de lógica do editor.
- Conexões no editor por arrastar não são automatizadas no smoke (as regras de conexão são testadas em `graph.test.ts`).
- macOS/Linux não testados; instalador não assinado; sem ícone; sem auto-update.
- Bundle do renderer ~590 KB (um único chunk; aceitável para app local).

## Próximo passo

1. Com autorização do usuário: instalar e autenticar o Codex CLI, executar o template "Implementar, revisar e aprovar" em um repositório de teste, ajustar o adapter ao comportamento real e marcar `verifiedWithRealCli: true`.
2. Migrar o `SecretStore` para a API assíncrona do `safeStorage`.
3. Revisão com aceitar/rejeitar por arquivo (via `git restore`/`git apply`, com confirmação).
4. Validar uma integração (Linear é a mais simples) com credencial real fornecida pelo usuário.
5. Assinatura de código e auto-update (ver `DISTRIBUTION.md`).
