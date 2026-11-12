# Agent Studio passando a usar o components-react

## Situação atual

- A biblioteca `@electron-components/ui` ([components-react/src/desktop/index.ts](D:/Desenvolvimento/Aplicativos/Componentes/components-react/src/desktop/index.ts)) não tem build. O TypeScript é consumido direto da fonte. Os componentes de desktop ficam em `src/desktop/form` e `src/desktop/layout`, cada um com `index.tsx` e `styles.css`. Os tokens ficam em `src/desktop/common/styles.css`. O barrel exporta `Configuration`, `Input`, `Intro`, `Segment` e `Toggle`. `Configuration.Group` e `Configuration.Line` substituem o antigo `Configuracao.Grupo` e `Configuracao.Linha`. O sound-switch-app já aponta o alias do Vite para `src/desktop/index.ts`.
- O agent-studio tem primitivas em [apps/desktop/src/renderer/src/ui.tsx](D:/Desenvolvimento/Aplicativos/Agent%20Studio/Projetos/agent-studio/apps/desktop/src/renderer/src/ui.tsx). Modais, menus, switches, botões de ícone e ícones SVG são reescritos em cada tela: há cerca de 15 modais à mão, 3 menus diferentes, `TrashIcon` copiado em 10 arquivos e `PencilIcon` em 8.

```mermaid
flowchart LR
  lib["components-react src/desktop/index.ts"] -->|"link: + alias Vite"| desktop["apps/desktop renderer"]
  lib --> sound["sound-switch-app"]
  desktop --> uiTsx["ui.tsx: só formatadores e helpers do app"]
```

## 1. Integração (mesmo modelo do sound-switch-app)

- Em [apps/desktop/package.json](D:/Desenvolvimento/Aplicativos/Agent%20Studio/Projetos/agent-studio/apps/desktop/package.json), adicionar a devDependency `"@electron-components/ui": "link:../../../../../Componentes/components-react"`.
- Em [apps/desktop/vite.config.ts](D:/Desenvolvimento/Aplicativos/Agent%20Studio/Projetos/agent-studio/apps/desktop/vite.config.ts):
  - alias de `@electron-components/ui` para `componentsRoot/src/desktop/index.ts`, igual ao sound-switch-app;
  - aliases de `react`, `react-dom` e `react/jsx-runtime` para o `node_modules` de `apps/desktop`, para não haver duas cópias do React;
  - `server.fs.allow: [root, componentsRoot]`.
- Conferir se o `tsconfig.json` do renderer (`types: []`) resolve `*.css` vindo da biblioteca. Se não resolver, declarar `*.css` em `vite-env.d.ts`.
- Em `main.tsx`, a biblioteca deve ser importada antes de `./styles.css`, para que os overrides do app prevaleçam.

## 2. Biblioteca: tokens e ajustes nos componentes existentes

- Em `src/desktop/common/styles.css`, adicionar os tokens que o agent-studio usa e a base não tem: `--accent-strong`, `--accent-soft`, `--success`, `--warn`, `--danger`, `--info`, `--menu-*` e `--mono`. Também levar para esse arquivo os estilos globais de `input`, `select` e `textarea`. Tudo isso só acrescenta, então o sound-switch-app continua funcionando.
- `Segment`: aceitar `icon?: ReactNode` em cada opção, porque o seletor de tema usa ícones Sistema, Claro e Escuro.
- `Intro`: aceitar `actions?: ReactNode` no último passo (o agent-studio mostra "Vincular licença" e "Começar") e `tone?` por passo, para manter as cores atuais dos 5 passos.

## 3. Biblioteca: componentes novos

Cada um segue o padrão da pasta atual: `src/desktop/<grupo>/<nome>/index.tsx` com `styles.css`, prefixo de classe `ec-`, export no barrel `src/desktop/index.ts` e chave em `exports` do `package.json` apontando para esse arquivo. O CSS é movido do `styles.css` do agent-studio, sem ser reescrito do zero.

Controles em `src/desktop/form`:

- `Button`: variantes `primary`, `secondary`, `danger` e `ghost` (vem do `.btn`).
- `IconButton`: `label` obrigatório (vira `aria-label` e `title`), `tone?: 'danger'` e `size`. Unifica `.task-icon`, `.confirm-close`, `.board-card-edit`, `.tree-action`, `.cm-auto-icon` e similares.
- `Field`: label, required e hint (vem de `ui.tsx`).
- `Checkbox`: vem de `label.check`.
- `SelectSearch`: combobox com filtro, estado de carregamento e botão de limpar, a partir do `SearchSelect` de `IntegrationsPage.tsx`. A rolagem especial para o rótulo que termina em `(atual)` não vai para a biblioteca; o menu só centraliza a opção selecionada.
- `SelectSplit`: select em portal com a primeira opção separada, a partir do `SplitSelect` de `ColumnManager.tsx`. A opção recebe `leading?: ReactNode` no lugar de `icon`, `color`, `arrow` e `glyph`. `ColumnGlyph` e `ColumnIcon` ficam no app, passados como `leading`.
- `SelectMulti`: o `StatusMultiSelect` de `TasksPage.tsx`, com `label` e `emptyLabel` por props (hoje fixos em "Status" e "Todos") e opções `{ value, label }`.

