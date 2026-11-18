import type { ReactNode } from 'react';

type Block =
  | { type: 'code'; lang: string; text: string }
  | { type: 'heading'; level: number; text: string }
  | { type: 'list'; ordered: boolean; items: string[] }
  | { type: 'quote'; text: string }
  | { type: 'rule' }
  | { type: 'paragraph'; text: string };

/** Subconjunto de Markdown das respostas das CLIs. Gera elementos React; nunca injeta HTML. */
export function Markdown({ text, projectPath = null }: { text: string; projectPath?: string | null }) {
  return (
    <div className="markdown">
      {parseBlocks(text).map((block, index) => (
        <MarkdownBlock key={index} block={block} projectPath={projectPath} />
      ))}
    </div>
  );
}

function MarkdownBlock({ block, projectPath }: { block: Block; projectPath: string | null }) {
  switch (block.type) {
    case 'code':
      return (
        <pre className="markdown-code" data-lang={block.lang || undefined}>
          <code>{block.text}</code>
        </pre>
      );
    case 'heading': {
      const content = inline(block.text, projectPath);
      if (block.level === 1) return <h3>{content}</h3>;
      if (block.level === 2) return <h4>{content}</h4>;
      return <h5>{content}</h5>;
    }
    case 'list': {
      const items = block.items.map((item, index) => <li key={index}>{inline(item, projectPath)}</li>);
      return block.ordered ? <ol>{items}</ol> : <ul>{items}</ul>;
    }
    case 'quote':
      return <blockquote>{inline(block.text, projectPath)}</blockquote>;
    case 'rule':
      return <hr />;
    case 'paragraph':
      return <p>{inline(block.text, projectPath)}</p>;
  }
}

function parseBlocks(source: string): Block[] {
  const lines = source.replace(/\r\n/g, '\n').split('\n');
  const blocks: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    const fence = /^\s*(```|~~~)\s*([\w+-]*)/.exec(line);
    if (fence) {
      const body: string[] = [];
      i++;
      while (i < lines.length && !lines[i]!.trim().startsWith(fence[1]!)) body.push(lines[i++]!);
      i++;
      blocks.push({ type: 'code', lang: fence[2] ?? '', text: body.join('\n') });
      continue;
    }
    if (!line.trim()) {
      i++;
      continue;
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      blocks.push({ type: 'heading', level: heading[1]!.length, text: heading[2]! });
      i++;
      continue;
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      blocks.push({ type: 'rule' });
      i++;
      continue;
    }
    const listMatch = /^\s*([-*+]|\d+[.)])\s+/.exec(line);
    if (listMatch) {
      const ordered = /\d/.test(listMatch[1]!);
      const items: string[] = [];
      while (i < lines.length) {
        const current = lines[i]!;
        const item = /^\s*([-*+]|\d+[.)])\s+(.*)$/.exec(current);
        if (item && /\d/.test(item[1]!) === ordered) {
          items.push(item[2]!);
        } else if (current.trim() && /^\s{2,}/.test(current) && items.length > 0) {
          items[items.length - 1] += ` ${current.trim()}`;
        } else {
          break;
        }
        i++;
      }
      blocks.push({ type: 'list', ordered, items });
      continue;
    }
    if (/^\s*>/.test(line)) {
      const quote: string[] = [];
      while (i < lines.length && /^\s*>/.test(lines[i]!)) quote.push(lines[i++]!.replace(/^\s*>\s?/, ''));
      blocks.push({ type: 'quote', text: quote.join(' ') });
      continue;
    }
    const paragraph: string[] = [];
    while (i < lines.length) {
      const current = lines[i]!;
      if (!current.trim() || /^(#{1,6})\s|^\s*(```|~~~)|^\s*>|^\s*([-*+]|\d+[.)])\s+/.test(current)) break;
      paragraph.push(current.trim());
      i++;
    }
    blocks.push({ type: 'paragraph', text: paragraph.join('\n') });
  }
  return blocks;
}

const INLINE = /(`[^`]+`)|(\*\*[^*]+\*\*|__[^_]+__)|(\*[^*\s][^*]*\*|_[^_\s][^_]*_)|(\[[^\]]+\]\(([^)\s]+)\))/g;

function inline(text: string, projectPath: string | null): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  let key = 0;
  for (const match of text.matchAll(INLINE)) {
    const index = match.index ?? 0;
    if (index > last) out.push(text.slice(last, index));
    const token = match[0];
    if (match[1]) out.push(<code key={key++}>{token.slice(1, -1)}</code>);
    else if (match[2]) out.push(<strong key={key++}>{inline(token.slice(2, -2), projectPath)}</strong>);
    else if (match[3]) out.push(<em key={key++}>{inline(token.slice(1, -1), projectPath)}</em>);
    else if (match[4]) {
      const href = match[5] ?? '';
      const label = token.slice(1, token.indexOf(']('));
      if (/^https?:\/\//i.test(href)) {
        out.push(
          <a key={key++} href={href} target="_blank" rel="noreferrer">
            {label}
          </a>,
        );
      } else {
        out.push(<code key={key++}>{fileInProject(href, projectPath) ?? label}</code>);
      }
    }
    last = index + token.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

/** Caminho do arquivo depois da pasta do projeto. Links de arquivo não abrem no chat. */
export function fileInProject(href: string, projectPath: string | null): string | null {
  let decoded = href;
  try {
    decoded = decodeURIComponent(href);
  } catch {
    decoded = href;
  }
  decoded = decoded.replace(/^file:\/\//i, '');
  if (/^\/[A-Za-z]:[\\/]/.test(decoded)) decoded = decoded.slice(1);
  const file = decoded.replace(/\\/g, '/').replace(/\/+$/, '');
  if (!projectPath) return null;
  const root = projectPath.replace(/\\/g, '/').replace(/\/+$/, '');
  const fileKey = file.toLowerCase();
  const rootKey = root.toLowerCase();
  if (!fileKey.startsWith(`${rootKey}/`)) return null;
  return file.slice(root.length + 1);
}

/** Texto ao lado da ação. Caminho de arquivo fora do projeto fica oculto. */
export function visibleProjectText(text: string, projectPath: string | null): string | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  const normalized = trimmed.replace(/\\\\/g, '\\');
  const unquoted = normalized.replace(/^"+|"+$/g, '');
  const direct = fileInProject(unquoted, projectPath);
  if (direct) return direct;
  const absolute = [...normalized.replace(/\\/g, '/').matchAll(/(?:^|[\s"'=])([A-Za-z]:\/[^\s"']+)/g)].map((match) => match[1]!.replace(/[),.;]+$/, ''));
  if (absolute.length === 0) return trimmed;
  if (!projectPath) return null;
  const root = projectPath.replace(/\\/g, '/').replace(/\/+$/, '');
  const rootKey = root.toLowerCase();
  const outside = absolute.some((found) => {
    const key = found.toLowerCase();
    if (key === rootKey || key.startsWith(`${rootKey}/`)) return false;
    return !rootKey.startsWith(key);
  });
  if (outside) return null;
  const rootPattern = projectPath.replace(/[\\/]+$/, '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/[\\/]/g, '[\\\\/]');
  const replaced = normalized.replace(new RegExp(rootPattern, 'gi'), '').replace(/^[\\/"\s]+/, '').trim();
  return replaced || null;
}
