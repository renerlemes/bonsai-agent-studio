import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { AdapterStatus, AssistantAccount } from '@bonsai-agent-studio/contracts';
import { call, errorMessage } from '../api';
import { listedAssistants } from '../listed-assistants';
import { assistantModels, isModelEnabled } from '../model-options';
import { useAsync } from '../hooks';
import { AssistantIcon, ChevronIcon, CloseIcon, InstallIcon, LockIcon, PencilIcon, PlusIcon, RunningIcon, TrashIcon, UpdateIcon } from '../icons';
import { ErrorBanner, Loading, PageHeader, confirmAction } from '../ui';

export function AssistantsPage({
  embedded = false,
  onExecutables,
  onDisabledAdapters,
  onEnabledModels,
}: {
  embedded?: boolean;
  /** Atualiza o rascunho das configurações depois que a instalação grava o executável. */
  onExecutables?: (next: Record<string, string>) => void;
  /** Atualiza o rascunho das configurações depois de ativar ou desativar um assistente. */
  onDisabledAdapters?: (next: string[]) => void;
  /** Atualiza o rascunho das configurações depois de ativar ou desativar um modelo. */
  onEnabledModels?: (next: Record<string, string[]>) => void;
}) {
  const adapters = useAsync(() => call('adapters.status', {}), []);
  const accounts = useAsync(() => call('accounts.list', {}), []);
  const latest = useAsync(() => call('adapters.latestVersions', {}), []);
  const [managing, setManaging] = useState<{ id: string; action: 'install' | 'remove' | 'update' } | null>(null);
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

  /** Atualizar roda de novo a instalação oficial, que traz a versão mais nova. */
  const manage = async (status: AdapterStatus, action: 'install' | 'remove' | 'update') => {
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
      const result = await call(action === 'remove' ? 'adapters.remove' : 'adapters.install', { adapterId: status.adapterId });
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

  const toggle = async (status: AdapterStatus, enabled: boolean) => {
    if (managingRef.current) return;
    setIssue(null);
    try {
      const { disabledAdapters } = await call('adapters.setEnabled', { adapterId: status.adapterId, enabled });
      adapters.setData((adapters.data ?? []).map((item) => ({ ...item, enabled: !disabledAdapters.includes(item.adapterId) })));
      onDisabledAdapters?.(disabledAdapters);
    } catch (err) {
      setIssue(errorMessage(err));
    }
  };

  const toggleModel = async (status: AdapterStatus, modelId: string, enabled: boolean) => {
    if (managingRef.current) return;
    setIssue(null);
    const next = assistantModels(status)
      .filter((model) => (model.id === modelId ? enabled : isModelEnabled(status, model.id)))
      .map((model) => model.id);
    try {
      const saved = await call('adapters.setModels', { adapterId: status.adapterId, enabledModels: next });
      adapters.setData((adapters.data ?? []).map((item) => (item.adapterId === status.adapterId ? { ...item, enabledModels: next } : item)));
      onEnabledModels?.(saved.enabledModels);
    } catch (err) {
      setIssue(errorMessage(err));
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
      <PageHeader title="Assistentes" subtitle="Gerencie os assistentes instalados neste computador e as contas de cada um" />
      <ErrorBanner message={adapters.error ?? accounts.error ?? issue} onClose={() => setIssue(null)} />
      {adapters.loading && !adapters.data ? <Loading /> : null}
      <div className="about-groups">
        {listedAssistants(adapters.data).map((status) => (
          <AdapterCard
            key={status.adapterId}
            status={status}
            accounts={(accounts.data ?? []).filter((account) => account.adapterId === status.adapterId)}
            busy={managing?.id === status.adapterId}
            busyAction={managing?.id === status.adapterId ? managing.action : null}
            latestVersion={latest.data?.[status.adapterId] ?? null}
            locked={managing !== null && managing.id !== status.adapterId}
            checkingId={loggingId}
            onManage={(action) => void manage(status, action)}
            onToggle={(enabled) => void toggle(status, enabled)}
            onToggleModel={(modelId, enabled) => void toggleModel(status, modelId, enabled)}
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

/** A CLI imprime textos como "codex-cli 0.167.1" ou "2.1.322 (Claude Code)". Mostra só o número, como "v0.167.1". */
function versionLabel(raw: string): string {
  const number = /\d+(?:\.\d+)+(?:[-+][0-9A-Za-z.-]+)?/.exec(raw)?.[0];
  return number ? `v${number}` : raw;
}

function versionParts(raw: string): number[] | null {
  const number = /\d+(?:\.\d+)+/.exec(raw)?.[0];
  return number ? number.split('.').map(Number) : null;
}

function isNewerVersion(latest: string, current: string): boolean {
  const a = versionParts(latest);
  const b = versionParts(current);
  if (!a || !b) return false;
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0);
    if (diff !== 0) return diff > 0;
  }
  return false;
}

function AdapterCard({
  status: a,
  accounts,
  busy,
  busyAction,
  latestVersion,
  locked,
  checkingId,
  onManage,
  onToggle,
  onToggleModel,
  onAdd,
  onEdit,
  onLock,
  onDelete,
}: {
  status: AdapterStatus;
  accounts: AssistantAccount[];
  busy: boolean;
  busyAction: 'install' | 'remove' | 'update' | null;
  latestVersion: string | null;
  locked: boolean;
  checkingId: string | null;
  onManage: (action: 'install' | 'remove' | 'update') => void;
  onToggle: (enabled: boolean) => void;
  onToggleModel: (modelId: string, enabled: boolean) => void;
  onAdd: () => void;
  onEdit: (account: AssistantAccount) => void;
  onLock: (account: AssistantAccount) => void;
  onDelete: (account: AssistantAccount) => void;
}) {
  const installed = a.installed;
  const fileAction = installed ? 'remove' : 'install';
  const blocked = busy || locked;
  const updating = busyAction === 'update';
  const installing = busyAction === 'install';
  const canUpdate = installed && a.manageable && !busy && Boolean(latestVersion && a.version && isNewerVersion(latestVersion, a.version));
  const [expanded, setExpanded] = useState(false);
  const models = assistantModels(a);
  return (
    <section className={a.enabled ? 'assistant-card' : 'assistant-card is-disabled'}>
      <div
        className={installed ? 'assistant-card-head is-expandable' : 'assistant-card-head'}
        role={installed ? 'button' : undefined}
        tabIndex={installed ? 0 : undefined}
        aria-expanded={installed ? expanded : undefined}
        onClick={installed ? () => setExpanded((current) => !current) : undefined}
        onKeyDown={
          installed
            ? (event) => {
                if (event.target !== event.currentTarget || (event.key !== 'Enter' && event.key !== ' ')) return;
                event.preventDefault();
                setExpanded((current) => !current);
              }
            : undefined
        }
      >
        <AssistantIcon adapterId={a.adapterId} className="assistant-icon" />
        <div className="assistant-card-text">
          <h2>
            {a.displayName}
            {a.version ? <span className="assistant-version-inline">{versionLabel(a.version)}</span> : null}
            {canUpdate ? (
              <button
                type="button"
                className="assistant-update"
                title={`Atualizar para ${versionLabel(latestVersion!)}`}
                aria-label={`Atualizar ${a.displayName} para ${versionLabel(latestVersion!)}`}
                disabled={blocked}
                onClick={(event) => {
                  event.stopPropagation();
                  onManage('update');
                }}
              >
                <UpdateIcon />
              </button>
            ) : null}
            {!installed && a.manageable ? (
              <button
                type="button"
                className="assistant-update"
                title={latestVersion ? `Instalar a versão ${versionLabel(latestVersion)}` : 'Instalar'}
                aria-label={`Instalar ${a.displayName}`}
                disabled={blocked}
                onClick={() => onManage('install')}
              >
                <InstallIcon />
              </button>
            ) : null}
          </h2>
          <p className={installed ? 'assistant-status' : 'assistant-status is-missing'}>
            {installed ? null : <span className="assistant-status-dot" aria-hidden="true" />}
            {installed
              ? updating
                ? `Instalado - Atualizando${latestVersion ? ` para a versão ${versionLabel(latestVersion)}` : ''}…`
                : 'Instalado'
              : installing
                ? `Não instalado - Instalando${latestVersion ? ` ${versionLabel(latestVersion)}` : ''}…`
                : 'Não instalado'}
          </p>
        </div>
        {installed ? (
          <span className={expanded ? 'assistant-chevron is-open' : 'assistant-chevron'} aria-hidden="true">
            <ChevronIcon />
          </span>
        ) : null}
      </div>
      {installed && expanded ? (
        <div className="assistant-card-body">
          <section className="about-group">
            <h2>Geral</h2>
            <div className="settings-sheet">
              <div className="settings-row">
                <div>
                  <span className="settings-row-label">Habilitar assistente</span>
                  <p className="about-note">Desabilitado, ele some das escolhas e não executa</p>
                </div>
                <button
                  type="button"
                  role="switch"
                  className={a.enabled ? 'switch on' : 'switch'}
                  aria-checked={a.enabled}
                  aria-label={`${a.enabled ? 'Desativar' : 'Ativar'} ${a.displayName}`}
                  title={a.enabled ? 'Ativado' : 'Desativado'}
                  disabled={blocked}
                  onClick={() => onToggle(!a.enabled)}
                >
                  <span />
                </button>
              </div>
            </div>
          </section>
          {installed ? (
            <section className="about-group">
              <h2>Contas</h2>
              <div className="assistant-section-head">
                <span className="assistant-count">{accounts.length === 1 ? '1 conta' : `${accounts.length} contas`}</span>
                <button type="button" className="assistant-add" disabled={blocked || checkingId !== null} onClick={onAdd}>
                  <PlusIcon />
                  Adicionar conta
                </button>
              </div>
              {accounts.length > 0 ? (
              <div className="settings-sheet">
                {accounts.map((account) => {
                  const checking = checkingId === account.id;
                  const authed = account.auth === 'authenticated';
                  return (
                    <div key={account.id} className="settings-row">
                      <div className="settings-row-copy">
                        <span className="settings-row-label ellipsis">{account.name}</span>
                      </div>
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
            </section>
          ) : null}
          {installed && models.length > 0 ? (
            <section className="about-group">
              <h2>Modelos</h2>
              <p className="about-note assistant-models-note">Ative os modelos que aparecem nas escolhas do chat, das tarefas e dos agentes</p>
              <div className="settings-sheet assistant-models">
                {models.map((model) => {
                  const on = isModelEnabled(a, model.id);
                  return (
                    <div key={model.id} className="settings-row" title={model.description}>
                      <span className="settings-row-label">
                        {model.label}
                        <span className="assistant-model-id">{model.id}</span>
                      </span>
                      <button
                        type="button"
                        role="switch"
                        className={on ? 'switch on' : 'switch'}
                        aria-checked={on}
                        aria-label={`${on ? 'Desativar' : 'Ativar'} ${model.label}`}
                        title={on ? 'Ativado' : 'Desativado'}
                        disabled={blocked}
                        onClick={() => onToggleModel(model.id, !on)}
                      >
                        <span />
                      </button>
                    </div>
                  );
                })}
              </div>
            </section>
          ) : null}
          {a.manageable ? (
            <section className="about-group">
              <h2>Outros</h2>
              <div className="settings-sheet">
                <div className="settings-row">
                  <div>
                    <span className="settings-row-label">{installed ? 'Remover assistente' : 'Instalar assistente'}</span>
                    <p className="about-note">{installed ? 'Desinstala a CLI deste computador' : 'Instala a CLI pelo método oficial'}</p>
                  </div>
                  <button type="button" className={installed ? 'about-action danger' : 'about-action'} disabled={blocked} onClick={() => onManage(fileAction)}>
                    {busyAction === 'remove' ? 'Removendo…' : busyAction === 'install' ? 'Instalando…' : installed ? 'Remover' : 'Instalar'}
                  </button>
                </div>
              </div>
            </section>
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
