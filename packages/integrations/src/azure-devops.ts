import { asArr, asObj, asStr, htmlToText, requestJson, requireConfig, type ExternalTaskWithRaw, type ProviderContext, type TaskProvider } from './types';

const API = 'api-version=7.1';

function orgUrl(ctx: ProviderContext): string {
  const raw = requireConfig(ctx.config, 'organizationUrl', 'URL da organização');
  const url = raw.replace(/\/+$/, '');
  if (!/^https:\/\//i.test(url)) throw new Error('A URL da organização deve usar https:// (ex.: https://dev.azure.com/minha-org).');
  return url;
}

function headers(ctx: ProviderContext): Record<string, string> {
  return { Authorization: `Basic ${Buffer.from(`:${ctx.secret}`).toString('base64')}`, 'Content-Type': 'application/json' };
}

const FIELDS = [
  'System.Id',
  'System.Title',
  'System.Description',
  'System.State',
  'System.AssignedTo',
  'System.Tags',
  'System.TeamProject',
  'System.ChangedDate',
  'System.WorkItemType',
  'Microsoft.VSTS.Common.AcceptanceCriteria',
  'Microsoft.VSTS.Common.StackRank',
];

export const azureDevOpsProvider: TaskProvider = {
  id: 'azure_devops',
  displayName: 'Azure DevOps',
  docsUrl: 'https://learn.microsoft.com/rest/api/azure/devops/wit/',
  configFields: [{ key: 'organizationUrl', label: 'URL da organização', placeholder: 'https://dev.azure.com/minha-org', required: true }],
  secretLabel: 'Personal Access Token (Work Items: Read & Write)',
  verifiedAgainstRealApi: false,

  async testConnection(ctx) {
    try {
      const data = asObj(await requestJson(ctx, `${orgUrl(ctx)}/_apis/projects?$top=1&${API}`, { headers: headers(ctx) }));
      return { ok: true, message: `Conectado. Projetos visíveis: ${Number(data.count ?? 0)}+`, details: {} };
    } catch (err) {
      return { ok: false, message: err instanceof Error ? err.message : String(err), details: {} };
    }
  },

  async listProjects(ctx) {
    const base = orgUrl(ctx);
    const data = asObj(await requestJson(ctx, `${base}/_apis/projects?$top=200&${API}`, { headers: headers(ctx) }));
    return asArr(data.value).map((v) => {
      const p = asObj(v);
      const name = asStr(p.name) ?? String(p.id);
      return { externalId: String(p.id), key: name, name, url: `${base}/${encodeURIComponent(name)}`, raw: p };
    });
  },

  async listTasks(ctx, opts) {
    const base = orgUrl(ctx);
    const projectName = opts.projectExternalId ? (await this.listProjects(ctx)).find((p) => p.externalId === opts.projectExternalId)?.name : undefined;
    const completed = projectName ? await completedStateNames(ctx, base, projectName) : [];
    const wiql = asObj(
      await requestJson(ctx, `${base}/_apis/wit/wiql?$top=${opts.limit}&${API}`, {
        method: 'POST',
        headers: headers(ctx),
        body: JSON.stringify({
          query: `SELECT [System.Id] FROM WorkItems${openWorkItemsWhere(projectName, completed, opts.iterationPath)} ORDER BY [System.ChangedDate] DESC`,
        }),
      }),
    );
    const ids = asArr(wiql.workItems)
      .map((w) => Number(asObj(w).id))
      .filter((n) => Number.isInteger(n))
      .slice(0, Math.min(opts.limit, 200));
    if (ids.length === 0) return [];
    return readWorkItems(ctx, base, ids);
  },
};

/**
 * System.StateCategory não existe no Azure DevOps Server: a WIQL responde TF51005.
 * A categoria Completed vem da API de estados do tipo e o filtro usa System.State.
 */
async function completedStatesByType(ctx: ProviderContext, base: string, projectName: string): Promise<Map<string, Set<string>>> {
  try {
    const types = asObj(await requestJson(ctx, `${base}/${encodeURIComponent(projectName)}/_apis/wit/workitemtypes?${API}`, { headers: headers(ctx) }));
    const typeNames = asArr(types.value)
      .map((type) => asStr(asObj(type).name))
      .filter((name): name is string => name !== null);
    const entries = await Promise.all(
      typeNames.map(async (typeName) => {
        try {
          const states = asObj(
            await requestJson(ctx, `${base}/${encodeURIComponent(projectName)}/_apis/wit/workitemtypes/${encodeURIComponent(typeName)}/states?${API}`, {
              headers: headers(ctx),
            }),
          );
          const names = asArr(states.value)
            .map((state) => asObj(state))
            .filter((state) => asStr(state.category)?.toLowerCase() === 'completed')
            .map((state) => asStr(state.name))
            .filter((name): name is string => name !== null);
          return [typeName, new Set(names)] as const;
        } catch {
          return [typeName, new Set<string>()] as const;
        }
      }),
    );
    return new Map(entries);
  } catch {
    return new Map();
  }
}

async function completedStateNames(ctx: ProviderContext, base: string, projectName: string): Promise<string[]> {
  const byType = await completedStatesByType(ctx, base, projectName);
  return [...new Set([...byType.values()].flatMap((names) => [...names]))].sort((a, b) => a.localeCompare(b, 'pt-BR'));
}

function openWorkItemsWhere(projectName: string | undefined, completed: readonly string[], iterationPath?: string): string {
  const parts: string[] = [];
  if (projectName) parts.push(`[System.TeamProject] = ${wiqlLiteral(projectName)}`);
  if (iterationPath) parts.push(`[System.IterationPath] = ${wiqlLiteral(iterationPath)}`);
  if (completed.length > 0) parts.push(`[System.State] NOT IN (${completed.map(wiqlLiteral).join(', ')})`);
  return parts.length > 0 ? ` WHERE ${parts.join(' AND ')}` : '';
}

function wiqlLiteral(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

function readWorkItems(ctx: ProviderContext, base: string, ids: number[]): Promise<ExternalTaskWithRaw[]> {
  const chunks: number[][] = [];
  for (let index = 0; index < ids.length; index += 200) chunks.push(ids.slice(index, index + 200));
  return Promise.all(
    chunks.map((chunk) =>
      requestJson(ctx, `${base}/_apis/wit/workitems?ids=${chunk.join(',')}&fields=${FIELDS.join(',')}&${API}`, { headers: headers(ctx) }).then((payload) =>
        asArr(asObj(payload).value).map((item) => mapWorkItem(base, item)),
      ),
    ),
  ).then((groups) => groups.flat());
}

/**
 * Itens do backlog de requisitos da sprint, na ordem do quadro.
 * A API da sprint e a WIQL de vínculos omitem a user story que não tem task.
 * A lista vem de uma consulta plana, sem filtro de estado.
 * https://learn.microsoft.com/en-us/rest/api/azure/devops/wit/wiql/query-by-wiql
 * https://learn.microsoft.com/en-us/rest/api/azure/devops/work/backlogs/get-backlog-configurations
 */
export async function azureSprintBacklog(
  ctx: ProviderContext,
  projectId: string,
  projectName: string,
  teamId: string,
  iterationId: string,
  limit: number,
): Promise<ExternalTaskWithRaw[]> {
  const base = orgUrl(ctx);
  const team = `${base}/${encodeURIComponent(projectId)}/${encodeURIComponent(teamId)}`;
  const [payload, areas, iterationPath, kinds] = await Promise.all([
    requestJson(ctx, `${team}/_apis/work/teamsettings/iterations/${encodeURIComponent(iterationId)}/workitems?${API}`, { headers: headers(ctx) }),
    azureTeamAreas(ctx, projectId, teamId),
    iterationWiqlPath(ctx, team, iterationId),
    backlogKinds(ctx, team),
  ]);
  const tree = backlogTree(asArr(asObj(payload).workItemRelations));
  const areaFilter = areaClause(areas, false);
  const listed = areaFilter && iterationPath ? await requirementIds(ctx, team, projectName, iterationPath, areaFilter, kinds.requirements) : [];
  const linked = areaFilter && iterationPath ? await taskLinks(ctx, team, projectName, iterationPath, areaClause(areas, true), kinds) : new Map<number, number[]>();
  mergeChildren(tree.children, linked);
  const taskTypes = new Set(kinds.tasks);
  const storyIds = uniqueIds([tree.stories, listed]);
  const ids = uniqueIds([storyIds, [...tree.children.values()].flat()]);
  if (ids.length === 0) return [];
  const items = new Map((await readWorkItems(ctx, base, ids)).map((item) => [item.task.externalId, item]));
  for (const childId of [...tree.children.values()].flat()) {
    const child = items.get(String(childId));
    if (!child?.task.workItemType || taskTypes.has(child.task.workItemType)) continue;
    if (!storyIds.includes(childId)) storyIds.push(childId);
  }
  const visible = storyIds.filter((id) => {
    const type = items.get(String(id))?.task.workItemType;
    return Boolean(items.get(String(id))) && !(type && taskTypes.has(type));
  });
  const cap = Math.min(limit, 200);
  const ranked = [...visible]
    .sort((left, right) => compareStackRank(items.get(String(left))?.task, items.get(String(right))?.task, storyIds.indexOf(left) - storyIds.indexOf(right)))
    .slice(0, cap);
  const ordered: ExternalTaskWithRaw[] = [];
  ranked.forEach((storyId, index) => {
    const story = items.get(String(storyId));
    if (!story) return;
    ordered.push({ ...story, task: { ...story.task, parentExternalId: null, order: index } });
    for (const childId of tree.children.get(storyId) ?? []) {
      const child = items.get(String(childId));
      if (!child?.task.workItemType || !taskTypes.has(child.task.workItemType)) continue;
      ordered.push({ ...child, task: { ...child.task, parentExternalId: String(storyId), order: null } });
    }
  });
  return ordered;
}

function compareStackRank(
  left: { order?: number | null; externalId: string } | undefined,
  right: { order?: number | null; externalId: string } | undefined,
  tie: number,
): number {
  const a = left?.order ?? Number.POSITIVE_INFINITY;
  const b = right?.order ?? Number.POSITIVE_INFINITY;
  if (a !== b) return a - b;
  return tie;
}

async function iterationWiqlPath(ctx: ProviderContext, team: string, iterationId: string): Promise<string> {
  try {
    const payload = asObj(await requestJson(ctx, `${team}/_apis/work/teamsettings/iterations/${encodeURIComponent(iterationId)}?${API}`, { headers: headers(ctx) }));
    return classificationPathToWiql(asStr(payload.path) ?? '');
  } catch {
    return '';
  }
}

async function backlogKinds(ctx: ProviderContext, team: string): Promise<{ requirements: string[]; tasks: string[] }> {
  try {
    const payload = asObj(await requestJson(ctx, `${team}/_apis/work/backlogconfiguration?${API}`, { headers: headers(ctx) }));
    const names = (node: unknown) =>
      asArr(asObj(node).workItemTypes)
        .map((type) => asStr(asObj(type).name))
        .filter((name): name is string => name !== null);
    const requirements = names(payload.requirementBacklog);
    const tasks = names(payload.taskBacklog);
    return { requirements: requirements.length > 0 ? requirements : ['User Story'], tasks: tasks.length > 0 ? tasks : ['Task'] };
  } catch {
    return { requirements: ['User Story'], tasks: ['Task'] };
  }
}

async function requirementIds(ctx: ProviderContext, team: string, projectName: string, iterationPath: string, areaFilter: string, types: readonly string[]): Promise<number[]> {
  const typeClause = `[System.WorkItemType] IN (${types.map(wiqlLiteral).join(', ')})`;
  const where = `[System.TeamProject] = ${wiqlLiteral(projectName)} AND ${typeClause} AND [System.IterationPath] UNDER ${wiqlLiteral(iterationPath)} AND ${areaFilter}`;
  const ranked = await wiqlWorkItems(ctx, team, `SELECT [System.Id] FROM WorkItems WHERE ${where} ORDER BY [Microsoft.VSTS.Common.StackRank] ASC`);
  if (ranked) return ranked;
  return (await wiqlWorkItems(ctx, team, `SELECT [System.Id] FROM WorkItems WHERE ${where}`)) ?? [];
}

async function taskLinks(
  ctx: ProviderContext,
  team: string,
  projectName: string,
  iterationPath: string,
  areaFilter: string,
  kinds: { requirements: readonly string[]; tasks: readonly string[] },
): Promise<Map<number, number[]>> {
  if (!areaFilter) return new Map();
  const source = [
    `[Source].[System.TeamProject] = ${wiqlLiteral(projectName)}`,
    `[Source].[System.WorkItemType] IN (${kinds.requirements.map(wiqlLiteral).join(', ')})`,
    `[Source].[System.IterationPath] UNDER ${wiqlLiteral(iterationPath)}`,
    areaFilter,
  ].join(' AND ');
  const tasks = `[Target].[System.WorkItemType] IN (${kinds.tasks.map(wiqlLiteral).join(', ')})`;
  const query = `SELECT [System.Id] FROM WorkItemLinks WHERE (${source}) AND ([System.Links.LinkType] = 'System.LinkTypes.Hierarchy-Forward') AND (${tasks}) MODE (MustContain)`;
  try {
    const payload = asObj(await postWiql(ctx, team, query));
    return backlogTree(asArr(payload.workItemRelations)).children;
  } catch {
    return new Map();
  }
}

async function wiqlWorkItems(ctx: ProviderContext, team: string, query: string): Promise<number[] | null> {
  try {
    const payload = asObj(await postWiql(ctx, team, query));
    return asArr(payload.workItems)
      .map((item) => Number(asObj(item).id))
      .filter((id) => Number.isInteger(id));
  } catch {
    return null;
  }
}

function postWiql(ctx: ProviderContext, team: string, query: string): Promise<unknown> {
  return requestJson(ctx, `${team}/_apis/wit/wiql?$top=200&${API}`, {
    method: 'POST',
    headers: headers(ctx),
    body: JSON.stringify({ query }),
  });
}

/** Áreas do time. A sprint é do projeto; sem este filtro a WIQL traz os outros times da mesma iteração. */
export async function azureTeamAreas(ctx: ProviderContext, projectId: string, teamId: string): Promise<{ path: string; includeChildren: boolean }[]> {
  const payload = asObj(
    await requestJson(ctx, `${orgUrl(ctx)}/${encodeURIComponent(projectId)}/${encodeURIComponent(teamId)}/_apis/work/teamsettings/teamfieldvalues?${API}`, {
      headers: headers(ctx),
    }),
  );
  const areas = asArr(payload.values)
    .map((value) => {
      const current = asObj(value);
      const path = areaPath(asStr(current.value) ?? '');
      if (!path) return null;
      return { path, includeChildren: current.includeChildren !== false };
    })
    .filter((area): area is { path: string; includeChildren: boolean } => area !== null);
  if (areas.length > 0) return areas;
  const fallback = areaPath(asStr(payload.defaultValue) ?? '');
  return fallback ? [{ path: fallback, includeChildren: true }] : [];
}

function areaPath(value: string): string {
  return value.split('\\').filter((part) => part.length > 0).join('\\');
}

function areaClause(areas: readonly { path: string; includeChildren: boolean }[], source: boolean): string {
  const field = source ? '[Source].[System.AreaPath]' : '[System.AreaPath]';
  const parts = areas
    .filter((area) => area.path.length > 0)
    .map((area) => (area.includeChildren ? `${field} UNDER ${wiqlLiteral(area.path)}` : `${field} = ${wiqlLiteral(area.path)}`));
  if (parts.length === 0) return '';
  if (parts.length === 1) return parts[0]!;
  return `(${parts.join(' OR ')})`;
}

function uniqueIds(groups: number[][]): number[] {
  const seen = new Set<number>();
  const ids: number[] = [];
  for (const group of groups) {
    for (const id of group) {
      if (!Number.isInteger(id) || seen.has(id)) continue;
      seen.add(id);
      ids.push(id);
    }
  }
  return ids;
}

function mergeChildren(into: Map<number, number[]>, extra: Map<number, number[]>): void {
  for (const [source, list] of extra) {
    const current = into.get(source) ?? [];
    for (const id of list) if (!current.includes(id)) current.push(id);
    into.set(source, current);
  }
}

function backlogTree(relations: unknown[]): { stories: number[]; children: Map<number, number[]> } {
  const stories: number[] = [];
  const seen = new Set<number>();
  const children = new Map<number, number[]>();
  const addStory = (id: number) => {
    if (!Number.isInteger(id) || seen.has(id)) return;
    seen.add(id);
    stories.push(id);
  };
  for (const value of relations) {
    const rel = asObj(value);
    const sourceId = Number(asObj(rel.source).id);
    const targetId = Number(asObj(rel.target).id);
    const kind = asStr(rel.rel);
    if (!kind) {
      addStory(targetId);
      continue;
    }
    if (kind !== 'System.LinkTypes.Hierarchy-Forward' || !Number.isInteger(sourceId) || !Number.isInteger(targetId)) continue;
    addStory(sourceId);
    const list = children.get(sourceId) ?? [];
    if (!list.includes(targetId)) list.push(targetId);
    children.set(sourceId, list);
  }
  return { stories, children };
}

/** O Azure envia "Sobrenome, Nome". A interface mostra o nome antes. */
function personName(value: string | null): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  const suffix = trimmed.match(/\s*(\([^)]*\))\s*$/)?.[1] ?? '';
  const base = suffix ? trimmed.slice(0, trimmed.length - suffix.length).trim() : trimmed;
  const comma = base.indexOf(',');
  if (comma < 0) return trimmed;
  const surname = base.slice(0, comma).trim();
  const given = base.slice(comma + 1).trim();
  if (!surname || !given) return trimmed;
  return suffix ? `${given} ${surname} ${suffix}` : `${given} ${surname}`;
}

