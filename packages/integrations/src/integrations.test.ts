import { describe, expect, it } from 'vitest';
import { adfToText, azureDevOpsProvider, htmlToText, jiraProvider, linearProvider, type FetchLike } from './index';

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
    expect(tasks[0]!.task).toMatchObject({ key: 'ENG-7', priority: 'Alta', state: 'In Progress', labels: ['bug'], projectExternalId: 'team-1' });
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
      priority: '1',
      acceptanceCriteria: '- Funciona',
      url: 'https://dev.azure.com/acme/Portal/_workitems/edit/42',
    });
    expect(calls[0]!.headers.Authorization).toBe(`Basic ${Buffer.from(':pat').toString('base64')}`);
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
