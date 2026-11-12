# Distribuição

## Estado atual

- `pnpm dist:win` gera `apps/desktop/release/Agent-Studio-Setup-<versão>-x64.exe` (NSIS, instalação por usuário, permite escolher a pasta) e `release/win-unpacked/`.
- Cada instalador novo abre com o banco vazio. Na primeira execução ele apaga `agent-studio.db` em `%APPDATA%\Agent Studio` (a mesma pasta do `pnpm dev`) e grava o carimbo daquele build. Abrir de novo conserva os dados. O próximo `pnpm dist:win` gera outro carimbo.
- O executável empacotado (asar) passou no smoke test: `node apps/desktop/scripts/smoke.mjs --packaged`.
- **Não assinado**: o Windows SmartScreen mostrará aviso de editor desconhecido.
- Ícone padrão do Electron (nenhum ícone definido ainda).
- Verificar atualizações (Sobre) consulta as releases de `renerlemes/agent-studio` com `electron-updater`. O repositório ainda não tem release publicada: a consulta mostra "Nenhuma atualização encontrada". Com uma versão mais nova, a linha mostra "Disponível: <versão>", a barra de progresso e a porcentagem; Atualizar baixa e instala. O feed está em `electron-builder.yml` (`publish.provider: github`).
- Os dados do usuário (`%APPDATA%\Agent Studio`) não são apagados na desinstalação (`deleteAppDataOnUninstall: false`).

## Plano: assinatura de código (Windows)

1. Obter certificado de assinatura de código. Desde 2023 as chaves precisam ficar em HSM; as opções práticas são **Azure Trusted Signing** ou um certificado OV/EV em token/HSM na nuvem.
2. Configurar o electron-builder (`win.azureSignOptions` para Azure Trusted Signing, ou `win.signtoolOptions` com certificado), com credenciais **apenas em variáveis de ambiente do CI**, nunca no repositório.
3. Assinar executável, instalador e desinstalador; validar com `signtool verify /pa`.
4. Referência: https://www.electron.build/code-signing-win

## Auto-update

1. `electron-updater` com provedor GitHub Releases (`renerlemes/agent-studio`). A interface só consulta quando o usuário clica em Verificar atualizações.
2. Sem release (ou se a consulta falha), a descrição abaixo de Atualizações fica "Nenhuma atualização encontrada".
3. Com versão mais nova, a descrição fica "Disponível: <versão>". Atualizar baixa o instalador, mostra a barra e a porcentagem e instala ao concluir.
4. Pendente: builds assinados. No Windows, a verificação de assinatura do update depende disso.
5. Canal `latest`: o workflow anexa `latest.yml` e o `.blockmap` na mesma release do instalador Windows. Linux e macOS seguem com `latest-linux.yml` e `latest-mac.yml`.
6. Referência: https://www.electron.build/auto-update

## Release no GitHub

- O workflow `.github/workflows/release.yml` só dispara manualmente (`workflow_dispatch`). O `push` na `main` está no arquivo, comentado. Quando rodar, publica o instalador Windows (NSIS, x64 e ARM64) junto com `latest.yml` e o `.blockmap`, o Linux x64 (AppImage e deb, `latest-linux.yml`) e o macOS x64 e ARM64 (`latest-mac.yml`). A versão é o horário de Brasília mais o número da execução. Ainda não foi executado. Os instaladores continuam sem assinatura.

## Plano: macOS e Linux

- macOS: `dmg` + notarização (Apple Developer ID); `safeStorage` usa o Keychain. Validar o encerramento da árvore de processos (grupo de processos POSIX).
- Linux: `AppImage`/`deb`; `safeStorage` depende de libsecret/kwallet (sem backend seguro, as credenciais não são salvas).
- Executar `pnpm test` e o smoke test em cada plataforma antes de publicar.
