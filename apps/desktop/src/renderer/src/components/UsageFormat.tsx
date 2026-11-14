import type { ReactNode } from 'react';

export function UsageAmount({ value }: { value: number }): ReactNode {
  const amount = value.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return (
    <>
      <span className="usage-metric-currency">US$</span>
      {amount}
    </>
  );
}

export function formatTokens(count: number): string {
  if (count >= 1_000_000) return `${trim(count / 1_000_000)} mi tokens`;
  if (count >= 1000) return `${trim(count / 1000)} mil tokens`;
  return `${count.toLocaleString('pt-BR')} tokens`;
}

export function formatAxisMoney(value: number): string {
  return `US$ ${value.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function trim(value: number): string {
  return value.toLocaleString('pt-BR', { maximumFractionDigits: value >= 10 ? 0 : 1 });
}
