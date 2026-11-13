import type { AdapterStatus } from '@agent-studio/contracts';

/**
 * Modelos que cada CLI aceita em `--model`.
 * Claude Code: https://code.claude.com/docs/en/model-config
 * Gemini CLI: https://github.com/google-gemini/gemini-cli/blob/main/docs/cli/cli-reference.md
 * Codex CLI: a tela usa `codex debug models` (só os visíveis para a conta). Esta lista é o recurso se o catálogo não vier.
 * https://learn.chatgpt.com/docs/models
 */
export interface AssistantModel {
  id: string;
  label: string;
  description?: string;
}

export const ASSISTANT_MODELS: Record<string, readonly AssistantModel[]> = {
  'claude-code': [
    { id: 'fable', label: 'Fable', description: 'Tarefas mais longas e difíceis' },
    { id: 'opus', label: 'Opus', description: 'Raciocínio complexo' },
    { id: 'sonnet', label: 'Sonnet', description: 'Uso diário' },
    { id: 'haiku', label: 'Haiku', description: 'Tarefas simples' },
  ],
  'codex-cli': [
    { id: 'gpt-6-luna', label: 'GPT-6-Luna', description: 'Tarefas mais simples' },
    { id: 'gpt-5.6-terra', label: 'GPT-5.6-Terra', description: 'Trabalho direto' },
    { id: 'gpt-5.6-luna', label: 'GPT-5.6-Luna', description: 'Tarefas rápidas' },
  ],
  'gemini-cli': [
    { id: 'auto', label: 'Auto', description: 'Escolhe o modelo pro' },
    { id: 'pro', label: 'Pro', description: 'Raciocínio complexo' },
    { id: 'flash', label: 'Flash', description: 'Uso geral' },
    { id: 'flash-lite', label: 'Flash Lite', description: 'Tarefas simples' },
  ],
};

export function assistantConfigured(status: AdapterStatus): boolean {
  return status.installed && (!status.canLogin || status.auth === 'authenticated');
}
