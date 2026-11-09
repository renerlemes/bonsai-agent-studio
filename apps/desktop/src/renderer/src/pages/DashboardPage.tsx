import { call } from '../api';
import { useApp } from '../app-context';
import { useAsync } from '../hooks';
import { Badge, Empty, ErrorBanner, Loading, PageHeader, StatusBadge, formatDate } from '../ui';

export function DashboardPage() {
  const { navigate, selectProject, setBoardView } = useApp();
  const openBoard = (projectId: string) => {
    void selectProject(projectId).then(() => navigate({ page: 'board', id: projectId }));
  };
  const openList = (projectId: string | null) => {
    setBoardView('list');
    const go = () => navigate({ page: 'board', id: projectId ?? undefined });
    if (projectId) void selectProject(projectId).then(go);
    else go();
  };
  const openRun = (runId: string, projectId: string) => {
    void selectProject(projectId).then(() => navigate({ page: 'runs', id: runId }));
  };
  const summary = useAsync(() => call('dashboard.summary', {}), []);
  const adapters = useAsync(() => call('adapters.status', {}), []);
  const s = summary.data;

  return (
    <div className="page">
      <PageHeader title="Dashboard" subtitle="Visão geral do estado local do Agent Studio." />
      <ErrorBanner message={summary.error ?? adapters.error} />
      {summary.loading && !s ? <Loading /> : null}
      {s ? (
        <div className="grid cols-3">
          <section className="card">
            <h2>Projetos recentes</h2>
            {s.recentProjects.length === 0 ? (
              <Empty title="Nenhum projeto">Crie um grupo na árvore e adicione a pasta do projeto.</Empty>
            ) : (
              <ul className="list">
                {s.recentProjects.map((p) => (
                  <li key={p.id}>
                    <button type="button" className="link" onClick={() => openBoard(p.id)}>
                      {p.name}
                    </button>
                    <span className="muted small mono">{p.path}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="card">
            <h2>Assistentes</h2>
            {adapters.data ? (
              <ul className="list">
                {adapters.data.map((a) => (
                  <li key={a.adapterId} className="row between">
                    <span>{a.displayName}</span>
                    {a.installed ? (
                      <Badge tone={a.auth === 'authenticated' ? 'success' : 'warn'}>{a.auth === 'authenticated' ? 'Pronto' : 'Instalado; verificar login'}</Badge>
                    ) : (
                      <Badge>Não encontrado</Badge>
                    )}
                  </li>
                ))}
              </ul>
            ) : (
              <Loading />
            )}
          </section>

          <section className="card">
            <h2>Aprovações pendentes</h2>
            {s.pendingApprovals.length === 0 ? (
              <Empty title="Nenhuma aprovação pendente" />
            ) : (
              <ul className="list">
                {s.pendingApprovals.map((a) => (
                  <li key={a.id}>
                    <button type="button" className="link" onClick={() => navigate({ page: 'runs', id: a.runId })}>
                      {a.message}
                    </button>
                    <span className="muted small">{formatDate(a.requestedAt)}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="card">
            <h2>Execuções ativas</h2>
            {s.activeRuns.length === 0 ? (
              <Empty title="Nenhuma execução ativa" />
            ) : (
              <ul className="list">
                {s.activeRuns.map((r) => (
                  <li key={r.id} className="row between">
                    <button type="button" className="link" onClick={() => openRun(r.id, r.projectId)}>
                      {r.workflowName}
                    </button>
                    <StatusBadge status={r.status} />
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="card">
            <h2>Falhas recentes</h2>
            {s.recentFailures.length === 0 ? (
              <Empty title="Nenhuma falha recente" />
            ) : (
              <ul className="list">
                {s.recentFailures.map((r) => (
                  <li key={r.id}>
                    <button type="button" className="link" onClick={() => openRun(r.id, r.projectId)}>
                      {r.workflowName}
                    </button>
                    <span className="muted small">{r.error ?? ''}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="card">
            <h2>Tarefas pendentes</h2>
            {s.pendingTasks.length === 0 ? (
              <Empty title="Nenhuma tarefa pendente">Crie tarefas locais ou importe de uma integração.</Empty>
            ) : (
              <ul className="list">
                {s.pendingTasks.map((t) => (
                  <li key={t.id}>
                    <button type="button" className="link" onClick={() => openList(t.projectId)}>
                      {t.externalKey ? `${t.externalKey} · ` : ''}
                      {t.title}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      ) : null}
    </div>
  );
}