function asFinite(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() && Number.isFinite(Number(value))) return Number(value);
  return null;
}

function mapWorkItem(base: string, value: unknown): ExternalTaskWithRaw {
  const w = asObj(value);
  const f = asObj(w.fields);
  const project = asStr(f['System.TeamProject']);
  const id = String(w.id);
  return {
    raw: w,
    task: {
      externalId: id,
      key: `#${id}`,
      title: asStr(f['System.Title']) ?? '(sem título)',
      description: htmlToText(asStr(f['System.Description'])),
      state: asStr(f['System.State']),
      assignee: personName(asStr(asObj(f['System.AssignedTo']).displayName) ?? asStr(f['System.AssignedTo'])),
      labels: (asStr(f['System.Tags']) ?? '')
        .split(';')
        .map((tag) => tag.trim())
        .filter(Boolean),
      projectExternalId: null,
      acceptanceCriteria: htmlToText(asStr(f['Microsoft.VSTS.Common.AcceptanceCriteria'])),
      url: project ? `${base}/${encodeURIComponent(project)}/_workitems/edit/${id}` : null,
      updatedAt: asStr(f['System.ChangedDate']),
      workItemType: asStr(f['System.WorkItemType']),
      parentExternalId: null,
      order: asFinite(f['Microsoft.VSTS.Common.StackRank']),
    },
  };
}

