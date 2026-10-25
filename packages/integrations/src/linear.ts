import { asArr, asObj, asStr, ProviderError, requestJson, type ProviderContext, type TaskProvider } from './types';

const ENDPOINT = 'https://api.linear.app/graphql';

async function gql(ctx: ProviderContext, query: string, variables: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
  // Chaves pessoais da Linear usam o cabeçalho Authorization sem prefixo; tokens OAuth usam "Bearer".
  const auth = ctx.secret.startsWith('lin_oauth_') ? `Bearer ${ctx.secret}` : ctx.secret;
  const body = asObj(await requestJson(ctx, ENDPOINT, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: auth }, body: JSON.stringify({ query, variables }) }));
  const errors = asArr(body.errors);
  if (errors.length > 0) throw new ProviderError(`Linear: ${errors.map((e) => asStr(asObj(e).message) ?? 'erro').join('; ')}`);
  return asObj(body.data);
}

const PRIORITY = ['Sem prioridade', 'Urgente', 'Alta', 'Média', 'Baixa'];

export const linearProvider: TaskProvider = {
  id: 'linear',
  displayName: 'Linear',
  docsUrl: 'https://linear.app/developers/graphql',
  configFields: [],
  secretLabel: 'API key pessoal (Settings → Security & access → Personal API keys)',
  verifiedAgainstRealApi: false,

  async testConnection(ctx) {
    try {
      const data = await gql(ctx, 'query { viewer { id name email } organization { name urlKey } }');
      const viewer = asObj(data.viewer);
      const org = asObj(data.organization);
      return { ok: true, message: `Conectado como ${asStr(viewer.name) ?? '?'} (${asStr(org.name) ?? 'organização'})`, details: { organization: asStr(org.urlKey) } };
    } catch (err) {
      return { ok: false, message: err instanceof Error ? err.message : String(err), details: {} };
    }
  },

  async listProjects(ctx) {
    const data = await gql(ctx, 'query { teams(first: 100) { nodes { id key name } } }');
    return asArr(asObj(data.teams).nodes).map((n) => {
      const t = asObj(n);
      return { externalId: String(t.id), key: asStr(t.key), name: asStr(t.name) ?? String(t.id), url: null, raw: t };
    });
  },

  async listTasks(ctx, opts) {
    const filter = opts.projectExternalId ? { team: { id: { eq: opts.projectExternalId } } } : {};
    const data = await gql(
      ctx,
      `query Issues($first: Int!, $filter: IssueFilter) {
        issues(first: $first, filter: $filter, orderBy: updatedAt) {
          nodes {
            id identifier title description url priority updatedAt
            state { name type }
            assignee { name }
            labels { nodes { name } }
            team { id }
          }
        }
      }`,
      { first: opts.limit, filter },
    );
    return asArr(asObj(data.issues).nodes).map((n) => {
      const i = asObj(n);
      const priority = typeof i.priority === 'number' ? (PRIORITY[i.priority] ?? String(i.priority)) : null;
      return {
        raw: i,
        task: {
          externalId: String(i.id),
          key: asStr(i.identifier),
          title: asStr(i.title) ?? '(sem título)',
          description: asStr(i.description) ?? '',
          state: asStr(asObj(i.state).name),
          priority,
          assignee: asStr(asObj(i.assignee).name),
          labels: asArr(asObj(i.labels).nodes).map((l) => asStr(asObj(l).name) ?? '').filter(Boolean),
          projectExternalId: asStr(asObj(i.team).id),
          acceptanceCriteria: '',
          url: asStr(i.url),
          updatedAt: asStr(i.updatedAt),
        },
      };
    });
  },
};
