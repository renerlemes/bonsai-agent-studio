import { describe, expect, it } from 'vitest';
import { adfToText, azureDevOpsProvider, azureSprintBacklog, azureTeamAreas, azureTeamSprints, azureTeams, azureUpdateWorkItemState, azureWorkItemStates, htmlToText, jiraProvider, linearProvider, type FetchLike } from './index';

interface Call {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
}

/** fetch simulado: responde por correspondência de URL. Apenas para testes de mapeamento. */
function mockFetch(routes: Array<[RegExp, unknown, number?]>): { fetch: FetchLike; calls: Call[] } {
  const calls: Call[] = [];
  const fetch: FetchLike = async (url, init) => {
    calls.push({ url, method: init?.method ?? 'GET', headers: init?.headers ?? {}, body: init?.body ? JSON.parse(init.body) : null });
    const route = routes.find(([re]) => re.test(url));
    const status = route?.[2] ?? (route ? 200 : 404);
    return { ok: status < 400, status, statusText: String(status), json: async () => route?.[1], text: async () => JSON.stringify(route?.[1] ?? {}) };
  };
  return { fetch, calls };
}

describe('Linear', () => {
  it('testa conexão e normaliza issues', async () => {
    const { fetch, calls } = mockFetch([
      [
        /graphql/,
        {
          data: {
            viewer: { name: 'Ana' },
            organization: { name: 'Acme', urlKey: 'acme' },
            issues: {
              nodes: [
                {
                  id: 'uuid-1',
                  identifier: 'ENG-7',
                  title: 'Bug',
                  description: 'Desc',
                  url: 'https://linear.app/acme/issue/ENG-7',
                  priority: 2,
                  updatedAt: '2026-01-01',
                  state: { name: 'In Progress' },
                  assignee: { name: 'Ana' },
                  labels: { nodes: [{ name: 'bug' }] },
                  team: { id: 'team-1' },
                },
              ],
            },
          },
        },
      ],
    ]);
    const ctx = { config: {}, secret: 'lin_api_xxx', fetch };
    expect((await linearProvider.testConnection(ctx)).message).toContain('Ana');
    expect(calls[0]!.headers.Authorization).toBe('lin_api_xxx');
    const tasks = await linearProvider.listTasks(ctx, { limit: 10, projectExternalId: 'team-1' });
    expect(tasks[0]!.task).toMatchObject({ key: 'ENG-7', state: 'In Progress', labels: ['bug'], projectExternalId: 'team-1' });
    expect((calls[1]!.body as { variables: unknown }).variables).toEqual({ first: 10, filter: { team: { id: { eq: 'team-1' } } } });
  });

  it('reporta erros de autenticação e GraphQL', async () => {
    const unauthorized = mockFetch([[/graphql/, {}, 401]]);
    const r = await linearProvider.testConnection({ config: {}, secret: 'x', fetch: unauthorized.fetch });
    expect(r.ok).toBe(false);
    expect(r.message).toContain('401');
    const gqlErr = mockFetch([[/graphql/, { errors: [{ message: 'Invalid filter' }] }]]);
    await expect(linearProvider.listTasks({ config: {}, secret: 'x', fetch: gqlErr.fetch }, { limit: 5 })).rejects.toThrow('Invalid filter');
  });
});