export async function azureProjectName(ctx: ProviderContext, externalProjectId: string): Promise<string> {
  const projects = await azureDevOpsProvider.listProjects(ctx);
  const project = projects.find((item) => item.externalId === externalProjectId);
  if (!project) throw new Error('O projeto do Azure DevOps não foi encontrado nesta organização.');
  return project.name;
}

/** Nomes de estado de todos os tipos de work item do projeto. */
export async function azureWorkItemStates(ctx: ProviderContext, projectName: string): Promise<string[]> {
  const base = orgUrl(ctx);
  const types = asObj(await requestJson(ctx, `${base}/${encodeURIComponent(projectName)}/_apis/wit/workitemtypes?${API}`, { headers: headers(ctx) }));
  const names = new Set<string>();
  for (const type of asArr(types.value)) {
    const typeName = asStr(asObj(type).name);
    if (!typeName) continue;
    const states = asObj(
      await requestJson(ctx, `${base}/${encodeURIComponent(projectName)}/_apis/wit/workitemtypes/${encodeURIComponent(typeName)}/states?${API}`, {
        headers: headers(ctx),
      }),
    );
    for (const state of asArr(states.value)) {
      const name = asStr(asObj(state).name);
      if (name) names.add(name);
    }
  }
  return [...names].sort((a, b) => a.localeCompare(b, 'pt-BR'));
}

