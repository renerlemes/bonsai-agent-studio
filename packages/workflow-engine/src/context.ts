import type { ConditionNodeConfig } from '@bonsai-agent-studio/contracts';

/** Lê um caminho pontilhado apenas em propriedades próprias (sem acesso a protótipos). */
export function getPath(root: unknown, path: string): unknown {
  if (!path) return undefined;
  let current: unknown = root;
  for (const part of path.split('.')) {
    if (current === null || current === undefined) return undefined;
    if (part === '__proto__' || part === 'constructor' || part === 'prototype') return undefined;
    if (Array.isArray(current)) {
      const index = Number(part);
      if (part === 'length') {
        current = current.length;
        continue;
      }
      if (!Number.isInteger(index)) return undefined;
      current = current[index];
      continue;
    }
    if (typeof current !== 'object') return undefined;
    if (!Object.hasOwn(current, part)) return undefined;
    current = (current as Record<string, unknown>)[part];
  }
  return current;
}

function stringify(value: unknown): string {
  if (value === undefined || value === null) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return JSON.stringify(value, null, 2);
}

/** Substitui `{{ caminho }}` pelo valor no contexto. Não executa código. */
export function renderTemplate(template: string, context: unknown): string {
  return template.replace(/\{\{\s*([A-Za-z0-9_.-]+)\s*\}\}/g, (_m, path: string) => stringify(getPath(context, path)));
}

export function evaluateCondition(config: ConditionNodeConfig, context: unknown): boolean {
  const left = getPath(context, config.left);
  const right = config.right;
  switch (config.operator) {
    case 'exists':
      return left !== undefined && left !== null;
    case 'not_exists':
      return left === undefined || left === null;
    case 'eq':
      return looseEquals(left, right);
    case 'neq':
      return !looseEquals(left, right);
    case 'contains':
      return contains(left, right);
    case 'not_contains':
      return !contains(left, right);
    case 'gt':
      return toNumber(left) > toNumber(right);
    case 'lt':
      return toNumber(left) < toNumber(right);
  }
}

function looseEquals(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === undefined || a === null || b === null) return false;
  if (typeof a === 'number' || typeof b === 'number') return toNumber(a) === toNumber(b);
  if (typeof a === 'boolean' || typeof b === 'boolean') return String(a) === String(b);
  return stringify(a) === stringify(b);
}

function contains(container: unknown, needle: unknown): boolean {
  if (Array.isArray(container)) return container.some((item) => looseEquals(item, needle));
  if (typeof container === 'string') return container.includes(stringify(needle));
  return false;
}

function toNumber(v: unknown): number {
  if (typeof v === 'number') return v;
  if (typeof v === 'string' && v.trim() !== '') return Number(v);
  if (typeof v === 'boolean') return v ? 1 : 0;
  return Number.NaN;
}
