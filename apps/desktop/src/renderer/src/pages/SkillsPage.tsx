import { useState } from 'react';
import type { SaveSkillInput, SkillDefinition, SkillVersion } from '@agent-studio/contracts';
import { call } from '../api';
import { useApp } from '../app-context';
import { useAction, useAsync } from '../hooks';
import { Badge, Button, Empty, ErrorBanner, Field, Loading, PageHeader, confirmAction, downloadJson, formatDate, pickTextFile, safeFileName } from '../ui';
import { TemplatesMenu } from '../components/TemplatesMenu';

const toInput = (s: SkillDefinition): SaveSkillInput => ({
  id: s.id,
  name: s.name,
  description: s.description,
  contentMd: s.contentMd,
  tags: s.tags,
  scope: s.scope,
  projectId: s.projectId,
});

/** Frontmatter simples (`---\nname: x\ndescription: y\n---`) usado por arquivos de skill em Markdown. */
function parseSkillFile(text: string, fileFallbackName: string): SaveSkillInput {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
  const meta: Record<string, string> = {};
  if (m?.[1]) {
    for (const line of m[1].split(/\r?\n/)) {
      const kv = /^([A-Za-z_]+)\s*:\s*(.*)$/.exec(line);
      if (kv?.[1]) meta[kv[1].toLowerCase()] = (kv[2] ?? '').trim();
    }
  }
  return {
    name: meta.name || fileFallbackName,
    description: meta.description ?? '',
    contentMd: m ? text.slice(m[0].length) : text,
    tags: [],
    scope: 'global',
    projectId: null,
  };
}

