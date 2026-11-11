import { useRef, useState } from 'react';
import type { AdapterStatus } from '@agent-studio/contracts';
import { call, errorMessage } from '../api';
import { useAsync } from '../hooks';
import { ErrorBanner, Loading, PageHeader, confirmAction } from '../ui';

export function AssistantsPage({
  embedded = false,
  onExecutables,
}: {
  embedded?: boolean;
  /** Atualiza o rascunho das configurações depois que a instalação grava o executável. */
  onExecutables?: (next: Record<string, string>) => void;
}) {
  const adapters = useAsync(() => call('adapters.status', {}), []);
  const [managing, setManaging] = useState<{ id: string; action: 'install' | 'remove' | 'login' } | null>(null);
  const managingRef = useRef<string | null>(null);
  const [issue, setIssue] = useState<string | null>(null);

  const reloadAdapters = async () => {
    adapters.setData(await call('adapters.status', { refresh: true }));
  };

  const manage = async (status: AdapterStatus, action: 'install' | 'remove' | 'login') => {
    if (managingRef.current) return;
    if (action === 'remove') {
      const accepted = await confirmAction(`Remover ${status.displayName} deste computador?`, {
        title: 'Remover assistente',
        confirmLabel: 'Remover',
      });
      if (!accepted) return;
    }
    managingRef.current = status.adapterId;
    setManaging({ id: status.adapterId, action });
    setIssue(null);
    try {
      const channel = action === 'install' ? 'adapters.install' : action === 'remove' ? 'adapters.remove' : 'adapters.login';
      const result = await call(channel, { adapterId: status.adapterId });
      if (!result.ok) setIssue(result.message);
      if (result.ok && action !== 'login' && onExecutables) {
        const saved = await call('settings.get', {});
        onExecutables(saved.adapterExecutables);
      }
      await reloadAdapters();
    } catch (err) {
      setIssue(errorMessage(err));
    } finally {
      managingRef.current = null;
      setManaging(null);
    }
  };

  return (
    <div className={embedded ? 'settings-embed settings-centered' : 'page'}>
      <PageHeader title="Assistentes" subtitle="Codex CLI, Claude Code e Gemini CLI." />
      <ErrorBanner message={adapters.error ?? issue} onClose={() => setIssue(null)} />
      {adapters.loading && !adapters.data ? <Loading /> : null}
      <div className="about-groups">
        {adapters.data?.filter((a) => a.adapterId !== 'opencode').map((a) => (
          <AdapterCard
            key={a.adapterId}
            status={a}
            busy={managing?.id === a.adapterId}
            locked={managing !== null && managing.id !== a.adapterId}
            pendingAction={managing?.id === a.adapterId ? managing.action : null}
            onManage={(action) => void manage(a, action)}
          />
        ))}
      </div>
    </div>
  );
}

function AdapterCard({
  status: a,
  busy,
  locked,
  pendingAction,
  onManage,
}: {
  status: AdapterStatus;
  busy: boolean;
  locked: boolean;
  pendingAction: 'install' | 'remove' | 'login' | null;
  onManage: (action: 'install' | 'remove' | 'login') => void;
}) {
  const installed = a.installed;
  const fileAction = installed ? 'remove' : 'install';
  const showLogin = installed && a.canLogin && a.auth !== 'authenticated';
  const blocked = busy || locked;
  const showFile = a.manageable;
  if (!showFile && !showLogin) {
    return (
      <section className="assistant-card">
        <h2>{a.displayName}</h2>
        <p className="assistant-version">{a.version ?? '—'}</p>
      </section>
    );
  }
  return (
    <section className="assistant-card">
      <h2>{a.displayName}</h2>
      <p className="assistant-version">{a.version ?? '—'}</p>
      <div className="assistant-card-actions">
        {showLogin ? (
          <button type="button" className="about-action" disabled={blocked} onClick={() => onManage('login')}>
            {busy && pendingAction === 'login' ? 'Autenticando…' : 'Autenticar'}
          </button>
        ) : null}
        {showFile ? (
          <button
            type="button"
            className="about-action"
            disabled={blocked}
            onClick={() => onManage(fileAction)}
          >
            {busy && pendingAction !== 'login' ? (fileAction === 'remove' ? 'Removendo…' : 'Instalando…') : fileAction === 'remove' ? 'Remover' : 'Instalar'}
          </button>
        ) : null}
      </div>
    </section>
  );
}
