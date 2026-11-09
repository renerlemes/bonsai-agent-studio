import { useEffect, useRef, useState } from 'react';
import type { AdapterStatus } from '@agent-studio/contracts';
import { call, errorMessage, subscribe } from '../api';
import { useAction, useAsync } from '../hooks';
import { Badge, Button, ErrorBanner, Loading, PageHeader, confirmAction, formatDate } from '../ui';

export function AssistantsPage({
  embedded = false,
  onExecutables,
}: {
  embedded?: boolean;
  /** Atualiza o rascunho das configurações depois que a instalação grava o executável. */
  onExecutables?: (next: Record<string, string>) => void;
}) {
  const adapters = useAsync(() => call('adapters.status', {}), []);
  const refreshAction = useAction();
  const [managing, setManaging] = useState<{ id: string; action: 'install' | 'remove' | 'login' } | null>(null);
  const managingRef = useRef<string | null>(null);
  const [feedback, setFeedback] = useState<Record<string, { ok: boolean; message: string }>>({});
  const [loginLines, setLoginLines] = useState<Record<string, string[]>>({});
  const checkedAt = latestCheck(adapters.data);

  useEffect(
    () =>
      subscribe('adapter.login', (event) => {
        setLoginLines((current) => {
          const prev = current[event.adapterId] ?? [];
          return { ...current, [event.adapterId]: [...prev, event.line].slice(-4) };
        });
      }),
    [],
  );

  const refresh = () =>
    refreshAction.run(async () => {
      adapters.setData(await call('adapters.status', { refresh: true }));
    });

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
    setFeedback((current) => {
      const next = { ...current };
      delete next[status.adapterId];
      return next;
    });
    if (action === 'login') setLoginLines((current) => ({ ...current, [status.adapterId]: [] }));
    try {
      const channel = action === 'install' ? 'adapters.install' : action === 'remove' ? 'adapters.remove' : 'adapters.login';
      const result = await call(channel, { adapterId: status.adapterId });
      setFeedback((current) => ({ ...current, [status.adapterId]: result }));
      if (result.ok && action !== 'login' && onExecutables) {
        const saved = await call('settings.get', {});
        onExecutables(saved.adapterExecutables);
      }
      await reloadAdapters();
    } catch (err) {
      setFeedback((current) => ({ ...current, [status.adapterId]: { ok: false, message: errorMessage(err) } }));
    } finally {
      managingRef.current = null;
      setManaging(null);
    }
  };

  return (
    <div className={embedded ? 'settings-embed' : 'page'}>
      <PageHeader
        title="Assistentes"
        subtitle="Codex CLI, Claude Code, Gemini CLI e OpenCode."
        actions={
          <div className="assistant-verify">
            <Button onClick={() => void refresh()} disabled={refreshAction.busy || managing !== null}>
              {refreshAction.busy ? 'Verificando…' : 'Verificar novamente'}
            </Button>
            {checkedAt ? <span className="muted small">Verificado em {formatDate(checkedAt)}</span> : null}
          </div>
        }
      />
      <ErrorBanner message={adapters.error ?? refreshAction.error} onClose={() => refreshAction.clear()} />
      {adapters.loading && !adapters.data ? <Loading /> : null}
      <div className="grid cols-2">
        {adapters.data?.map((a) => (
          <AdapterCard
            key={a.adapterId}
            status={a}
            busy={managing?.id === a.adapterId}
            locked={managing !== null && managing.id !== a.adapterId}
            pendingAction={managing?.id === a.adapterId ? managing.action : null}
            loginLines={loginLines[a.adapterId] ?? []}
            feedback={feedback[a.adapterId] ?? null}
            onManage={(action) => void manage(a, action)}
          />
        ))}
      </div>
    </div>
  );
}

