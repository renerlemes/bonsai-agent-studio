import { useEffect, useState } from 'react';
import type { SaveSkillInput, SkillDefinition } from '@agent-studio/contracts';
import { call } from '../api';
import { useApp } from '../app-context';
import { useAction, useAsync } from '../hooks';
import { Button, ErrorBanner, ExportIcon, Field, ImportIcon, Loading, PageHeader, PencilIcon, TableEmpty, TrashIcon, AddCapsule, confirmAction, downloadJson, exportFileName, pickTextFile, projectNames } from '../ui';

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

const SKILLS_CHANGED = 'agent-studio:skills-changed';

export function notifySkillsChanged(): void {
  window.dispatchEvent(new Event(SKILLS_CHANGED));
}

function exportSkill(skill: SkillDefinition) {
  const { id: _id, projectId: _p, createdAt: _c, updatedAt: _u, ...data } = skill;
  downloadJson(exportFileName('Skill', skill.name), { kind: 'agent-studio/skill', schemaVersion: 1, skill: data });
}

export function SkillsPage({ globalOnly = false, embedded = false }: { globalOnly?: boolean; embedded?: boolean }) {
  const { currentProject, projects } = useApp();
  const skills = useAsync(() => call('skills.list', globalOnly || !currentProject ? {} : { projectId: currentProject.id }), [globalOnly, currentProject?.id]);
  const action = useAction();
  const [draft, setDraft] = useState<SaveSkillInput | null>(null);
  const list = skills.data?.filter((skill) => (globalOnly ? skill.scope === 'global' : skill.scope === 'project' && skill.projectId === currentProject?.id));
  const globalSkills = [...(skills.data ?? []).filter((skill) => skill.scope === 'global')].sort((a, b) => a.name.localeCompare(b.name, 'pt-BR') || a.id.localeCompare(b.id));
  const ordered = [...(list ?? [])].sort((a, b) => a.name.localeCompare(b.name, 'pt-BR') || a.id.localeCompare(b.id));
  const scope = (): Pick<SaveSkillInput, 'scope' | 'projectId'> =>
    globalOnly ? { scope: 'global', projectId: null } : { scope: 'project', projectId: currentProject?.id ?? null };

  useEffect(() => {
    const reload = () => skills.reload();
    window.addEventListener(SKILLS_CHANGED, reload);
    return () => window.removeEventListener(SKILLS_CHANGED, reload);
  }, [skills.reload]);

  const importFile = async () => {
    const text = await pickTextFile('.md,.markdown,.txt,.json');
    if (!text) return;
    await action.run(async () => {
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
  };

  const projectsUsing = async (skill: SkillDefinition): Promise<string[]> => {
    const ids = new Set<string>();
    for (const item of skills.data ?? []) {
      if (item.scope === 'project' && item.projectId && item.name === skill.name) ids.add(item.projectId);
    }
    const agents = await call('agents.list', {});
    for (const agent of agents) {
      if (agent.projectId && agent.skillIds.includes(skill.id)) ids.add(agent.projectId);
    }
    return projects.filter((project) => ids.has(project.id)).map((project) => project.name);
  };

  const removeSkill = (skill: SkillDefinition) => {
    void (async () => {
      let used: string[] = [];
      if (skill.scope === 'global') {
        try {
          used = projectNames(await projectsUsing(skill));
        } catch {
          used = [];
        }
      }
      const ok = await confirmAction(
        skill.scope === 'global'
          ? used.length > 0
            ? `A skill “${skill.name}” será excluída das configurações do aplicativo e também dos projetos onde ela é utilizada:`
            : `A skill “${skill.name}” será excluída das configurações do aplicativo.`
          : `A skill “${skill.name}” será excluída deste projeto e removida dos agentes que a usam.`,
        { title: 'Excluir skill', items: used },
      );
      if (!ok) return;
      await action.run(async () => {
        await call('skills.delete', { id: skill.id });
        if (draft?.id === skill.id) setDraft(null);
        skills.reload();
      });
    })();
  };

  const installGlobal = (sourceId: string) =>
    action.run(async () => {
      if (!currentProject) return;
      const source = globalSkills.find((skill) => skill.id === sourceId);
      if (!source) return;
      const already = (skills.data ?? []).some((skill) => skill.projectId === currentProject.id && skill.name === source.name);
      if (!already) {
        const { id: _id, ...rest } = toInput(source);
        await call('skills.save', { ...rest, scope: 'project', projectId: currentProject.id });
      }
      skills.reload();
    });

  const startNew = () => setDraft({ name: 'Nova skill', description: '', contentMd: '', ...scope() });

  return (
    <div className={globalOnly || embedded ? 'settings-embed' : 'page'}>
      <PageHeader
        title="Skills"
        count={embedded && list ? ordered.length : undefined}
        subtitle={embedded ? undefined : globalOnly ? 'Skills globais, disponíveis em todos os projetos' : 'Skills deste projeto'}
        actions={
          <>
            {globalOnly ? (
              <Button onClick={() => void importFile()}>
                <ImportIcon />
                Importar
              </Button>
            ) : null}
            <AddCapsule
              onClick={startNew}
              label="Adicionar Skill"
              disabled={action.busy || (!globalOnly && !currentProject)}
              importItems={globalOnly ? undefined : globalSkills.map((skill) => ({ id: skill.id, label: skill.name, title: skill.description }))}
              importLabel="Importar Skill global"
              onImport={(id) => void installGlobal(id)}
            />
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
        globalOnly ? (
          <TableEmpty>Nenhuma skill global. Crie uma skill ou importe um arquivo.</TableEmpty>
        ) : (
          <TableEmpty>Nenhuma skill neste projeto</TableEmpty>
        )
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
              <span className="ellipsis">{skill.name}</span>
              <span className="ellipsis">{skill.description || <span className="muted">—</span>}</span>
              <div className="task-actions">
                {globalOnly ? (
                  <button type="button" className="task-icon" aria-label={`Exportar ${skill.name}`} title="Exportar" onClick={() => exportSkill(skill)}>
                    <ExportIcon />
                  </button>
                ) : null}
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
            <textarea className="editor" rows={12} value={form.contentMd ?? ''} onChange={(e) => setForm({ ...form, contentMd: e.target.value })} spellCheck={false} />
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

