import type { AgentStudioBridge } from '@agent-studio/contracts';

declare global {
  interface Window {
    agentStudio: AgentStudioBridge;
  }
}

export {};
