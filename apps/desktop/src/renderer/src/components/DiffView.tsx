export function DiffView({ diff, truncated }: { diff: string; truncated: boolean }) {
  if (!diff.trim()) return <div className="muted pad">Sem diferenças textuais (arquivo binário, renomeado ou sem alterações de conteúdo).</div>;
  return (
    <div className="diff">
      {truncated ? <div className="banner banner-warn">Diff truncado por tamanho.</div> : null}
      <pre>
        {diff.split('\n').map((line, i) => {
          const cls = line.startsWith('+++') || line.startsWith('---') ? 'meta' : line.startsWith('+') ? 'add' : line.startsWith('-') ? 'del' : line.startsWith('@@') ? 'hunk' : '';
          return (
            <div key={i} className={`diff-line ${cls}`}>
              {line || ' '}
            </div>
          );
        })}
      </pre>
    </div>
  );
}
