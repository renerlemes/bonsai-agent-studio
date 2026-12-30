import type { ReactNode } from 'react';
import type { ColumnIcon } from '@bonsai-agent-studio/contracts';

export const COLUMN_ICON_LABEL: Record<ColumnIcon, string> = {
  circle: 'Círculo',
  'circle-dot': 'Círculo com ponto',
  square: 'Quadrado',
  terminal: 'Terminal',
  code: 'Código',
  bug: 'Inseto',
  'git-merge': 'Merge',
  check: 'Concluído',
  flag: 'Bandeira',
  list: 'Lista',
  eye: 'Revisão',
  play: 'Executar',
};

function glyph(name: ColumnIcon): ReactNode {
  if (name === 'circle') return <circle cx="8" cy="8" r="5.1" fill="none" stroke="currentColor" strokeWidth="1.4" />;
  if (name === 'circle-dot') {
    return (
      <>
        <circle cx="8" cy="8" r="5.1" fill="none" stroke="currentColor" strokeWidth="1.4" />
        <circle cx="8" cy="8" r="1.7" fill="currentColor" />
      </>
    );
  }
  if (name === 'square') return <rect x="3.1" y="3.1" width="9.8" height="9.8" rx="1.6" fill="none" stroke="currentColor" strokeWidth="1.4" />;
  if (name === 'terminal') {
    return (
      <>
        <rect x="2.4" y="3.1" width="11.2" height="9.8" rx="1.5" fill="none" stroke="currentColor" strokeWidth="1.3" />
        <path d="M5 6.3 6.8 8 5 9.7M8.2 10.1h2.7" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
      </>
    );
  }
  if (name === 'code') {
    return <path d="M6.1 4.6 3.3 8l2.8 3.4M9.9 4.6 12.7 8 9.9 11.4" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />;
  }
  if (name === 'bug') {
    return (
      <>
        <path d="M8 3.1v1.3M5.7 4.7 4.6 3.6M10.3 4.7l1.1-1.1" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
        <ellipse cx="8" cy="9.2" rx="2.5" ry="3.1" fill="none" stroke="currentColor" strokeWidth="1.3" />
        <path d="M3.3 8h2.3M10.4 8h2.3M3.5 10.6h2.1M10.4 10.6h2.1" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
      </>
    );
  }
  if (name === 'git-merge') {
    return (
      <>
        <circle cx="4.6" cy="4.2" r="1.5" fill="none" stroke="currentColor" strokeWidth="1.3" />
        <circle cx="4.6" cy="11.8" r="1.5" fill="none" stroke="currentColor" strokeWidth="1.3" />
        <circle cx="11.4" cy="8" r="1.5" fill="none" stroke="currentColor" strokeWidth="1.3" />
        <path d="M4.6 5.7v4.6M6.1 8h3.8" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
      </>
    );
  }
  if (name === 'check') return <path d="M3.4 8.3 6.4 11.2 12.6 4.8" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />;
  if (name === 'flag') return <path d="M4.4 2.7v10.6M4.4 3.2h7.3L9.5 5.7l2.2 2.5H4.4" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" strokeLinecap="round" />;
  if (name === 'list') {
    return (
      <>
        <path d="M6.2 4.4h6.2M6.2 8h6.2M6.2 11.6h6.2" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
        <circle cx="3.8" cy="4.4" r="0.8" fill="currentColor" />
        <circle cx="3.8" cy="8" r="0.8" fill="currentColor" />
        <circle cx="3.8" cy="11.6" r="0.8" fill="currentColor" />
      </>
    );
  }
  if (name === 'eye') {
    return (
      <>
        <path d="M1.8 8S4.2 4.4 8 4.4 14.2 8 14.2 8 11.8 11.6 8 11.6 1.8 8 1.8 8z" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
        <circle cx="8" cy="8" r="1.6" fill="none" stroke="currentColor" strokeWidth="1.3" />
      </>
    );
  }
  return <path d="M5.2 3.4v9.2L12.4 8 5.2 3.4z" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />;
}

export function ColumnGlyph({ name }: { name: ColumnIcon }) {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      {glyph(name)}
    </svg>
  );
}

export function GripIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="5.5" cy="3.5" r="1.05" fill="currentColor" />
      <circle cx="10.5" cy="3.5" r="1.05" fill="currentColor" />
      <circle cx="5.5" cy="8" r="1.05" fill="currentColor" />
      <circle cx="10.5" cy="8" r="1.05" fill="currentColor" />
      <circle cx="5.5" cy="12.5" r="1.05" fill="currentColor" />
      <circle cx="10.5" cy="12.5" r="1.05" fill="currentColor" />
    </svg>
  );
}
