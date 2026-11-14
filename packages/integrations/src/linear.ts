import { asArr, asObj, asStr, ProviderError, requestJson, type ExternalTaskWithRaw, type ProviderContext, type TaskProvider } from './types';

const ENDPOINT = 'https://api.linear.app/graphql';

async function gql(ctx: ProviderContext, query: string, variables: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
  // Chaves pessoais da Linear usam o cabeçalho Authorization sem prefixo; tokens OAuth usam "Bearer".
  const auth = ctx.secret.startsWith('lin_oauth_') ? `Bearer ${ctx.secret}` : ctx.secret;
  const body = asObj(await requestJson(ctx, ENDPOINT, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: auth }, body: JSON.stringify({ query, variables }) }));
  const errors = asArr(body.errors);
  if (errors.length > 0) throw new ProviderError(`Linear: ${errors.map((e) => asStr(asObj(e).message) ?? 'erro').join('; ')}`);
  return asObj(body.data);
}

const ISSUE_NODE = `
  id identifier title description url updatedAt
  state { name }
  assignee { name }
  labels { nodes { name } }
  team { id }
  parent { id }
`;

function mapIssue(node: unknown): ExternalTaskWithRaw {
  const issue = asObj(node);
  return {
    raw: issue,
    task: {
      externalId: String(issue.id),
      key: asStr(issue.identifier),
      title: asStr(issue.title) ?? '(sem título)',
      description: asStr(issue.description) ?? '',
      state: asStr(asObj(issue.state).name),
      assignee: asStr(asObj(issue.assignee).name),
      labels: asArr(asObj(issue.labels).nodes).map((label) => asStr(asObj(label).name) ?? '').filter(Boolean),
      projectExternalId: asStr(asObj(issue.team).id),
      acceptanceCriteria: '',
      url: asStr(issue.url),
      updatedAt: asStr(issue.updatedAt),
      parentExternalId: asStr(asObj(issue.parent).id),
    },
  };
}

/** issueUpdate recebe o id do estado, não o nome gravado no mapeamento. https://linear.app/developers/graphql */
export async function linearUpdateIssueState(ctx: ProviderContext, teamId: string, issueId: string, stateName: string): Promise<void> {
  const data = await gql(ctx, 'query States($id: String!) { team(id: $id) { states(first: 50) { nodes { id name } } } }', { id: teamId });
  const wanted = stateName.trim().toLowerCase();
  const match = asArr(asObj(asObj(data.team).states).nodes)
    .map((node) => asObj(node))
    .find((node) => (asStr(node.name) ?? '').trim().toLowerCase() === wanted);
  const stateId = match ? asStr(match.id) : null;
  if (!stateId) throw new ProviderError(`Linear: estado "${stateName}" não encontrado neste time.`);
  const updated = await gql(ctx, 'mutation IssueUpdate($id: String!, $stateId: String!) { issueUpdate(id: $id, input: { stateId: $stateId }) { success } }', { id: issueId, stateId });
  if (asObj(updated.issueUpdate).success !== true) throw new ProviderError('Linear: não foi possível atualizar o estado.');
}

/** Estados do time. Na Linear o projeto escolhido é o time, que é quem tem os estados das issues. */
export async function linearWorkflowStates(ctx: ProviderContext, teamId: string): Promise<string[]> {
  const data = await gql(ctx, 'query States($id: String!) { team(id: $id) { states(first: 50) { nodes { name } } } }', { id: teamId });
  const names = asArr(asObj(asObj(data.team).states).nodes)
    .map((node) => asStr(asObj(node).name) ?? '')
    .filter(Boolean);
  return [...new Set(names)].sort((left, right) => left.localeCompare(right, 'pt-BR'));
}
/** Backlog e Active são as views padrão do time. As outras vêm de customViews. https://linear.app/developers/graphql */
export async function linearIssueViews(ctx: ProviderContext, teamId: string): Promise<{ id: string; name: string }[]> {
  const data = await gql(ctx, 'query Views($first: Int!) { customViews(first: $first) { nodes { id name modelName team { id } } } }', { first: 100 });
  const saved = asArr(asObj(data.customViews).nodes)
    .map((node) => asObj(node))
    .filter((node) => (asStr(node.modelName) ?? '').toLowerCase() === 'issue')
    .filter((node) => {
      const owner = asStr(asObj(node.team).id);
      return !owner || owner === teamId;
    })
    .map((node) => ({ id: String(node.id), name: asStr(node.name) ?? String(node.id) }))
    .sort((left, right) => left.name.localeCompare(right.name, 'pt-BR'));
  return [
    { id: 'builtin:backlog', name: 'Backlog' },
    { id: 'builtin:active', name: 'Active' },
    ...saved,
  ];
}

/** Issues da view, restritas ao time configurado no projeto. https://linear.app/developers/graphql */
export async function linearViewIssues(ctx: ProviderContext, viewId: string, teamId: string, limit: number): Promise<ExternalTaskWithRaw[]> {
  const builtin = builtinViewFilter(viewId, teamId);
  if (builtin) {
    const data = await gql(ctx, `query Issues($first: Int!, $filter: IssueFilter) { issues(first: $first, filter: $filter, orderBy: updatedAt) { nodes { ${ISSUE_NODE} } } }`, {
      first: limit,
      filter: builtin,
    });
    return asArr(asObj(data.issues).nodes).map(mapIssue);
  }
  const data = await gql(
    ctx,
    `query ViewIssues($id: String!, $first: Int!, $teamId: ID!) { customView(id: $id) { modelName team { id } issues(first: $first, filter: { team: { id: { eq: $teamId } } }) { nodes { ${ISSUE_NODE} } } } }`,
    { id: viewId, first: limit, teamId },
  );
  const view = asObj(data.customView);
  if ((asStr(view.modelName) ?? '').toLowerCase() !== 'issue') throw new ProviderError('Linear: esta view não lista tarefas.');
  const owner = asStr(asObj(view.team).id);
  if (owner && owner !== teamId) throw new ProviderError('Linear: esta view é de outro time.');
  return asArr(asObj(view.issues).nodes).map(mapIssue);
}

function builtinViewFilter(viewId: string, teamId: string): Record<string, unknown> | null {
  const team = { team: { id: { eq: teamId } } };
  if (viewId === 'builtin:backlog') return { and: [team, { state: { type: { eq: 'backlog' } } }] };
  if (viewId === 'builtin:active') return { and: [team, { state: { type: { in: ['unstarted', 'started'] } } }] };
  return null;
}

export async function linearIssuesByIds(ctx: ProviderContext, ids: readonly string[]): Promise<ExternalTaskWithRaw[]> {
  if (ids.length === 0) return [];
  const data = await gql(ctx, `query Issues($ids: [ID!]!) { issues(first: 100, filter: { id: { in: $ids } }) { nodes { ${ISSUE_NODE} } } }`, { ids });
  return asArr(asObj(data.issues).nodes).map(mapIssue);
}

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
    const data = await gql(ctx, `query Issues($first: Int!, $filter: IssueFilter) { issues(first: $first, filter: $filter, orderBy: updatedAt) { nodes { ${ISSUE_NODE} } } }`, {
      first: opts.limit,
      filter,
    });
    return asArr(asObj(data.issues).nodes).map(mapIssue);
  },
};