describe('Azure DevOps', () => {
  it('consulta WIQL e normaliza work items', async () => {
    const { fetch, calls } = mockFetch([
      [/_apis\/wit\/wiql/, { workItems: [{ id: 42 }] }],
      [
        /_apis\/wit\/workitems/,
        {
          value: [
            {
              id: 42,
              fields: {
                'System.Title': 'Login',
                'System.Description': '<p>Implementar <b>login</b></p>',
                'System.State': 'Active',
                'System.AssignedTo': { displayName: 'João' },
                'System.Tags': 'auth; backend',
                'System.TeamProject': 'Portal',
                'Microsoft.VSTS.Common.Priority': 1,
                'Microsoft.VSTS.Common.AcceptanceCriteria': '<ul><li>Funciona</li></ul>',
              },
            },
          ],
        },
      ],
    ]);
    const ctx = { config: { organizationUrl: 'https://dev.azure.com/acme/' }, secret: 'pat', fetch };
    const tasks = await azureDevOpsProvider.listTasks(ctx, { limit: 20 });
    expect(tasks[0]!.task).toMatchObject({
      key: '#42',
      title: 'Login',
      description: 'Implementar login',
      assignee: 'João',
      labels: ['auth', 'backend'],
      acceptanceCriteria: '- Funciona',
      url: 'https://dev.azure.com/acme/Portal/_workitems/edit/42',
    });
    expect(calls[0]!.headers.Authorization).toBe(`Basic ${Buffer.from(':pat').toString('base64')}`);
    expect(calls[0]!.body).toEqual({ query: 'SELECT [System.Id] FROM WorkItems ORDER BY [System.ChangedDate] DESC' });
  });

  it('exclui concluídos por System.State no projeto informado', async () => {
    const { fetch, calls } = mockFetch([
      [/_apis\/projects\?/, { value: [{ id: 'proj-1', name: "Portal d'Oeste" }] }],
      [/_apis\/wit\/workitemtypes\?/, { value: [{ name: 'Bug' }, { name: 'Task' }] }],
      [/_apis\/wit\/workitemtypes\/Bug\/states/, { value: [{ name: 'Active', category: 'InProgress' }, { name: 'Closed', category: 'Completed' }] }],
      [/_apis\/wit\/workitemtypes\/Task\/states/, { value: [{ name: 'Done', category: 'Completed' }, { name: 'To Do', category: 'Proposed' }] }],
      [/_apis\/wit\/wiql/, { workItems: [] }],
    ]);
    const ctx = { config: { organizationUrl: 'https://dev.azure.com/acme' }, secret: 'pat', fetch };
    await azureDevOpsProvider.listTasks(ctx, { limit: 20, projectExternalId: 'proj-1' });
    const wiql = calls.find((call) => call.url.includes('/wiql'));
    expect(wiql?.body).toEqual({
      query: "SELECT [System.Id] FROM WorkItems WHERE [System.TeamProject] = 'Portal d''Oeste' AND [System.State] NOT IN ('Closed', 'Done') ORDER BY [System.ChangedDate] DESC",
    });
  });

  it('lista o projeto quando a categoria de estado não está disponível', async () => {
    const { fetch, calls } = mockFetch([
      [/_apis\/projects\?/, { value: [{ id: 'proj-1', name: 'Portal' }] }],
      [/_apis\/wit\/workitemtypes\?/, {}, 404],
      [/_apis\/wit\/wiql/, { workItems: [] }],
    ]);
    const ctx = { config: { organizationUrl: 'https://dev.azure.com/acme' }, secret: 'pat', fetch };
    await expect(azureDevOpsProvider.listTasks(ctx, { limit: 20, projectExternalId: 'proj-1' })).resolves.toEqual([]);
    const wiql = calls.find((call) => call.url.includes('/wiql'));
    expect(wiql?.body).toEqual({
      query: "SELECT [System.Id] FROM WorkItems WHERE [System.TeamProject] = 'Portal' ORDER BY [System.ChangedDate] DESC",
    });
  });

  it('restringe a listagem à sprint informada', async () => {
    const { fetch, calls } = mockFetch([
      [/_apis\/projects\?/, { value: [{ id: 'proj-1', name: 'Portal' }] }],
      [/_apis\/wit\/workitemtypes\?/, {}, 404],
      [/_apis\/wit\/wiql/, { workItems: [] }],
    ]);
    const ctx = { config: { organizationUrl: 'https://dev.azure.com/acme' }, secret: 'pat', fetch };
    await azureDevOpsProvider.listTasks(ctx, { limit: 20, projectExternalId: 'proj-1', iterationPath: 'Portal\\Sprint 1' });
    const wiql = calls.find((call) => call.url.includes('/wiql'));
    expect(wiql?.body).toEqual({
      query: "SELECT [System.Id] FROM WorkItems WHERE [System.TeamProject] = 'Portal' AND [System.IterationPath] = 'Portal\\Sprint 1' ORDER BY [System.ChangedDate] DESC",
    });
  });

  it('lista o backlog da sprint, inclusive a user story sem task', async () => {
    const { fetch, calls } = mockFetch([
      [
        /iterations\/sprint-1\/workitems/,
        {
          workItemRelations: [
            { rel: null, source: null, target: { id: 10 } },
            { rel: 'System.LinkTypes.Hierarchy-Forward', source: { id: 10 }, target: { id: 11 } },
            { rel: null, source: null, target: { id: 13 } },
          ],
        },
      ],
      [/iterations\/sprint-1\?/, { id: 'sprint-1', name: 'Sprint 1', path: 'Portal\\Iteration\\Sprint 1' }],
      [/teamfieldvalues/, { values: [{ value: 'Portal\\PLATAFORMA', includeChildren: true }] }],
      [
        /backlogconfiguration/,
        {
          requirementBacklog: { workItemTypes: [{ name: 'User Story' }, { name: 'Bug' }] },
          taskBacklog: { workItemTypes: [{ name: 'Task' }] },
        },
      ],
      [
        /_apis\/wit\/wiql/,
        {
          workItems: [{ id: 12 }, { id: 15 }, { id: 10 }, { id: 14 }],
          workItemRelations: [{ rel: 'System.LinkTypes.Hierarchy-Forward', source: { id: 10 }, target: { id: 11 } }],
        },
      ],
      [
        /_apis\/wit\/workitems\?/,
        {
          value: [
            { id: 10, fields: { 'System.Title': 'Login', 'System.WorkItemType': 'User Story', 'System.State': 'Active', 'System.Description': '<p>Fluxo</p>', 'System.AssignedTo': { displayName: 'Garcia, Ana (TR)' }, 'Microsoft.VSTS.Common.StackRank': 30 } },
            { id: 11, fields: { 'System.Title': 'Tela', 'System.WorkItemType': 'Task', 'System.State': 'New', 'System.Description': '<p>Campos</p>', 'System.AssignedTo': { displayName: 'João' } } },
            { id: 12, fields: { 'System.Title': 'Vazia', 'System.WorkItemType': 'User Story', 'System.State': 'New', 'Microsoft.VSTS.Common.StackRank': 10 } },
            { id: 13, fields: { 'System.Title': 'Solta', 'System.WorkItemType': 'Task', 'System.State': 'New' } },
            { id: 14, fields: { 'System.Title': 'Fechada', 'System.WorkItemType': 'User Story', 'System.State': 'Closed', 'Microsoft.VSTS.Common.StackRank': 40 } },
            { id: 15, fields: { 'System.Title': 'Defeito', 'System.WorkItemType': 'Bug', 'System.State': 'New', 'Microsoft.VSTS.Common.StackRank': 20 } },
          ],
        },
      ],
    ]);
    const ctx = { config: { organizationUrl: 'https://dev.azure.com/acme' }, secret: 'pat', fetch };
    const items = await azureSprintBacklog(ctx, 'proj-1', 'Portal', 'team-1', 'sprint-1', 20);
    expect(items.map((item) => ({ id: item.task.externalId, parent: item.task.parentExternalId, type: item.task.workItemType, title: item.task.title, order: item.task.order }))).toEqual([
      { id: '12', parent: null, type: 'User Story', title: 'Vazia', order: 0 },
      { id: '15', parent: null, type: 'Bug', title: 'Defeito', order: 1 },
      { id: '10', parent: null, type: 'User Story', title: 'Login', order: 2 },
      { id: '11', parent: '10', type: 'Task', title: 'Tela', order: null },
      { id: '14', parent: null, type: 'User Story', title: 'Fechada', order: 3 },
    ]);
    expect(items.find((item) => item.task.externalId === '10')!.task.description).toBe('Fluxo');
    expect(items.find((item) => item.task.externalId === '10')!.task.assignee).toBe('Ana Garcia (TR)');
    const list = calls.map((call) => (call.body as { query?: string } | null)?.query).find((query) => query?.includes('FROM WorkItems'));
    expect(list).toContain("[System.WorkItemType] IN ('User Story', 'Bug')");
    expect(list).toContain("[System.IterationPath] UNDER 'Portal\\Sprint 1'");
    expect(list).toContain("[System.AreaPath] UNDER 'Portal\\PLATAFORMA'");
    expect(list).not.toContain('NOT IN');
    expect(list).not.toContain('StateCategory');
  });

  it('lê as áreas do time', async () => {
    const { fetch } = mockFetch([
      [
        /teamfieldvalues/,
        {
          defaultValue: 'Portal\\PLATAFORMA',
          values: [
            { value: 'Portal\\PLATAFORMA', includeChildren: true },
            { value: 'Portal\\PLATAFORMA\\App', includeChildren: false },
          ],
        },
      ],
    ]);
    const ctx = { config: { organizationUrl: 'https://dev.azure.com/acme' }, secret: 'pat', fetch };
    expect(await azureTeamAreas(ctx, 'proj-1', 'team-1')).toEqual([
      { path: 'Portal\\PLATAFORMA', includeChildren: true },
      { path: 'Portal\\PLATAFORMA\\App', includeChildren: false },
    ]);
  });

  it('lista os estados e envia o json-patch do estado', async () => {
    const { fetch, calls } = mockFetch([
      [/_apis\/wit\/workitemtypes\/Bug\/states/, { value: [{ name: 'New' }, { name: 'Active' }] }],
      [/_apis\/wit\/workitemtypes\?/, { value: [{ name: 'Bug' }] }],
      [/_apis\/wit\/workitems\//, { id: 42 }],
    ]);
    const ctx = { config: { organizationUrl: 'https://dev.azure.com/acme' }, secret: 'pat', fetch };
    expect(await azureWorkItemStates(ctx, 'Portal')).toEqual(['Active', 'New']);
    await azureUpdateWorkItemState(ctx, 'Portal', '42', 'Active');
    const patch = calls.find((call) => call.method === 'PATCH');
    expect(patch?.headers['Content-Type']).toBe('application/json-patch+json');
    expect(patch?.body).toEqual([{ op: 'add', path: '/fields/System.State', value: 'Active' }]);
  });

  it('lista os times e as sprints do time escolhido', async () => {
    const { fetch } = mockFetch([
      [/\/_apis\/projects\/proj-1\?/, { id: 'proj-1', name: 'Portal', defaultTeam: { id: 'team-1', name: 'Portal' } }],
      [/\/teams\?/, { value: [{ id: 'team-1', name: 'Portal' }] }],
      [/\$timeframe=current/, { value: [{ id: 'sprint-2', name: 'Sprint 2', attributes: { timeFrame: 'current' } }] }],
      [/teamsettings\/iterations/, { value: [] }],
      [
        /classificationnodes\/Iterations/,
        {
          name: 'Portal',
          children: [
            { identifier: 'sprint-1', name: 'Sprint 1', path: '\\Portal\\Iteration\\Sprint 1', hasChildren: false },
            { identifier: 'sprint-2', name: 'Sprint 2', path: '\\Portal\\Iteration\\Sprint 2', hasChildren: false },
            { identifier: 'sprint-3', name: 'Sprint 3', path: '\\Portal\\Iteration\\Release\\Sprint 3', hasChildren: false },
          ],
        },
      ],
    ]);
    const ctx = { config: { organizationUrl: 'https://dev.azure.com/acme' }, secret: 'pat', fetch };
    expect(await azureTeams(ctx, 'proj-1')).toEqual([{ id: 'team-1', name: 'Portal' }]);
    expect(await azureTeamSprints(ctx, 'proj-1', 'team-1')).toEqual([
      { id: 'sprint-1', name: 'Sprint 1', path: 'Portal\\Sprint 1' },
      { id: 'sprint-2', name: 'Sprint 2 (atual)', path: 'Portal\\Sprint 2' },
      { id: 'sprint-3', name: 'Sprint 3', path: 'Portal\\Release\\Sprint 3' },
    ]);
  });

  it('exige https e configuração', async () => {
    const { fetch } = mockFetch([]);
    expect((await azureDevOpsProvider.testConnection({ config: {}, secret: 'x', fetch })).message).toContain('URL da organização');
    expect((await azureDevOpsProvider.testConnection({ config: { organizationUrl: 'http://x' }, secret: 'x', fetch })).message).toContain('https');
  });
});

describe('Jira', () => {
  it('usa /search/jql e converte ADF', async () => {
    const { fetch, calls } = mockFetch([
      [
        /search\/jql/,
        {
          issues: [
            {
              id: '1001',
              key: 'PROJ-1',
              fields: {
                summary: 'Tela',
                description: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Olá' }] }] },
                status: { name: 'To Do' },
                priority: { name: 'High' },
                labels: ['ui'],
                project: { id: '10000' },
              },
            },
          ],
        },
      ],
    ]);
    const ctx = { config: { siteUrl: 'https://acme.atlassian.net', email: 'a@b.c' }, secret: 'tok', fetch };
    const tasks = await jiraProvider.listTasks(ctx, { limit: 5, projectExternalId: '10000' });
    expect(tasks[0]!.task).toMatchObject({ key: 'PROJ-1', description: 'Olá', state: 'To Do', url: 'https://acme.atlassian.net/browse/PROJ-1' });
    expect((calls[0]!.body as { jql: string }).jql).toContain('project = 10000');
  });

  it('helpers de texto', () => {
    expect(adfToText({ type: 'doc', content: [{ type: 'bulletList', content: [{ type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'a' }] }] }] }] })).toBe('- a\n');
    expect(htmlToText('a&amp;b<br>c')).toBe('a&b\nc');
  });
});