function LoginTranscript({ lines }: { lines: string[] }) {
  const urls: string[] = [];
  let remoteHint = false;
  for (const line of lines) {
    if (/device-auth|headless|remote or headless/i.test(line)) remoteHint = true;
    for (const match of line.match(/https:\/\/[^\s<>"']+/g) ?? []) {
      const url = match.replace(/[),.;]+$/, '');
      if (!urls.includes(url)) urls.push(url);
    }
  }
  if (urls.length === 0 && !remoteHint) return null;
  return (
    <div className="assistant-login-log">
      {urls.length > 0 ? <p className="muted small">Se o navegador não abriu, use este link:</p> : null}
      {urls.map((url) => (
        <a key={url} href={url} target="_blank" rel="noreferrer">
          {url}
        </a>
      ))}
      {remoteHint ? <p className="muted small">O aviso de máquina remota não se aplica. A autenticação é neste computador.</p> : null}
    </div>
  );
}

function latestCheck(adapters: AdapterStatus[] | undefined): string | null {
  let latest: string | null = null;
  for (const adapter of adapters ?? []) {
    if (adapter.checkedAt && (!latest || adapter.checkedAt > latest)) latest = adapter.checkedAt;
  }
  return latest;
}

function AdapterCard({
  status: a,
  busy,
  locked,
  pendingAction,
  loginLines,
  feedback,
  onManage,
}: {
  status: AdapterStatus;
  busy: boolean;
  locked: boolean;
  pendingAction: 'install' | 'remove' | 'login' | null;
  loginLines: string[];
  feedback: { ok: boolean; message: string } | null;
  onManage: (action: 'install' | 'remove' | 'login') => void;
}) {
  const fileAction = pendingAction === 'install' || pendingAction === 'remove' ? pendingAction : a.installed ? 'remove' : 'install';
  const showLogin = a.installed && a.canLogin && a.auth !== 'authenticated';
  return (
    <div className="card stack">
      <div className="row between">
        <h3>{a.displayName}</h3>
        <span className="row gap">
          {a.installed ? <Badge tone="success">Instalado</Badge> : <Badge>Não encontrado</Badge>}
          {a.installed ? (
            <Badge tone={a.auth === 'authenticated' ? 'success' : a.auth === 'unauthenticated' ? 'danger' : 'warn'}>
              {a.auth === 'authenticated' ? 'Autenticado' : a.auth === 'unauthenticated' ? 'Sem login' : 'Login não verificado'}
            </Badge>
          ) : null}
        </span>
      </div>
      <dl className="kv">
        <dt>Executável</dt>
        <dd className="mono small">{a.executablePath ?? '—'}</dd>
        <dt>Versão</dt>
        <dd className="mono small">{a.version ?? '—'}</dd>
      </dl>
      {a.manageable || showLogin ? (
        <div className="assistant-actions">
          <div className="row gap">
            {showLogin ? (
              <Button variant="primary" disabled={busy || locked} onClick={() => onManage('login')}>
                {busy && pendingAction === 'login' ? 'Autenticando…' : 'Autenticar'}
              </Button>
            ) : null}
            {a.manageable ? (
              <Button variant={fileAction === 'remove' ? 'danger' : 'primary'} disabled={busy || locked} onClick={() => onManage(fileAction)}>
                {busy && pendingAction !== 'login' ? (fileAction === 'remove' ? 'Removendo…' : 'Instalando…') : fileAction === 'remove' ? 'Remover' : 'Instalar'}
              </Button>
            ) : null}
          </div>
          {loginLines.length > 0 ? <LoginTranscript lines={loginLines} /> : null}
          {feedback ? (
            <p className={`assistant-feedback small ${feedback.ok ? 'ok' : 'bad'}`} role="status">
              {feedback.message}
            </p>
          ) : null}
        </div>
      ) : null}
      {a.problems.length > 0 ? (
        <ul className="problems">
          {a.problems.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      ) : null}
      {a.guidance.length > 0 && !(a.manageable && !a.installed) ? (
        <ul className="guidance muted small">
          {a.guidance.map((g) => (
            <li key={g}>{g}</li>
          ))}
        </ul>
      ) : null}
      <a className="small" href={a.docsUrl} target="_blank" rel="noreferrer">
        Documentação oficial
      </a>
    </div>
  );
}
