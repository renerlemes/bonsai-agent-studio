import { claudeAdapter } from './claude';
import { codexAdapter, codexRejectedUntrustedDirectory } from './codex';
import { geminiAdapter } from './gemini';
import { opencodeAdapter } from './opencode';
import type { AgentAdapter } from './types';

export * from './types';
export * from './account-home';
export * from './runner';
export * from './prompt';
export * from './usage';
export { codexAdapter, claudeAdapter, geminiAdapter, opencodeAdapter, codexRejectedUntrustedDirectory };

/** Ordem de prioridade definida no roadmap. */
export const ADAPTERS: readonly AgentAdapter[] = [codexAdapter, claudeAdapter, geminiAdapter, opencodeAdapter];

export function getAdapter(id: string): AgentAdapter | undefined {
  return ADAPTERS.find((a) => a.id === id);
}
