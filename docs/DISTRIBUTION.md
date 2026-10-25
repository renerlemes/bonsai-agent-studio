# Distribuição

## Estado atual

- `pnpm dist:win` gera `apps/desktop/release/Agent-Studio-Setup-<versão>-x64.exe` (NSIS, instalação por usuário, permite escolher a pasta) e `release/win-unpacked/`.
- O executável empacotado (asar) passou no smoke test: `node apps/desktop/scripts/smoke.mjs --packaged`.
- **Não assinado**: o Windows SmartScreen mostrará aviso de editor desconhecido.
- Ícone padrão do Electron (nenhum ícone definido ainda).
- Sem auto-update (`publish: null`).
- Os dados do usuário (`%APPDATA%\Agent Studio`) não são apagados na desinstalação (`deleteAppDataOnUninstall: false`).

## Plano: assinatura de código (Windows)

1. Obter certificado de assinatura de código. Desde 2023 as chaves precisam ficar em HSM; as opções práticas são **Azure Trusted Signing** ou um certificado OV/EV em token/HSM na nuvem.
2. Configurar o electron-builder (`win.azureSignOptions` para Azure Trusted Signing, ou `win.signtoolOptions` com certificado), com credenciais **apenas em variáveis de ambiente do CI**, nunca no repositório.
3. Assinar executável, instalador e desinstalador; validar com `signtool verify /pa`.
4. Referência: https://www.electron.build/code-signing-win

## Plano: auto-update

1. Usar `electron-updater` com provedor GitHub Releases ou servidor genérico (HTTPS).
2. Pré-requisito: builds assinados (a verificação de assinatura do update depende disso no Windows).
3. Canal `latest` com `latest.yml` + `.blockmap` (já gerado pelo NSIS).
4. A atualização só é aplicada com confirmação do usuário e sem execuções ativas (o `RuntimeService` expõe `activeRunIds()`).
5. Referência: https://www.electron.build/auto-update

## Plano: macOS e Linux

- macOS: `dmg` + notarização (Apple Developer ID); `safeStorage` usa o Keychain. Validar o encerramento da árvore de processos (grupo de processos POSIX).
- Linux: `AppImage`/`deb`; `safeStorage` depende de libsecret/kwallet (sem backend seguro, as credenciais não são salvas).
- Executar `pnpm test` e o smoke test em cada plataforma antes de publicar.
