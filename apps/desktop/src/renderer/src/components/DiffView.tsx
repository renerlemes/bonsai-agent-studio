interface DiffRow {
  kind: 'add' | 'del' | 'hunk' | 'ctx' | 'note';
  oldNo: number | null;
  newNo: number | null;
  text: string;
}

const HUNK = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

/** Descarta o cabeçalho do arquivo (diff --git, index, ---, +++) e numera as linhas a partir dos hunks. */
function parseDiff(diff: string): DiffRow[] {
  const lines = diff.split('\n');
  let start = lines.findIndex((line) => HUNK.test(line));
  const rows: DiffRow[] = [];
  let oldNo = 0;
  let newNo = 0;
  if (start < 0) {
    // Arquivo novo montado sem hunk: pula `--- /dev/null` e `+++ b/...` e numera tudo como linha adicionada.
    start = lines[0]?.startsWith('--- ') && lines[1]?.startsWith('+++ ') ? 2 : 0;
    newNo = 1;
  }
  for (const line of lines.slice(start)) {
    const hunk = HUNK.exec(line);
    if (hunk) {
      oldNo = Number(hunk[1]);
      newNo = Number(hunk[2]);
      rows.push({ kind: 'hunk', oldNo: null, newNo: null, text: line });
    } else if (line.startsWith('+')) {
      rows.push({ kind: 'add', oldNo: null, newNo: newNo++, text: line });
    } else if (line.startsWith('-')) {
      rows.push({ kind: 'del', oldNo: oldNo++, newNo: null, text: line });
    } else if (line.startsWith('\\')) {
      rows.push({ kind: 'note', oldNo: null, newNo: null, text: line });
    } else {
      rows.push({ kind: 'ctx', oldNo: oldNo++, newNo: newNo++, text: line });
    }
  }
  // O diff termina com quebra de linha; o último item vazio não é uma linha do arquivo.
  if (rows.length > 0 && rows[rows.length - 1]!.kind === 'ctx' && rows[rows.length - 1]!.text === '') rows.pop();
  return rows;
}

export function DiffView({ diff, truncated }: { diff: string; truncated: boolean }) {
  if (!diff.trim()) return <div className="muted pad">Sem diferenças textuais (arquivo binário, renomeado ou sem alterações de conteúdo).</div>;
  const rows = parseDiff(diff);
  return (
    <div className="diff">
      {truncated ? <div className="banner banner-warn">Diff truncado por tamanho.</div> : null}
      <pre>
        {rows.map((row, i) => (
          <div key={i} className={`diff-line ${row.kind === 'ctx' ? '' : row.kind === 'note' ? 'meta' : row.kind}`}>
            <span className="diff-num">{row.oldNo ?? ''}</span>
            <span className="diff-num">{row.newNo ?? ''}</span>
            <span className="diff-text">{row.text || ' '}</span>
          </div>
        ))}
      </pre>
    </div>
  );
}
