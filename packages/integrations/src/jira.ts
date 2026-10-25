import { asArr, asObj, asStr, requestJson, requireConfig, type ProviderContext, type TaskProvider } from './types';

function site(ctx: ProviderContext): string {
  const url = requireConfig(ctx.config, 'siteUrl', 'URL do site').replace(/\/+$/, '');
  if (!/^https:\/\//i.test(url)) throw new Error('A URL do site deve usar https:// (ex.: https://minha-empresa.atlassian.net).');
  return url;
}

function headers(ctx: ProviderContext): Record<string, string> {
  const email = requireConfig(ctx.config, 'email', 'E-mail');
  return { Authorization: `Basic ${Buffer.from(`${email}:${ctx.secret}`).toString('base64')}`, Accept: 'application/json', 'Content-Type': 'application/json' };
}

/** Converte Atlassian Document Format (ADF) em texto simples. */
export function adfToText(node: unknown): string {
  const n = asObj(node);
  if (typeof node === 'string') return node;
  if (n.type === 'text') return asStr(n.text) ?? '';
  if (n.type === 'hardBreak') return '\n';
  const children = asArr(n.content).map(adfToText).join('');
  if (n.type === 'paragraph' || n.type === 'heading') return `${children}\n`;
  if (n.type === 'listItem') return `- ${children}`;
  return children;
}

export const jiraProvider: TaskProvider = {
  id: 'jira',
  displayName: 'Jira Cloud',
  docsUrl: 'https://developer.atlassian.com/cloud/jira/platform/rest/v3/',
  configFields: [
    { key: 'siteUrl', label: 'URL do site', placeholder: 'https://minha-empresa.atlassian.net', required: true },
    { key: 'email', label: 'E-mail da conta', placeholder: 'voce@empresa.com', required: true },
  ],
  secretLabel: 'API token (id.atlassian.com → Security → API tokens)',
  verifiedAgainstRealApi: false,

  async testConnection(ctx) {
    try {
      const me = asObj(await requestJson(ctx, `${site(ctx)}/rest/api/3/myself`, { headers: headers(ctx) }));
      return { ok: true, message: `Conectado como ${asStr(me.displayName) ?? '?'}`, details: {} };
    } catch (err) {
      return { ok: false, message: err instanceof Error ? err.message : String(err), details: {} };
    }
  },

  async listProjects(ctx) {
    const base = site(ctx);
    const data = asObj(await requestJson(ctx, `${base}/rest/api/3/project/search?maxResults=100`, { headers: headers(ctx) }));
    return asArr(data.values).map((v) => {
      const p = asObj(v);
      const key = asStr(p.key);
      return { externalId: String(p.id), key, name: asStr(p.name) ?? String(p.id), url: key ? `${base}/browse/${key}` : null, raw: p };
    });
  },

  async listTasks(ctx, opts) {
    const base = site(ctx);
    const jql = opts.projectExternalId ? `project = ${Number(opts.projectExternalId)} AND statusCategory != Done ORDER BY updated DESC` : 'statusCategory != Done ORDER BY updated DESC';
    const data = asObj(
      await requestJson(ctx, `${base}/rest/api/3/search/jql`, {
        method: 'POST',
        headers: headers(ctx),
        body: JSON.stringify({ jql, maxResults: opts.limit, fields: ['summary', 'description', 'status', 'priority', 'assignee', 'labels', 'project', 'updated'] }),
      }),
    );
    return asArr(data.issues).map((v) => {
      const i = asObj(v);
      const f = asObj(i.fields);
      const key = asStr(i.key);
      return {
        raw: i,
        task: {
          externalId: String(i.id),
          key,
          title: asStr(f.summary) ?? '(sem título)',
          description: adfToText(f.description).trim(),
          state: asStr(asObj(f.status).name),
          priority: asStr(asObj(f.priority).name),
          assignee: asStr(asObj(f.assignee).displayName),
          labels: asArr(f.labels).map((l) => asStr(l) ?? '').filter(Boolean),
          projectExternalId: asStr(asObj(f.project).id),
          acceptanceCriteria: '',
          url: key ? `${base}/browse/${key}` : null,
          updatedAt: asStr(f.updated),
        },
      };
    });
  },
};
