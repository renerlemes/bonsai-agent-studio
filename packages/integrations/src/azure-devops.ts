import { asArr, asObj, asStr, htmlToText, requestJson, requireConfig, type ProviderContext, type TaskProvider } from './types';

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
  'Microsoft.VSTS.Common.Priority',
  'Microsoft.VSTS.Common.AcceptanceCriteria',
];

export const azureDevOpsProvider: TaskProvider = {
  id: 'azure_devops',
  displayName: 'Azure DevOps',
  docsUrl: 'https://learn.microsoft.com/rest/api/azure/devops/wit/',
  configFields: [{ key: 'organizationUrl', label: 'URL da organização', placeholder: 'https://dev.azure.com/minha-org', required: true }],
  secretLabel: 'Personal Access Token (escopo Work Items: Read)',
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
    const where = projectName
      ? `[System.TeamProject] = '${projectName.replace(/'/g, "''")}' AND [System.StateCategory] <> 'Completed'`
      : `[System.StateCategory] <> 'Completed'`;
    const wiql = asObj(
      await requestJson(ctx, `${base}/_apis/wit/wiql?$top=${opts.limit}&${API}`, {
        method: 'POST',
        headers: headers(ctx),
        body: JSON.stringify({ query: `SELECT [System.Id] FROM WorkItems WHERE ${where} ORDER BY [System.ChangedDate] DESC` }),
      }),
    );
    const ids = asArr(wiql.workItems)
      .map((w) => Number(asObj(w).id))
      .filter((n) => Number.isInteger(n))
      .slice(0, Math.min(opts.limit, 200));
    if (ids.length === 0) return [];
    const items = asObj(await requestJson(ctx, `${base}/_apis/wit/workitems?ids=${ids.join(',')}&fields=${FIELDS.join(',')}&${API}`, { headers: headers(ctx) }));
    return asArr(items.value).map((v) => {
      const w = asObj(v);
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
          priority: f['Microsoft.VSTS.Common.Priority'] !== undefined ? String(f['Microsoft.VSTS.Common.Priority']) : null,
          assignee: asStr(asObj(f['System.AssignedTo']).displayName) ?? asStr(f['System.AssignedTo']),
          labels: (asStr(f['System.Tags']) ?? '')
            .split(';')
            .map((t) => t.trim())
            .filter(Boolean),
          projectExternalId: null,
          acceptanceCriteria: htmlToText(asStr(f['Microsoft.VSTS.Common.AcceptanceCriteria'])),
          url: project ? `${base}/${encodeURIComponent(project)}/_workitems/edit/${id}` : null,
          updatedAt: asStr(f['System.ChangedDate']),
        },
      };
    });
  },
};
