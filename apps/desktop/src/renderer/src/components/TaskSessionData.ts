import { TERMINAL_NODE_STATUSES, TERMINAL_RUN_STATUSES, type NodeRun, type RunEvent, type RunStatus, type Task, type WorkflowRun } from '@bonsai-agent-studio/contracts';

const ACTIVE_RUN: ReadonlySet<RunStatus> = new Set(['PENDING', 'STARTING', 'RUNNING', 'WAITING_INPUT', 'WAITING_APPROVAL']);

/** Execução em andamento da tarefa, ou a mais recente se nenhuma estiver ativa. */
export function pickTaskRun(runs: readonly WorkflowRun[], taskId: string): WorkflowRun | null {
  const mine = runs.filter((run) => run.taskId === taskId);
  if (mine.length === 0) return null;
  const active = mine.filter((run) => ACTIVE_RUN.has(run.status));
  const pool = active.length > 0 ? active : mine;
  return [...pool].sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id))[0] ?? null;
}

export function taskVisibleId(task: Task): string {
  const raw = task.source === 'local' ? (task.localNumber == null ? null : String(task.localNumber)) : task.externalKey;
  if (!raw) return task.id;
  return raw.startsWith('#') ? raw : `#${raw}`;
}

export function formatElapsed(startIso: string | null, endIso: string | null, now: number): string {
  if (!startIso) return '—';
  const start = new Date(startIso).getTime();
  if (Number.isNaN(start)) return '—';
  const end = endIso ? new Date(endIso).getTime() : now;
  if (Number.isNaN(end)) return '—';
  const total = Math.max(0, Math.floor((end - start) / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  if (hours > 0) return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`;
  if (minutes > 0) return `${minutes}m ${seconds}s`;
  return `${seconds}s`;
}

export function formatUsd(value: number): string {
  return new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'USD' }).format(value);
}

/** Contagem curta da barra de status: 84000 → 84k, 1200000 → 1,2M. */
export function formatToken(value: number): string {
  const abs = Math.abs(value);
  const sign = value < 0 ? '-' : '';
  if (abs < 1000) return `${sign}${Math.round(abs)}`;
  const scaled = abs < 1_000_000 ? abs / 1000 : abs / 1_000_000;
  const suffix = abs < 1_000_000 ? 'k' : 'M';
  const text = scaled >= 100 ? String(Math.round(scaled)) : scaled.toLocaleString('pt-BR', { maximumFractionDigits: 1 });
  return `${sign}${text}${suffix}`;
}

/** Valor compacto da barra: 0 → $0,00, 0,042 → $0,042. O título usa `formatUsd`. */
export function formatUsdStatus(value: number): string {
  const abs = Math.abs(value);
  if (abs === 0) return '$0,00';
  const digits = abs >= 1 ? 2 : abs >= 0.01 ? 3 : 4;
  const text = abs.toLocaleString('pt-BR', { minimumFractionDigits: digits, maximumFractionDigits: digits });
  return `${value < 0 ? '-' : ''}$${text}`;
}

export interface UsageTotals {
  input: number;
  output: number;
  cache: number;
  costUsd: number | null;
  hasUsage: boolean;
}

const EMPTY_USAGE: UsageTotals = { input: 0, output: 0, cache: 0, costUsd: null, hasUsage: false };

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

function readUsage(usage: Record<string, unknown>): { input: number; output: number; cache: number; cost: number | null } {
  const input = num(usage.input_tokens) ?? num(usage.prompt_tokens) ?? num(usage.promptTokenCount) ?? 0;
  const output =
    (num(usage.output_tokens) ?? num(usage.completion_tokens) ?? num(usage.candidatesTokenCount) ?? num(usage.responseTokenCount) ?? 0) +
    (num(usage.reasoning_output_tokens) ?? num(usage.reasoning_tokens) ?? 0);
  const cache =
    (num(usage.cached_input_tokens) ?? 0) +
    (num(usage.cache_read_input_tokens) ?? 0) +
    (num(usage.cache_creation_input_tokens) ?? 0) +
    (num(usage.cached_tokens) ?? 0);
  return { input, output, cache, cost: readCost(usage) };
}

function readCost(usage: Record<string, unknown>): number | null {
  const direct = num(usage.total_cost_usd) ?? num(usage.cost_usd) ?? num(usage.costUSD) ?? num(usage.cost);
  if (direct != null) return direct;
  const models = asRecord(usage.modelUsage) ?? asRecord(usage.model_usage);
  if (!models) return null;
  let sum = 0;
  let found = false;
  for (const value of Object.values(models)) {
    const row = asRecord(value);
    const part = row ? (num(row.costUSD) ?? num(row.cost_usd) ?? num(row.total_cost_usd) ?? num(row.cost)) : null;
    if (part == null) continue;
    sum += part;
    found = true;
  }
  return found ? sum : null;
}

function addUsage(total: UsageTotals, usage: Record<string, unknown>): UsageTotals {
  const part = readUsage(usage);
  const reported = part.input > 0 || part.output > 0 || part.cache > 0 || part.cost != null;
  if (!reported) return total;
  return {
    input: total.input + part.input,
    output: total.output + part.output,
    cache: total.cache + part.cache,
    costUsd: part.cost == null ? total.costUsd : (total.costUsd ?? 0) + part.cost,
    hasUsage: true,
  };
}

/** Soma o uso emitido pela CLI. Se os eventos não tiverem uso, lê a saída gravada do nó. */
export function summarizeUsage(events: readonly RunEvent[], nodes: readonly NodeRun[] = []): UsageTotals {
  let total = events.reduce((acc, event) => {
    const usage = asRecord(event.payload.usage);
    return usage ? addUsage(acc, usage) : acc;
  }, EMPTY_USAGE);
  if (total.hasUsage) return total;
  for (const node of nodes) {
    const usage = asRecord(asRecord(node.output)?.usage);
    if (usage) total = addUsage(total, usage);
  }
  return total;
}

export function sessionModel(events: readonly RunEvent[]): string | null {
  let model: string | null = null;
  for (const event of events) {
    const value = event.payload.model;
    if (typeof value === 'string' && value.trim()) model = value.trim();
  }
  return model;
}

export function latestPermission(events: readonly RunEvent[]): string | null {
  let permission: string | null = null;
  for (const event of events) {
    if (event.type !== 'process.started') continue;
    const value = event.payload.permission;
    if (typeof value === 'string' && value.trim()) permission = value.trim();
  }
  return permission;
}

/** Ferramenta ou processo ainda sem encerramento correspondente. */
export function currentActivity(events: readonly RunEvent[]): string | null {
  let activity: string | null = null;
  for (const event of events) {
    if (event.type === 'tool.started' || event.type === 'process.started') {
      const command = commandText(event.payload);
      const tool = typeof event.payload.tool === 'string' && event.payload.tool.trim() ? event.payload.tool.trim() : null;
      activity = command ?? tool ?? (event.type === 'process.started' ? 'processo' : 'ferramenta');
    } else if (event.type === 'tool.completed' || event.type === 'process.exited') {
      activity = null;
    }
  }
  return activity;
}

export function activeAgent(run: WorkflowRun, nodes: readonly NodeRun[]): { nodeId: string; agentId: string; label: string } | null {
  const agents = run.graph.nodes.filter((node) => node.type === 'agent');
  if (agents.length === 0) return null;
  const byId = new Map(agents.map((node) => [node.id, node]));
  const related = nodes.filter((node) => byId.has(node.nodeId));
  const active = related.find((node) => !TERMINAL_NODE_STATUSES.includes(node.status));
  const latest = [...related].sort((a, b) => (b.startedAt ?? '').localeCompare(a.startedAt ?? '') || b.attempt - a.attempt)[0];
  const chosen = active ?? latest;
  const node = (chosen ? byId.get(chosen.nodeId) : undefined) ?? agents[0];
  if (!node) return null;
  const agentId = typeof node.config.agentId === 'string' ? node.config.agentId : '';
  return { nodeId: node.id, agentId, label: node.label || node.id };
}

export function isLiveRun(status: RunStatus): boolean {
  return !TERMINAL_RUN_STATUSES.includes(status);
}

export interface TermLine {
  key: string;
  tone: 'out' | 'err' | 'agent' | 'tool' | 'meta' | 'error';
  text: string;
}

function textOf(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? repairMojibake(value) : null;
}

/**
 * A CLI no Windows às vezes lê UTF-8 como CP1252 (`páginas` vira `pÃ¡ginas`, `—` vira `â€”`).
 * Só troca um trecho quando os bytes fecham uma sequência UTF-8. Texto que já está certo fica como está.
 */
export function repairMojibake(text: string): string {
  if (!/[\u00c2-\u00f4]/.test(text) && !text.includes('\u20ac') && !text.includes('\u201c') && !text.includes('\u201d') && !text.includes('\u2018') && !text.includes('\u2019')) return text;
  const chars = [...text];
  let out = '';
  for (let i = 0; i < chars.length; ) {
    const size = utf8SequenceSize(chars, i);
    if (size > 1) {
      out += decodeCp1252Sequence(chars.slice(i, i + size));
      i += size;
    } else {
      out += chars[i] ?? '';
      i += 1;
    }
  }
  return out;
}

const CP1252_BYTE = new Map<number, number>([
  [0x20ac, 0x80],
  [0x201a, 0x82],
  [0x0192, 0x83],
  [0x201e, 0x84],
  [0x2026, 0x85],
  [0x2020, 0x86],
  [0x2021, 0x87],
  [0x02c6, 0x88],
  [0x2030, 0x89],
  [0x0160, 0x8a],
  [0x2039, 0x8b],
  [0x0152, 0x8c],
  [0x017d, 0x8e],
  [0x2018, 0x91],
  [0x2019, 0x92],
  [0x201c, 0x93],
  [0x201d, 0x94],
  [0x2022, 0x95],
  [0x2013, 0x96],
  [0x2014, 0x97],
  [0x02dc, 0x98],
  [0x2122, 0x99],
  [0x0161, 0x9a],
  [0x203a, 0x9b],
  [0x0153, 0x9c],
  [0x017e, 0x9e],
  [0x0178, 0x9f],
]);

function cp1252Byte(char: string): number | null {
  const code = char.codePointAt(0);
  if (code === undefined || code > 0xffff) return null;
  if (code < 0x80 || (code >= 0xa0 && code <= 0xff)) return code;
  if (code === 0x81 || code === 0x8d || code === 0x8f || code === 0x90 || code === 0x9d) return code;
  return CP1252_BYTE.get(code) ?? null;
}

function utf8SequenceSize(chars: readonly string[], start: number): number {
  const lead = cp1252Byte(chars[start] ?? '');
  const need = lead === null ? 0 : lead >= 0xc2 && lead <= 0xdf ? 2 : lead >= 0xe0 && lead <= 0xef ? 3 : lead >= 0xf0 && lead <= 0xf4 ? 4 : 0;
  if (need < 2 || start + need > chars.length) return 0;
  const bytes = [lead as number];
  for (let i = 1; i < need; i += 1) {
    const next = cp1252Byte(chars[start + i] ?? '');
    if (next === null || next < 0x80 || next > 0xbf) return 0;
    bytes.push(next);
  }
  try {
    const decoded = new TextDecoder('utf-8', { fatal: true }).decode(new Uint8Array(bytes));
    return [...decoded].length >= 1 && decoded !== chars.slice(start, start + need).join('') ? need : 0;
  } catch {
    return 0;
  }
}

function decodeCp1252Sequence(chars: readonly string[]): string {
  const bytes = chars.map((char) => cp1252Byte(char) ?? 0);
  return new TextDecoder('utf-8').decode(new Uint8Array(bytes));
}

/** O shell já traz `detail.output`. O MCP deixa o retorno em `result` (texto, content ou structured_content). */
function toolResultText(detail: Record<string, unknown> | null): string | null {
  if (!detail) return null;
  const output = textOf(detail.output);
  if (output) return output;
  return clip(resultText(detail.result) ?? errorText(detail.error));
}

function resultText(value: unknown): string | null {
  const text = textOf(value);
  if (text) return text;
  const record = asRecord(value);
  if (!record) return null;
  const content = contentText(record.content);
  if (content) return content;
  const structured = record.structured_content ?? record.structuredContent;
  if (structured == null) return null;
  const structuredText = textOf(structured);
  if (structuredText) return structuredText;
  return JSON.stringify(structured, null, 2);
}

function contentText(value: unknown): string | null {
  if (!Array.isArray(value)) return null;
  const parts: string[] = [];
  for (const block of value) {
    const text = textOf(block) ?? textOf(asRecord(block)?.text);
    if (text) parts.push(text);
  }
  return parts.length > 0 ? parts.join('\n') : null;
}

function errorText(value: unknown): string | null {
  return textOf(value) ?? textOf(asRecord(value)?.message);
}

function clip(value: string | null, max = 4000): string | null {
  if (!value) return null;
  return value.length > max ? `${value.slice(0, max)}… (${value.length - max} caracteres omitidos)` : value;
}

/** Linha visível do processo. Os `-c mcp_servers.*` viram `MCP: Nome`; o evento guarda os argumentos. */
export function processCommandLine(command: string | null, args: readonly string[]): string {
  const kept: string[] = [];
  const names: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    const override = args[i] === '-c' ? args[i + 1] : undefined;
    if (override?.startsWith('mcp_servers.')) {
      const name = mcpDisplayName(override);
      if (name && !names.includes(name)) names.push(name);
      i += 1;
      continue;
    }
    kept.push(args[i] ?? '');
  }
  const line = [command, kept.join(' ')].filter((part) => part && part.trim()).join(' ');
  if (names.length === 0) return line;
  const note = `MCP: ${names.join(', ')}`;
  return line ? `${line} · ${note}` : note;
}

function mcpDisplayName(override: string): string | null {
  const key = /^mcp_servers\.(?:bonsai_agent_studio_)?([^.=\s]+)/.exec(override)?.[1];
  if (!key) return null;
  const words = key.split('-').filter(Boolean).map((word) => word.charAt(0).toUpperCase() + word.slice(1));
  return words.length > 0 ? words.join(' ') : null;
}

function commandText(payload: Record<string, unknown>): string | null {
  const command = textOf(payload.command);
  const args = Array.isArray(payload.args) ? payload.args.filter((item): item is string => typeof item === 'string') : [];
  if (command || args.length > 0) {
    const line = processCommandLine(command, args);
    if (line) return line;
  }
  const detail = asRecord(payload.detail);
  if (!detail) return null;
  const direct = textOf(detail.command);
  if (direct) return direct;
  const input = asRecord(detail.input);
  return textOf(input?.command) ?? textOf(input?.cmd) ?? textOf(input?.file_path);
}

/** Saída da execução, na ordem em que aconteceu. Uso e sessão ficam na barra de status. */
export function terminalLines(events: readonly RunEvent[]): TermLine[] {
  const lines: TermLine[] = [];
  for (const event of events) {
    const key = String(event.seq);
    switch (event.type) {
      case 'process.started': {
        const command = commandText(event.payload);
        lines.push({ key, tone: 'tool', text: command ? `$ ${command}` : 'processo iniciado' });
        break;
      }
      case 'process.output': {
        const text = textOf(event.payload.text);
        if (!text) break;
        lines.push({ key, tone: event.payload.stream === 'stderr' ? 'err' : 'out', text });
        break;
      }
      case 'process.exited': {
        const code = typeof event.payload.exitCode === 'number' ? String(event.payload.exitCode) : '—';
        lines.push({ key, tone: 'meta', text: `processo encerrou · código ${code}` });
        break;
      }
      case 'agent.message': {
        const text = textOf(event.payload.text);
        if (!text) break;
        lines.push({ key, tone: event.payload.reasoning === true ? 'meta' : 'agent', text });
        break;
      }
      case 'tool.started': {
        const tool = textOf(event.payload.tool) ?? 'ferramenta';
        const command = commandText(event.payload);
        lines.push({ key, tone: 'tool', text: command ? `● ${tool}\n${command}` : `● ${tool}` });
        break;
      }
      case 'tool.completed': {
        const output = toolResultText(asRecord(event.payload.detail));
        if (event.payload.ok === false) lines.push({ key: `${key}-fail`, tone: 'error', text: `${textOf(event.payload.tool) ?? 'ferramenta'} falhou` });
        if (output) lines.push({ key, tone: event.payload.ok === false ? 'error' : 'out', text: output });
        break;
      }
      case 'log': {
        if (asRecord(event.payload.usage)) break;
        const message = textOf(event.payload.message);
        if (!message) break;
        if (event.payload.level === 'error' || event.payload.level === 'warn') lines.push({ key, tone: 'error', text: message });
        else if (typeof event.payload.model === 'string' || message.startsWith('Sessão')) lines.push({ key, tone: 'meta', text: message });
        break;
      }
      case 'approval.requested':
      case 'input.requested': {
        const message = textOf(event.payload.message) ?? (event.type === 'approval.requested' ? 'Aprovação solicitada' : 'Entrada solicitada');
        lines.push({ key, tone: 'tool', text: message });
        break;
      }
      case 'files.changed': {
        const files = Array.isArray(event.payload.files) ? event.payload.files.filter((file): file is string => typeof file === 'string') : [];
        if (files.length > 0) lines.push({ key, tone: 'meta', text: `arquivos · ${files.slice(0, 12).join(', ')}` });
        break;
      }
      case 'run.failed': {
        const message = textOf(event.payload.error) ?? textOf(event.payload.message);
        if (message && !message.startsWith('Nó "')) lines.push({ key, tone: 'error', text: message });
        break;
      }
      default:
        break;
    }
  }
  return lines;
}
