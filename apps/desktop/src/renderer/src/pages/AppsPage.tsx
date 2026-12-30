import { useRef, useState } from 'react';
import type { AppToolStatus } from '@bonsai-agent-studio/contracts';
import { call, errorMessage } from '../api';
import { useAsync } from '../hooks';
import { ErrorBanner, Loading, PageHeader } from '../ui';

export function AppsPage({ embedded = false }: { embedded?: boolean }) {
  const apps = useAsync(() => call('apps.status', {}), []);
  const [installingId, setInstallingId] = useState<string | null>(null);
  const [issue, setIssue] = useState<string | null>(null);
  const busyRef = useRef(false);

  const install = async (app: AppToolStatus) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setInstallingId(app.appId);
    setIssue(null);
    try {
      const result = await call('apps.install', { appId: app.appId });
      if (!result.ok) setIssue(result.message);
      apps.setData(await call('apps.status', { refresh: true }));
    } catch (err) {
      setIssue(errorMessage(err));
    } finally {
      busyRef.current = false;
      setInstallingId(null);
    }
  };

  return (
    <div className={embedded ? 'settings-embed settings-centered' : 'page'}>
      <PageHeader title="Aplicativos" subtitle="Programas do computador que o Bonsai Agent Studio usa" />
      <ErrorBanner message={apps.error ?? issue} onClose={() => setIssue(null)} />
      {apps.loading && !apps.data ? <Loading /> : null}
      <div className="about-groups">
        {(apps.data ?? []).map((app) => (
          <section key={app.appId} className="assistant-card" data-testid={`app-card-${app.appId}`}>
            <div className="assistant-card-head">
              <div className="assistant-card-text">
                <h2>{app.displayName}</h2>
                <p className="assistant-version">{app.installed ? (app.version ?? 'Instalado') : 'Não instalado'}</p>
                <p className="assistant-version">{app.description}</p>
                {!app.installed && app.installHint ? <p className="assistant-version">{app.installHint}</p> : null}
              </div>
              {!app.installed && app.manageable ? (
                <div className="assistant-card-actions">
                  <button type="button" className="about-action" disabled={installingId !== null} onClick={() => void install(app)}>
                    {installingId === app.appId ? 'Instalando…' : 'Instalar'}
                  </button>
                </div>
              ) : null}
            </div>
          </section>
        ))}
      </div>
    </div>
  );
}
