import { useState } from 'react';
import type { TemplateInfo } from '@agent-studio/contracts';
import { call } from '../api';
import { useAction, useAsync } from '../hooks';
import { Button, EmptySelectOption } from '../ui';

/** Instala um template embutido (definido em `templates/` e no pacote orchestrator). */
export function TemplatesMenu({ kind, projectId = null, onInstalled }: { kind: TemplateInfo['kind']; projectId?: string | null; onInstalled(id: string): void }) {
  const templates = useAsync(() => call('templates.list', {}), []);
  const action = useAction();
  const [choice, setChoice] = useState('');
  const list = templates.data?.filter((t) => t.kind === kind) ?? [];
  if (!templates.data) return null;
  const install = () =>
    action.run(async () => {
      if (!choice) return;
      if (!projectId) return;
      const r = await call('templates.install', { kind, id: choice, projectId });
      setChoice('');
      onInstalled(r.id);
    });
  return (
    <span className="row gap" title={action.error ?? undefined}>
      <select value={choice} onChange={(e) => setChoice(e.target.value)} aria-label="Template">
        <EmptySelectOption empty={list.length === 0} />
        {list.length > 0 ? <option value="">Templates…</option> : null}
        {list.map((t) => (
          <option key={t.id} value={t.id} title={t.description}>
            {t.name}
          </option>
        ))}
      </select>
      <Button onClick={() => void install()} disabled={!choice || action.busy || !projectId}>
        Instalar
      </Button>
      {action.error ? <span className="text-danger small">{action.error}</span> : null}
    </span>
  );
}
