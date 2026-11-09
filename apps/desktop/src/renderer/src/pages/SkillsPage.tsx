import { useEffect, useState } from 'react';
import type { SaveSkillInput, SkillDefinition } from '@agent-studio/contracts';
import { call } from '../api';
import { useApp } from '../app-context';
import { useAction, useAsync } from '../hooks';
import { Button, Empty, EmptySelectOption, ErrorBanner, Field, Loading, PageHeader, confirmAction, downloadJson, pickTextFile, safeFileName } from '../ui';

const toInput = (s: SkillDefinition): SaveSkillInput => ({
  id: s.id,
  name: s.name,
  description: s.description,
  contentMd: s.contentMd,
  scope: s.scope,
  projectId: s.projectId,
});

/** Frontmatter simples (`---\nname: x\ndescription: y\n---`) usado por arquivos de skill em Markdown. */
function parseSkillFile(text: string, fileFallbackName: string): Omit<SaveSkillInput, 'scope' | 'projectId'> {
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
  };
}

function exportSkill(skill: SkillDefinition) {
  const { id: _id, projectId: _p, createdAt: _c, updatedAt: _u, ...data } = skill;
  downloadJson(`${safeFileName(skill.name)}.skill.json`, { kind: 'agent-studio/skill', schemaVersion: 1, skill: data });
}

