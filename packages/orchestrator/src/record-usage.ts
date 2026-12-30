import { usageSlices } from '@bonsai-agent-studio/agent-adapters';
import type { BonsaiAgentStudioDatabase, UsageEventInput, UsageSource } from '@bonsai-agent-studio/persistence';

/** Grava o uso final do turno. Falha aqui não interrompe o chat nem o agente. */
export function recordCliUsage(
  db: BonsaiAgentStudioDatabase,
  input: {
    adapterId: string;
    model: string | null;
    projectId: string | null;
    projectName: string;
    projectPath: string;
    source: UsageSource;
    sessionId: string | null;
    accountId?: string | null;
    usage: Record<string, unknown> | null;
  },
): void {
  try {
    const slices = usageSlices(input.usage);
    const events: UsageEventInput[] = [];
    for (const slice of slices) {
      const reported = slice.costUsd != null;
      events.push({
        adapterId: input.adapterId,
        model: slice.model?.trim() || input.model?.trim() || '',
        projectId: input.projectId,
        projectName: input.projectName,
        projectPath: input.projectPath,
        source: input.source,
        sessionId: input.sessionId,
        accountId: input.accountId ?? null,
        inputTokens: slice.inputTokens,
        outputTokens: slice.outputTokens,
        cacheTokens: slice.cacheTokens,
        costUsd: reported ? slice.costUsd : null,
        costSource: reported ? 'reported' : null,
      });
    }
    db.usage.record(events);
  } catch {
    // O consumo é um registro à parte. O turno segue mesmo se a gravação falhar.
  }
}
