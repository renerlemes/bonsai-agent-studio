/** Uso de um turno, já separado quando a CLI manda mais de um modelo. */
export interface UsageSlice {
  model: string | null;
  inputTokens: number;
  outputTokens: number;
  cacheTokens: number;
  /** Entrada + saída + cache que não está dentro da entrada. */
  tokens: number;
  costUsd: number | null;
}

/**
 * Lê o objeto final do turno. Não soma eventos intermediários: Codex, Claude e Gemini
 * mandam o total acumulado nesse objeto.
 * Cache do Codex já vem dentro de `input_tokens`. No Claude, cache de leitura e de criação é à parte.
 */
export function usageSlices(raw: Record<string, unknown> | null | undefined): UsageSlice[] {
  if (!raw) return [];
  const nested = geminiSlices(raw);
  const slices = nested.length > 0 ? nested : modelSlices(raw);
  if (slices.length === 0) {
    const flat = flatSlice(raw, null);
    return flat.tokens > 0 || flat.costUsd != null ? [flat] : [];
  }
  if (slices.length === 1 && slices[0]!.costUsd == null) {
    const parent = readCost(raw);
    if (parent != null) slices[0] = { ...slices[0]!, costUsd: parent };
  }
  return slices.filter((slice) => slice.tokens > 0 || slice.costUsd != null);
}

function modelSlices(raw: Record<string, unknown>): UsageSlice[] {
  const models = asRecord(raw.modelUsage) ?? asRecord(raw.model_usage);
  if (!models) return [];
  const slices: UsageSlice[] = [];
  for (const [model, value] of Object.entries(models)) {
    const row = asRecord(value);
    if (!row) continue;
    const slice = flatSlice(row, model.trim() || null);
    if (slice.tokens > 0 || slice.costUsd != null) slices.push(slice);
  }
  return slices;
}

function geminiSlices(raw: Record<string, unknown>): UsageSlice[] {
  const models = asRecord(raw.models);
  if (!models) return [];
  const slices: UsageSlice[] = [];
  for (const [model, value] of Object.entries(models)) {
    const tokens = asRecord(asRecord(value)?.tokens);
    if (!tokens) continue;
    const prompt = num(tokens.prompt) ?? num(tokens.input) ?? 0;
    const output = (num(tokens.candidates) ?? num(tokens.output) ?? 0) + (num(tokens.thoughts) ?? 0);
    const total = num(tokens.total);
    const summed = prompt + output;
    const count = total != null && total > 0 ? total : summed;
    if (count <= 0) continue;
    // `prompt` já inclui o cache. Se o total da CLI não fecha a soma, guarda o total numa coluna só.
    const inputTokens = total != null && total > 0 && total !== summed ? count : prompt;
    const outputTokens = inputTokens === count ? 0 : output;
    slices.push({
      model: model.trim() || null,
      inputTokens,
      outputTokens,
      cacheTokens: 0,
      tokens: inputTokens + outputTokens,
      costUsd: null,
    });
  }
  return slices;
}

function flatSlice(usage: Record<string, unknown>, model: string | null): UsageSlice {
  const input = num(usage.input_tokens) ?? num(usage.inputTokens) ?? num(usage.prompt_tokens) ?? num(usage.promptTokenCount) ?? 0;
  const outputBase = num(usage.output_tokens) ?? num(usage.outputTokens) ?? num(usage.completion_tokens) ?? num(usage.candidatesTokenCount) ?? num(usage.responseTokenCount) ?? 0;
  const reasoning = num(usage.reasoning_output_tokens) ?? num(usage.reasoning_tokens) ?? num(usage.reasoningTokens) ?? 0;
  const output = outputBase > 0 ? outputBase : reasoning;
  const cache = (num(usage.cache_read_input_tokens) ?? num(usage.cacheReadInputTokens) ?? 0) + (num(usage.cache_creation_input_tokens) ?? num(usage.cacheCreationInputTokens) ?? 0);
  return {
    model,
    inputTokens: whole(input),
    outputTokens: whole(output),
    cacheTokens: whole(cache),
    tokens: whole(input) + whole(output) + whole(cache),
    costUsd: readCost(usage),
  };
}

function readCost(usage: Record<string, unknown>): number | null {
  const direct = num(usage.total_cost_usd) ?? num(usage.cost_usd) ?? num(usage.costUSD) ?? num(usage.cost);
  if (direct != null) return direct;
  return null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function num(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function whole(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  return Math.round(value);
}