Estrutura e feedback em `src/desktop/layout`:

- `Badge`: tons `neutral`, `info`, `success`, `warn` e `danger`.
- `Banner`: tons `error`, `warn`, `info` e `success`, com `onClose?`. O `ErrorBanner` e o `InfoBanner` do app passam a ser apenas atalhos para ele.
- `Empty` e `Loading`.
- `Tabs`.
- `Dialog`: backdrop, `title`, `onClose`, `children`, `actions`, `className` para a largura e `as="form"` opcional. Fecha com Escape e com clique fora, e foca o primeiro campo ao abrir. Tomar como base o `Dialog` de `IntegrationsPage.tsx` e o padrão `.form-dialog`.
- `ConfirmDialog`: `confirmAction()` e `ConfirmDialogHost`, movidos de `ui.tsx` sem mudar o comportamento (o foco continua no botão de confirmar).
- `Menu`: dropdown em portal com itens, separadores, rótulos de seção, item `danger` e atalho. Fecha com clique fora e com Escape. Unifica o `KebabMenu` do `ProjectTree`, o menu de três pontos do `App.tsx` e o `TemplateVariableButton`.
- `Table`: a casca da tabela em grid (`.task-table`, cabeçalho e linha). As colunas continuam definidas pelo app via `className` (`.agent-table`, `.workflow-table` e as outras), porque cada tela tem um `grid-template-columns` diferente. As células continuam sendo filhos, não um array de dados. O kanban e o `<table class="table">` ficam de fora.

Ícones em `src/desktop/common/icons`: `TrashIcon`, `PencilIcon`, `DownloadIcon`, `UploadIcon`, `PlusIcon`, `CloseIcon` e `ChevronIcon`. O `common/styles.css` continua só com tokens e reset.

- Atualizar `docs/COMPONENTES.md` da biblioteca com os componentes novos e com o `Input`, que hoje não está documentado.

## 4. Migração do agent-studio (todas as telas)

- `ui.tsx` fica só com o que é do app: `PageHeader`, `StatusBadge`, `statusTone`/`statusLabel`, `TaskActivityMark`, `EmptySelectOption`, os formatadores e os helpers de arquivo. As primitivas passam a vir de `@electron-components/ui`.
- Trocar os usos nas telas:
  - modais à mão por `Dialog`: Agents, Skills, Mcp, Tasks (4), Runs (2), Workflows, TaskSession, Integrations e ColumnManager;
  - menus por `Menu`;
  - `.switch` por `Toggle` (ColumnManager e Integrations);
  - `.theme-segment` por `Segment` em `SettingsPage`;
  - botões de ícone por `IconButton`, e ícones duplicados pelos da biblioteca;
  - `label.check` por `Checkbox`;
  - `WelcomeScreen` por `Intro`;
  - grupos e linhas de `SettingsPage` e `ProjectsPage` por `Configuration.Group` e `Configuration.Line`, onde a estrutura for a mesma;
  - `SearchSelect` de Integrations e Tasks por `SelectSearch`;
  - `SplitSelect` do ColumnManager por `SelectSplit`, montando o `leading` com `ColumnGlyph`;
  - `StatusMultiSelect` por `SelectMulti`;
  - as sete listas em grid (Tasks, Agents, Skills, Mcp, Workflows, Runs e Integrations) por `Table`, mantendo no app as classes de coluna.
- Remover de [styles.css](D:/Desenvolvimento/Aplicativos/Agent%20Studio/Projetos/agent-studio/apps/desktop/src/renderer/src/styles.css) as regras que foram para a biblioteca e as que já não eram usadas (`.appearance-switch*`, `.theme-choice*`, `.split`, `.kv` e outras). Ficam no app o layout das telas, as larguras dos modais e os `grid-template-columns` de cada tabela.
- Ficam de fora o kanban, o editor de workflow e o `<table class="table">` (revisão de alterações, detalhe de execução e importação).
- Preservar seletores usados por testes e pelo smoke, por exemplo `.workflow-table .task-icon[title="Editar"]` em `apps/desktop/src/main/smoke.ts` e os `data-testid` do `Intro`. Onde a classe mudar, ajustar o smoke junto.

## 5. Documentação do agent-studio

- `docs/ARCHITECTURE.md`: registrar que o renderer consome `@electron-components/ui` via `link:` e alias, e quais componentes vêm de lá.
- `docs/PROGRESS.md`: registrar a migração, citando só o que foi de fato verificado.
