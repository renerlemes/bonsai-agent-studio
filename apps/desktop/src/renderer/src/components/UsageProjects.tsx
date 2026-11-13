import { formatAxisMoney } from './usage-format';

export type UsageProjectShare = { id: string; name: string; usd: number; tokens: number };

/** Participação de cada projeto no período escolhido no topo da página. */
export function UsageProjects({ projects }: { projects: readonly UsageProjectShare[] }) {
  const totalUsd = projects.reduce((sum, project) => sum + project.usd, 0);
  const totalTokens = projects.reduce((sum, project) => sum + project.tokens, 0);
  const byTokens = totalUsd <= 0 && totalTokens > 0;
  const weight = (project: UsageProjectShare) => (byTokens ? project.tokens : project.usd);
  const total = projects.reduce((sum, project) => sum + weight(project), 0);
  const rows = [...projects].sort((a, b) => weight(b) - weight(a));
  return (
    <article className="usage-panel">
      <header className="usage-panel-head">
        <div className="usage-project-title">
          <h2>Por projeto</h2>
          <span>{rows.length.toLocaleString('pt-BR')}</span>
        </div>
      </header>
      <div className="usage-project-table">
        <div className="usage-project-row is-head">
          <span>Projeto</span>
          <span>Participação</span>
          <span>%</span>
          <span>Custo</span>
        </div>
        {rows.length === 0 ? <p className="usage-model-empty">Nenhum projeto no período</p> : null}
        {rows.map((project) => {
          const percent = total === 0 ? 0 : (weight(project) / total) * 100;
          return (
            <div className="usage-project-row" key={project.id}>
              <span className="ellipsis" title={project.name}>
                {project.name}
              </span>
              <span className="usage-share-track">
                <span style={{ width: `${percent}%` }} />
              </span>
              <span>{`${Math.round(percent).toLocaleString('pt-BR')}%`}</span>
              <span>{formatAxisMoney(project.usd)}</span>
            </div>
          );
        })}
      </div>
    </article>
  );
}
