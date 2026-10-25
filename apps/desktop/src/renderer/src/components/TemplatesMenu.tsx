import { useState } from 'react';
import type { TemplateInfo } from '@agent-studio/contracts';
import { call } from '../api';
import { useAction, useAsync } from '../hooks';
import { Button } from '../ui';

/** Instala um template embutido (definido em `templates/` e no pacote orchestrator). */
export function TemplatesMenu({ kind, onInstalled }: { kind: TemplateInfo['kind']; onInstalled(id: string): void }) {
  const templates = useAsync(() => call('templates.list', {}), []);
  const action = useAction();
  const [choice, setChoice] = useState('');
  const list = templates.data?.filter((t) => t.kind === kind) ?? [];
  if (list.length === 0) return null;
  const install = () =>
    action.run(async () => {
      if (!choice) return;
      const r = await call('templates.install', { kind, id: choice, projectId: null });
      setChoice('');
      onInstalled(r.id);
    });
  return (
    <span className="row gap" title={action.error ?? undefined}>
      <select value={choice} onChange={(e) => setChoice(e.target.value)} aria-label="Template">
        <option value="">Templates…</option>
        {list.map((t) => (
          <option key={t.id} value={t.id} title={t.description}>
            {t.name}
          </option>
        ))}
      </select>
      <Button onClick={() => void install()} disabled={!choice || action.busy}>
        Instalar
      </Button>
      {action.error ? <span className="text-danger small">{action.error}</span> : null}
    </span>
  );
}