export function SkillsPage() {
  const skills = useAsync(() => call('skills.list', {}), []);
  const action = useAction();
  const [draft, setDraft] = useState<SaveSkillInput | null>(null);

  const importFile = () =>
    action.run(async () => {
      const text = await pickTextFile('.md,.markdown,.txt,.json');
      if (!text) return;
      let input: SaveSkillInput;
      const trimmed = text.trimStart();
      if (trimmed.startsWith('{')) {
        const parsed = JSON.parse(trimmed) as { kind?: string; skill?: SaveSkillInput } & SaveSkillInput;
        const s = parsed.kind === 'agent-studio/skill' && parsed.skill ? parsed.skill : parsed;
        input = { ...s, id: undefined, scope: 'global', projectId: null };
      } else input = parseSkillFile(text, 'Skill importada');
      const saved = await call('skills.save', input);
      skills.reload();
      setDraft(toInput(saved));
    });

  return (
    <div className="page">
      <PageHeader
        title="Skills"
        subtitle="Instruções reutilizáveis em Markdown, versionadas a cada alteração de conteúdo."
        actions={
          <>
            <TemplatesMenu kind="skill" onInstalled={skills.reload} />
            <Button onClick={() => void importFile()}>Importar</Button>
            <Button variant="primary" onClick={() => setDraft({ name: 'Nova skill', description: '', contentMd: '', tags: [], scope: 'global', projectId: null })}>
              Nova skill
            </Button>
          </>
        }
      />
      <ErrorBanner message={skills.error ?? action.error} onClose={action.clear} />
      <div className="split">
        <section className="card list-pane">
          {skills.loading && !skills.data ? <Loading /> : null}
          {skills.data?.length === 0 ? <Empty title="Nenhuma skill">Crie uma skill ou instale um template.</Empty> : null}
          <ul className="select-list">
            {skills.data?.map((s) => (
              <li key={s.id}>
                <button type="button" className={`select-item ${draft?.id === s.id ? 'active' : ''}`} onClick={() => setDraft(toInput(s))}>
                  <span className="row between">
                    <strong>{s.name}</strong>
                    <span className="row gap">
                      <Badge>{s.scope === 'global' ? 'global' : 'projeto'}</Badge>
                      <Badge tone="info">v{s.version}</Badge>
                    </span>
                  </span>
                  <span className="muted small ellipsis">{s.description || '—'}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
        <section className="detail-pane">
          {draft ? (
            <SkillEditor
              key={draft.id ?? 'new'}
              initial={draft}
              onSaved={(s) => {
                skills.reload();
                setDraft(toInput(s));
              }}
              onDeleted={() => {
                skills.reload();
                setDraft(null);
              }}
            />
          ) : (
            <Empty title="Selecione ou crie uma skill" />
          )}
        </section>
      </div>
    </div>
  );
}

function SkillEditor({ initial, onSaved, onDeleted }: { initial: SaveSkillInput; onSaved(s: SkillDefinition): void; onDeleted(): void }) {
  const { currentProject } = useApp();
  const [form, setForm] = useState<SaveSkillInput>(initial);
  const [tags, setTags] = useState((initial.tags ?? []).join(', '));
  const [viewing, setViewing] = useState<SkillVersion | null>(null);
  const versions = useAsync(async () => (initial.id ? call('skills.versions', { id: initial.id }) : []), [initial.id]);
  const action = useAction();

  const save = () =>
    action.run(async () => {
      const saved = await call('skills.save', {
        ...form,
        tags: tags
          .split(',')
          .map((t) => t.trim())
          .filter(Boolean),
      });
      onSaved(saved);
    });
  const remove = () => {
    if (!form.id || !confirmAction(`Excluir a skill “${form.name}”? Ela será removida dos agentes que a usam.`)) return;
    void action.run(async () => {
      await call('skills.delete', { id: form.id! });
      onDeleted();
    });
  };

  return (
    <div className="card stack">
      <div className="row between">
        <h2>{form.id ? form.name : 'Nova skill'}</h2>
        <div className="row gap">
          {form.id ? (
            <>
              <Button
                onClick={() => {
                  const { id: _id, projectId: _p, ...skill } = form;
                  downloadJson(`${safeFileName(form.name)}.skill.json`, { kind: 'agent-studio/skill', schemaVersion: 1, skill });
                }}
              >
                Exportar
              </Button>
              <Button variant="danger" onClick={remove} disabled={action.busy}>
                Excluir
              </Button>
            </>
          ) : null}
          <Button variant="primary" onClick={() => void save()} disabled={action.busy || !form.name.trim()}>
            Salvar
          </Button>
        </div>
      </div>
      <ErrorBanner message={action.error} onClose={action.clear} />
      <div className="grid cols-3">
        <Field label="Nome">
          <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} maxLength={120} />
        </Field>
        <Field label="Escopo">
          <select
            value={form.scope === 'global' ? '' : (form.projectId ?? '')}
            onChange={(e) => setForm({ ...form, scope: e.target.value ? 'project' : 'global', projectId: e.target.value || null })}
          >
            <option value="">Global</option>
            {currentProject ? <option value={currentProject.id}>Projeto: {currentProject.name}</option> : null}
            {form.projectId && form.projectId !== currentProject?.id ? <option value={form.projectId}>Outro projeto</option> : null}
          </select>
        </Field>
        <Field label="Etiquetas" hint="Separadas por vírgula">
          <input value={tags} onChange={(e) => setTags(e.target.value)} />
        </Field>
      </div>
      <Field label="Descrição">
        <input value={form.description ?? ''} onChange={(e) => setForm({ ...form, description: e.target.value })} maxLength={2000} />
      </Field>
      <Field label="Conteúdo (Markdown)" hint="Alterar o conteúdo ou a descrição cria uma nova versão.">
        <textarea className="mono editor" rows={18} value={form.contentMd ?? ''} onChange={(e) => setForm({ ...form, contentMd: e.target.value })} spellCheck={false} />
      </Field>
      {form.id ? (
        <div>
          <h3>Versões</h3>
          {versions.data?.length ? (
            <table className="table">
              <thead>
                <tr>
                  <th>Versão</th>
                  <th>Data</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {versions.data.map((v) => (
                  <tr key={v.version}>
                    <td>v{v.version}</td>
                    <td>{formatDate(v.createdAt)}</td>
                    <td className="row gap">
                      <Button variant="ghost" onClick={() => setViewing(viewing?.version === v.version ? null : v)}>
                        {viewing?.version === v.version ? 'Ocultar' : 'Ver'}
                      </Button>
                      <Button variant="ghost" onClick={() => setForm({ ...form, contentMd: v.contentMd, description: v.description })}>
                        Carregar no editor
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <Loading />
          )}
          {viewing ? <pre className="prose mono">{viewing.contentMd}</pre> : null}
        </div>
      ) : null}
    </div>
  );
}