export async function azureWorkItemsByIds(ctx: ProviderContext, ids: readonly string[], projectName: string): Promise<ExternalTaskWithRaw[]> {
  const numeric = [...new Set(ids.map((id) => Number(id)).filter((id) => Number.isInteger(id) && id > 0))];
  if (numeric.length === 0) return [];
  const items = await readWorkItems(ctx, orgUrl(ctx), numeric);
  return items.filter((item) => asStr(asObj(asObj(item.raw).fields)['System.TeamProject']) === projectName);
}

/**
 * Times do projeto.
 * https://learn.microsoft.com/en-us/rest/api/azure/devops/core/teams/get-teams
 * https://learn.microsoft.com/en-us/rest/api/azure/devops/core/projects/get
 */
export async function azureTeams(ctx: ProviderContext, projectId: string): Promise<{ id: string; name: string }[]> {
  const base = orgUrl(ctx);
  const teams = new Map<string, string>();
  try {
    const project = asObj(await requestJson(ctx, `${base}/_apis/projects/${encodeURIComponent(projectId)}?${API}`, { headers: headers(ctx) }));
    const defaultTeam = asObj(project.defaultTeam);
    const defaultId = asStr(defaultTeam.id);
    const defaultName = asStr(defaultTeam.name);
    if (defaultId && defaultName) teams.set(defaultId, defaultName);
  } catch {
    // Segue para a lista de times.
  }
  try {
    const listed = asObj(await requestJson(ctx, `${base}/_apis/projects/${encodeURIComponent(projectId)}/teams?${API}`, { headers: headers(ctx) }));
    for (const team of asArr(listed.value)) {
      const current = asObj(team);
      const teamId = asStr(current.id);
      const teamName = asStr(current.name);
      if (teamId && teamName) teams.set(teamId, teamName);
    }
  } catch {
    // O token de Work Items lê o projeto; a lista de times pode faltar.
  }
  return [...teams.entries()]
    .map(([id, name]) => ({ id, name }))
    .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
}

