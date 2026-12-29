import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { AdapterStatus, AssistantAccount } from '@agent-studio/contracts';
import { call, errorMessage } from '../api';
import { listedAssistants } from '../listed-assistants';
import { useAsync } from '../hooks';
import { CloseIcon, LockIcon, PencilIcon, RunningIcon, TrashIcon } from '../icons';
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
  const accounts = useAsync(() => call('accounts.list', {}), []);
  const [managing, setManaging] = useState<{ id: string; action: 'install' | 'remove' } | null>(null);
  const [saving, setSaving] = useState(false);
  const [loggingId, setLoggingId] = useState<string | null>(null);
  const [draft, setDraft] = useState<{ adapterId: string; id: string | null; name: string } | null>(null);
  const managingRef = useRef<string | null>(null);
  const [issue, setIssue] = useState<string | null>(null);

  const reloadAdapters = async () => {
    adapters.setData(await call('adapters.status', { refresh: true }));
  };
  const reloadAccounts = async () => {
    accounts.setData(await call('accounts.list', {}));
  };

  const manage = async (status: AdapterStatus, action: 'install' | 'remove') => {
    if (managingRef.current) return;
    if (action === 'remove') {
      const accepted = await confirmAction(`Remover “${status.displayName}” deste computador?`, {
        title: 'Remover assistente',
        confirmLabel: 'Remover',
      });
      if (!accepted) return;
    }
    managingRef.current = status.adapterId;
    setManaging({ id: status.adapterId, action });
    setIssue(null);
    try {
      const result = await call(action === 'install' ? 'adapters.install' : 'adapters.remove', { adapterId: status.adapterId });
      if (!result.ok) setIssue(result.message);
      if (result.ok && onExecutables) {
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

  const saveAccount = async () => {
    if (!draft || saving) return;
    const name = draft.name.trim();
    if (!name) {
      setIssue('Informe o nome da conta.');
      return;
    }
    setSaving(true);
    setIssue(null);
    try {
      await call('accounts.save', { id: draft.id ?? undefined, adapterId: draft.adapterId, name });
      setDraft(null);
      await reloadAccounts();
    } catch (err) {
      setIssue(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const login = async (account: AssistantAccount) => {
    if (loggingId) return;
    setLoggingId(account.id);
    setIssue(null);
    try {
      const result = await call('accounts.login', { id: account.id });
      if (result.cancelled) return;
      accounts.setData((accounts.data ?? []).map((item) => (item.id === result.account.id ? result.account : item)));
      if (!result.ok) setIssue(result.message);
    } catch (err) {
      setIssue(errorMessage(err));
    } finally {
      setLoggingId(null);
    }
  };

  const onLock = (account: AssistantAccount) => {
    if (loggingId === account.id) {
      void call('accounts.cancel', {});
      return;
    }
    void login(account);
  };

  const removeAccount = async (account: AssistantAccount) => {
    const accepted = await confirmAction(`Excluir a conta “${account.name}”? A pasta dela também é apagada.`, {
      title: 'Excluir conta',
      confirmLabel: 'Excluir',
    });
    if (!accepted) return;
    setIssue(null);
    try {
      await call('accounts.delete', { id: account.id });
      await reloadAccounts();
    } catch (err) {
      setIssue(errorMessage(err));
    }
  };

  return (
    <div className={embedded ? 'settings-embed settings-centered' : 'page'}>
      <PageHeader title="Assistentes" subtitle="Codex CLI, Claude Code e Gemini CLI" />
      <ErrorBanner message={adapters.error ?? accounts.error ?? issue} onClose={() => setIssue(null)} />
      {adapters.loading && !adapters.data ? <Loading /> : null}
      <div className="about-groups">
        {listedAssistants(adapters.data).map((status) => (
          <AdapterCard
            key={status.adapterId}
            status={status}
            accounts={(accounts.data ?? []).filter((account) => account.adapterId === status.adapterId)}
            busy={managing?.id === status.adapterId}
            locked={managing !== null && managing.id !== status.adapterId}
            checkingId={loggingId}
            onManage={(action) => void manage(status, action)}
            onAdd={() => setDraft({ adapterId: status.adapterId, id: null, name: '' })}
            onEdit={(account) => setDraft({ adapterId: account.adapterId, id: account.id, name: account.name })}
            onLock={(account) => onLock(account)}
            onDelete={(account) => void removeAccount(account)}
          />
        ))}
      </div>
      {draft ? (
        <AccountNameDialog
          title={draft.id ? 'Editar conta' : 'Adicionar conta'}
          name={draft.name}
          saving={saving}
          onName={(name) => setDraft({ ...draft, name })}
          onClose={() => {
            if (!saving) setDraft(null);
          }}
          onSubmit={() => void saveAccount()}
        />
      ) : null}
    </div>
  );
}

function AdapterCard({
  status: a,
  accounts,
  busy,
  locked,
  checkingId,
  onManage,
  onAdd,
  onEdit,
  onLock,
  onDelete,
}: {
  status: AdapterStatus;
  accounts: AssistantAccount[];
  busy: boolean;
  locked: boolean;
  checkingId: string | null;
  onManage: (action: 'install' | 'remove') => void;
  onAdd: () => void;
  onEdit: (account: AssistantAccount) => void;
  onLock: (account: AssistantAccount) => void;
  onDelete: (account: AssistantAccount) => void;
}) {
  const installed = a.installed;
  const fileAction = installed ? 'remove' : 'install';
  const blocked = busy || locked;
  return (
    <section className="assistant-card">
      <div className="assistant-card-head">
        <div className="assistant-card-text">
          <h2>{a.displayName}</h2>
          {a.version ? <p className="assistant-version">{a.version}</p> : null}
        </div>
        {a.manageable ? (
          <div className="assistant-card-actions">
            <button type="button" className="about-action" disabled={blocked} onClick={() => onManage(fileAction)}>
              {busy ? (fileAction === 'remove' ? 'Removendo…' : 'Instalando…') : fileAction === 'remove' ? 'Remover' : 'Instalar'}
            </button>
          </div>
        ) : null}
      </div>
      {installed ? (
        <div className="assistant-accounts">
          <div className="assistant-accounts-bar">
            <button type="button" className="about-action" disabled={blocked || checkingId !== null} onClick={onAdd}>
              Adicionar conta
            </button>
          </div>
          {accounts.length > 0 ? (
            <div className="task-table assistant-account-table">
              <div className="task-table-head">
                <span>Nome</span>
                <span />
              </div>
              {accounts.map((account) => {
                const checking = checkingId === account.id;
                const authed = account.auth === 'authenticated';
                return (
                  <div key={account.id} className="task-row">
                    <span className="ellipsis">{account.name}</span>
                    <div className="task-actions">
                      <button
                        type="button"
                        className={`task-icon${checking ? ' is-testing' : authed ? ' is-ok' : ' is-error'}`}
                        title={checking ? 'Cancelar autenticação' : authed ? 'Autenticado' : 'Autenticar'}
                        aria-label={checking ? `Cancelar autenticação de ${account.name}` : authed ? `Autenticar ${account.name} de novo` : `Autenticar ${account.name}`}
                        disabled={!checking && (blocked || checkingId !== null)}
                        onClick={() => onLock(account)}
                      >
                        {checking ? <RunningIcon /> : <LockIcon />}
                      </button>
                      <button type="button" className="task-icon" title="Editar" aria-label={`Editar ${account.name}`} disabled={blocked || checkingId !== null} onClick={() => onEdit(account)}>
                        <PencilIcon />
                      </button>
                      <button type="button" className="task-icon" title="Excluir" aria-label={`Excluir ${account.name}`} disabled={blocked || checkingId !== null} onClick={() => onDelete(account)}>
                        <TrashIcon />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

function AccountNameDialog({
  title,
  name,
  saving,
  onName,
  onClose,
  onSubmit,
}: {
  title: string;
  name: string;
  saving: boolean;
  onName: (name: string) => void;
  onClose: () => void;
  onSubmit: () => void;
}) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);
  return createPortal(
    <div className="confirm-backdrop confirm-host" onMouseDown={onClose}>
      <form
        className="confirm-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="account-name-title"
        onMouseDown={(event) => event.stopPropagation()}
        onSubmit={(event) => {
          event.preventDefault();
          onSubmit();
        }}
      >
        <div className="confirm-head">
          <h2 id="account-name-title">{title}</h2>
          <button type="button" className="confirm-close" aria-label="Fechar" onClick={onClose}>
            <CloseIcon />
          </button>
        </div>
        <div className="confirm-body">
          <label className="field">
            <span>Nome</span>
            <input value={name} autoFocus disabled={saving} onChange={(event) => onName(event.target.value)} />
          </label>
        </div>
        <div className="confirm-actions">
          <button type="submit" className="btn btn-primary" disabled={saving || !name.trim()}>
            {title === 'Adicionar conta' ? 'Adicionar' : 'Salvar'}
          </button>
        </div>
      </form>
    </div>,
    document.body,
  );
}
