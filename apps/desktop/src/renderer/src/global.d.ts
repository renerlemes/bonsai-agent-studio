import type { BonsaiAgentStudioBridge } from '@bonsai-agent-studio/contracts';

declare global {
  interface Window {
    bonsaiAgentStudio: BonsaiAgentStudioBridge;
  }
}

export {};