/**
 * Sprints do time, com a sprint corrente marcada como "(atual)".
 * A árvore de iterações traz a lista inteira. O timeframe current identifica a sprint do time.
 * https://learn.microsoft.com/en-us/rest/api/azure/devops/work/iterations/list
 * https://learn.microsoft.com/en-us/rest/api/azure/devops/wit/classification-nodes/get
 */
export async function azureTeamSprints(ctx: ProviderContext, projectId: string, teamId: string): Promise<{ id: string; name: string; path: string }[]> {
  const base = orgUrl(ctx);
  const [tree, currentId] = await Promise.all([projectIterations(ctx, base, projectId), currentIterationId(ctx, base, projectId, teamId)]);
  const source = tree.length > 0 ? tree : await teamIterations(ctx, base, projectId, teamId);
  return source
    .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR', { numeric: true }))
    .map((iteration) => ({ id: iteration.id, name: iteration.id === currentId ? `${iteration.name} (atual)` : iteration.name, path: iteration.path }));
}

async function currentIterationId(ctx: ProviderContext, base: string, projectId: string, teamId: string): Promise<string | null> {
  try {
    const payload = asObj(
      await requestJson(ctx, `${base}/${encodeURIComponent(projectId)}/${encodeURIComponent(teamId)}/_apis/work/teamsettings/iterations?$timeframe=current&${API}`, {
        headers: headers(ctx),
      }),
    );
    const current = asArr(payload.value)
      .map((item) => asObj(item))
      .find((item) => asStr(asObj(item.attributes).timeFrame)?.toLowerCase() === 'current');
    return asStr((current ?? asObj(asArr(payload.value)[0])).id);
  } catch {
    return null;
  }
}