export function SkillsPage({ globalOnly = false, embedded = false }: { globalOnly?: boolean; embedded?: boolean }) {
  const { currentProject } = useApp();
  const skills = useAsync(() => call('skills.list', globalOnly || !currentProject ? {} : { projectId: currentProject.id }), [globalOnly, currentProject?.id]);
  const action = useAction();
  const [draft, setDraft] = useState<SaveSkillInput | null>(null);
  const [globalChoice, setGlobalChoice] = useState('');
  const list = skills.data?.filter((skill) => (globalOnly ? skill.scope === 'global' : skill.scope === 'project' && skill.projectId === currentProject?.id));
  const globalSkills = [...(skills.data ?? []).filter((skill) => skill.scope === 'global')].sort((a, b) => a.name.localeCompare(b.name, 'pt-BR') || a.id.localeCompare(b.id));
  const ordered = [...(list ?? [])].sort((a, b) => a.name.localeCompare(b.name, 'pt-BR') || a.id.localeCompare(b.id));
  const scope = (): Pick<SaveSkillInput, 'scope' | 'projectId'> =>
    globalOnly ? { scope: 'global', projectId: null } : { scope: 'project', projectId: currentProject?.id ?? null };

  const importFile = () =>
    action.run(async () => {
      const text = await pickTextFile('.md,.markdown,.txt,.json');
      if (!text) return;
      let input: SaveSkillInput;
      const trimmed = text.trimStart();
      if (trimmed.startsWith('{')) {
        const parsed = JSON.parse(trimmed) as { kind?: string; skill?: SaveSkillInput } & SaveSkillInput;
        const s = parsed.kind === 'agent-studio/skill' && parsed.skill ? parsed.skill : parsed;
        input = { ...s, id: undefined, ...scope() };
      } else input = { ...parseSkillFile(text, 'Skill importada'), ...scope() };
      await call('skills.save', input);
      skills.reload();
    });

  const removeSkill = (skill: SkillDefinition) => {
    void (async () => {
      const ok = await confirmAction(`A skill “${skill.name}” será excluída e removida dos agentes que a usam.`, { title: 'Excluir skill' });
      if (!ok) return;
      await action.run(async () => {
        await call('skills.delete', { id: skill.id });
        if (draft?.id === skill.id) setDraft(null);
        skills.reload();
      });
    })();
  };

  const installGlobal = () =>
    action.run(async () => {
      if (!currentProject || !globalChoice) return;
      const source = globalSkills.find((skill) => skill.id === globalChoice);
      if (!source) return;
      const already = (skills.data ?? []).some((skill) => skill.projectId === currentProject.id && skill.name === source.name);
      if (!already) {
        const { id: _id, ...rest } = toInput(source);
        await call('skills.save', { ...rest, scope: 'project', projectId: currentProject.id });
      }
      setGlobalChoice('');
      skills.reload();
    });

  const startNew = () => setDraft({ name: 'Nova skill', description: '', contentMd: '', ...scope() });

  return (
    <div className={globalOnly || embedded ? 'settings-embed' : 'page'}>
      <PageHeader
        title="Skills"
        subtitle={globalOnly ? 'Skills globais, disponíveis em todos os projetos.' : 'Skills deste projeto.'}
        actions={
          <>
            {globalOnly ? null : (
              <span className="row gap">
                <select value={globalChoice} onChange={(e) => setGlobalChoice(e.target.value)} aria-label="Skill global">
                  <EmptySelectOption empty={globalSkills.length === 0} />
                  {globalSkills.length > 0 ? <option value="">Skills globais…</option> : null}
                  {globalSkills.map((skill) => (
                    <option key={skill.id} value={skill.id} title={skill.description}>
                      {skill.name}
                    </option>
                  ))}
                </select>
                <Button onClick={() => void installGlobal()} disabled={!globalChoice || action.busy || !currentProject}>
                  Instalar
                </Button>
              </span>
            )}
            <Button onClick={() => void importFile()}>
              <UploadIcon />
              Importar
            </Button>
            <Button variant="primary" onClick={startNew} disabled={!globalOnly && !currentProject}>
              <PlusIcon />
              Nova Skill
            </Button>
          </>
        }
      />
      <ErrorBanner message={skills.error ?? action.error} onClose={action.clear} />
      {draft ? (
        <SkillEditor
          key={draft.id ?? 'new'}
          initial={draft}
          locked={scope()}
          onCancel={() => setDraft(null)}
          onSaved={() => {
            skills.reload();
            setDraft(null);
          }}
        />
      ) : null}
      {skills.loading && !skills.data ? <Loading /> : null}
      {list?.length === 0 ? (
        <Empty title={globalOnly ? 'Nenhuma skill global' : 'Nenhuma skill deste projeto'}>Crie uma skill ou importe um arquivo.</Empty>
      ) : null}
      {ordered.length > 0 ? (
        <div className="task-table skill-table">
          <div className="task-table-head">
            <span>Nome</span>
            <span>Descrição</span>
            <span />
          </div>
          {ordered.map((skill) => (
            <div key={skill.id} className="task-row">
              <strong className="ellipsis">{skill.name}</strong>
              <span className="ellipsis">{skill.description || <span className="muted">—</span>}</span>
              <div className="task-actions">
                <button type="button" className="task-icon" aria-label={`Exportar ${skill.name}`} title="Exportar" onClick={() => exportSkill(skill)}>
                  <DownloadIcon />
                </button>
                <button type="button" className="task-icon" aria-label={`Editar ${skill.name}`} title="Editar" onClick={() => setDraft(toInput(skill))}>
                  <PencilIcon />
                </button>
                <button type="button" className="task-icon danger" aria-label={`Excluir ${skill.name}`} title="Excluir" onClick={() => removeSkill(skill)}>
                  <TrashIcon />
                </button>
              </div>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function SkillEditor({
  initial,
  locked,
  onCancel,
  onSaved,
}: {
  initial: SaveSkillInput;
  locked: Pick<SaveSkillInput, 'scope' | 'projectId'>;
  onCancel(): void;
  onSaved(s: SkillDefinition): void;
}) {
  const [form, setForm] = useState<SaveSkillInput>(initial);
  const action = useAction();
  const close = () => {
    if (!action.busy) onCancel();
  };

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || document.querySelector('[data-testid="confirm-dialog"]')) return;
      close();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  });

  const save = () =>
    action.run(async () => {
      onSaved(await call('skills.save', { ...form, ...locked }));
    });

  return (
    <div className="confirm-backdrop" onMouseDown={close}>
      <form
        className="form-dialog skill-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="skill-form-title"
        data-testid="skill-form"
        onMouseDown={(event) => event.stopPropagation()}
        onSubmit={(event) => {
          event.preventDefault();
          if (action.busy || !form.name.trim()) return;
          void save();
        }}
      >
        <div className="form-dialog-head">
          <h2 id="skill-form-title">{form.id ? 'Editar skill' : 'Nova Skill'}</h2>
          <button type="button" className="confirm-close" aria-label="Fechar" onClick={close}>
            <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
              <path d="M4.5 4.5 11.5 11.5M11.5 4.5 4.5 11.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
            </svg>
          </button>
        </div>
        <div className="form-dialog-body stack">
          <ErrorBanner message={action.error} onClose={action.clear} />
          <Field label="Nome" required>
            <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} maxLength={120} />
          </Field>
          <Field label="Descrição">
            <input value={form.description ?? ''} onChange={(e) => setForm({ ...form, description: e.target.value })} maxLength={2000} />
          </Field>
          <Field label="Conteúdo (Markdown)">
            <textarea className="mono editor" rows={12} value={form.contentMd ?? ''} onChange={(e) => setForm({ ...form, contentMd: e.target.value })} spellCheck={false} />
          </Field>
        </div>
        <div className="form-dialog-actions">
          <Button onClick={close} disabled={action.busy}>
            Cancelar
          </Button>
          <Button variant="primary" type="submit" disabled={action.busy || !form.name.trim()}>
            Salvar
          </Button>
        </div>
      </form>
    </div>
  );
}

function DownloadIcon() {
  return (
    <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
      <path d="M8 2.6v6.8M5.2 6.6 8 9.4l2.8-2.8" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M3.2 11.2v1.1a.9.9 0 0 0 .9.9h7.8a.9.9 0 0 0 .9-.9v-1.1" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function UploadIcon() {
  return (
    <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
      <path d="M8 9.4V2.6M5.2 5.2 8 2.4l2.8 2.8" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M3.2 11.2v1.1a.9.9 0 0 0 .9.9h7.8a.9.9 0 0 0 .9-.9v-1.1" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function PlusIcon() {
  return (
    <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
      <path d="M8 3.2v9.6M3.2 8h9.6" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  );
}

function PencilIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path d="M9.2 3.3 12.7 6.8 6.1 13.4 2.4 13.6 2.6 9.9Z" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
      <path d="M8.2 4.3 11.7 7.8" fill="none" stroke="currentColor" strokeWidth="1.3" />
    </svg>
  );
}

function TrashIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path d="M3.2 4.2h9.6M6.2 4.2V2.8h3.6v1.4M4.2 4.2l.6 9h6.4l.6-9" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
