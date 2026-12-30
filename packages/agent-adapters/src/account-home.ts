/**
 * Pasta isolada da conta, no lugar do diretório padrão da CLI.
 * Codex: `CODEX_HOME` — https://developers.openai.com/codex/cli/reference
 * Claude Code: `CLAUDE_CONFIG_DIR` — https://code.claude.com/docs/en/settings
 * Cursor e OpenCode não têm variável documentada para isolar a pasta da conta; ficam vazias.
 * No Cursor o login (`cursor-agent login`) vale para a máquina inteira.
 */
export function accountHomeEnv(adapterId: string, homePath: string): Record<string, string> {
  if (adapterId === 'codex-cli') return { CODEX_HOME: homePath };
  if (adapterId === 'claude-code') return { CLAUDE_CONFIG_DIR: homePath };
  return {};
}