async function teamIterations(ctx: ProviderContext, base: string, projectId: string, teamId: string): Promise<{ id: string; name: string; path: string }[]> {
  try {
    const payload = asObj(
      await requestJson(ctx, `${base}/${encodeURIComponent(projectId)}/${encodeURIComponent(teamId)}/_apis/work/teamsettings/iterations?${API}`, {
        headers: headers(ctx),
      }),
    );
    return asArr(payload.value)
      .map((item) => {
        const iteration = asObj(item);
        const id = asStr(iteration.id);
        const name = asStr(iteration.name);
        const path = classificationPathToWiql(asStr(iteration.path) ?? '');
        return id && name && path ? { id, name, path } : null;
      })
      .filter((item): item is { id: string; name: string; path: string } => item !== null);
  } catch {
    return [];
  }
}

async function projectIterations(ctx: ProviderContext, base: string, projectId: string): Promise<{ id: string; name: string; path: string }[]> {
  const root = asObj(
    await requestJson(ctx, `${base}/${encodeURIComponent(projectId)}/_apis/wit/classificationnodes/Iterations?$depth=10&${API}`, { headers: headers(ctx) }),
  );
  return flattenIterations(root, true);
}

/** O path da classificação inclui o nó Iteration. System.IterationPath não inclui. */
function classificationPathToWiql(path: string): string {
  const parts = path.split('\\').filter((part) => part.length > 0);
  if (parts.length >= 2 && parts[1]?.toLowerCase() === 'iteration') return [parts[0], ...parts.slice(2)].join('\\');
  return parts.join('\\');
}

function flattenIterations(node: Record<string, unknown>, root: boolean): { id: string; name: string; path: string }[] {
  const children = asArr(node.children).map((child) => asObj(child));
  const id = asStr(node.identifier);
  const name = asStr(node.name);
  const path = classificationPathToWiql(asStr(node.path) ?? '');
  const dated = asStr(asObj(node.attributes).startDate) !== null;
  const include = !root && id !== null && name !== null && path.length > 0 && (children.length === 0 || dated);
  const own = include ? [{ id, name, path }] : [];
  return [...own, ...children.flatMap((child) => flattenIterations(child, false))];
}

/** Atualiza System.State. A API oficial exige application/json-patch+json. */
export async function azureUpdateWorkItemState(ctx: ProviderContext, projectName: string, workItemId: string, state: string): Promise<void> {
  const base = orgUrl(ctx);
  await requestJson(ctx, `${base}/${encodeURIComponent(projectName)}/_apis/wit/workitems/${encodeURIComponent(workItemId)}?${API}`, {
    method: 'PATCH',
    headers: { ...headers(ctx), 'Content-Type': 'application/json-patch+json' },
    body: JSON.stringify([{ op: 'add', path: '/fields/System.State', value: state }]),
  });
}
