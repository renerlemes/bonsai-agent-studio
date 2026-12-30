import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { Project, ProjectGroup } from '@bonsai-agent-studio/contracts';
import { call } from '../api';
import { useApp } from '../app-context';
import { useAction } from '../hooks';
import { useTaskActivity, type TaskActivity } from '../running-tasks';
import { Empty, ErrorBanner, TaskActivityMark, confirmAction } from '../ui';
import { filterProjectTree } from './ProjectTreeFilter';

const baseName = (p: string): string =>
  p
    .replace(/[\\/]+$/, '')
    .split(/[\\/]/)
    .pop() ?? p;
const byName = (a: { name: string }, b: { name: string }): number => a.name.localeCompare(b.name, 'pt-BR');

type MenuEntry =
  | { kind: 'action'; id: string; label: string; icon: ReactNode; danger?: boolean; onSelect(): void }
  | { kind: 'label'; id: string; label: string }
  | { kind: 'note'; id: string; label: string }
  | { kind: 'separator'; id: string };

interface EditTarget {
  kind: 'group' | 'project';
  id: string;
}

/** Árvore Grupo → projetos. Clicar num projeto abre o Board dele. Tarefas não aparecem aqui. */
export function ProjectTree() {
  const { projects, groups, currentProject, selectProject, reloadProjects, reloadGroups, navigate } = useApp();
  const action = useAction();
  const projectActivity = useTaskActivity().projects;
  const [editing, setEditing] = useState<EditTarget | null>(null);
  const [namingId, setNamingId] = useState<string | null>(null);
  const [namingGroupId, setNamingGroupId] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [query, setQuery] = useState('');
  const [menu, setMenu] = useState<EditTarget | null>(null);

  const closeEdit = () => {
    setEditing(null);
    setNamingId(null);
    setNamingGroupId(null);
  };

  const openProject = (id: string) =>
    action.run(async () => {
      await selectProject(id);
      navigate({ page: 'board', id });
    });

  const addProject = (groupId: string) =>
    action.run(async () => {
      setCollapsed((c) => ({ ...c, [groupId]: false }));
      setMenu(null);
      const folder = await call('dialog.pickFolder', {});
      if (!folder) return;
      const project = await call('projects.create', { name: baseName(folder), path: folder, groupId });
      setNamingId(project.id);
      setEditing({ kind: 'project', id: project.id });
      await reloadProjects();
      await selectProject(project.id);
      navigate({ page: 'board', id: project.id });
    });

  const addGroup = () =>
    action.run(async () => {
      setMenu(null);
      setNamingId(null);
      const group = await call('groups.save', { name: 'Novo grupo' });
      setNamingGroupId(group.id);
      setEditing({ kind: 'group', id: group.id });
      setCollapsed((current) => ({ ...current, [group.id]: false }));
      await reloadGroups();
    });

  const beginEdit = (target: EditTarget) => {
    setMenu(null);
    setNamingId(null);
    setNamingGroupId(null);
    setEditing(target);
  };

  const commitEdit = (nextName: string) => {
    const current = editing;
    const name = nextName.trim();
    if (!current) return;
    const original = current.kind === 'group' ? groups.find((g) => g.id === current.id)?.name : projects.find((p) => p.id === current.id)?.name;
    if (!name || name === original) {
      closeEdit();
      return;
    }
    void action.run(async () => {
      if (current.kind === 'group') await call('groups.save', { id: current.id, name });
      else await call('projects.update', { id: current.id, name });
      closeEdit();
      if (current.kind === 'group') await reloadGroups();
      else await reloadProjects();
    });
  };

  const deleteGroup = (group: ProjectGroup) => {
    setMenu(null);
    void (async () => {
      const ok = await confirmAction(`O grupo “${group.name}” e os projetos dele serão removidos do Bonsai Agent Studio. As pastas no disco não serão apagadas.`, {
        title: 'Excluir grupo',
      });
      if (!ok) return;
      await action.run(async () => {
        await call('groups.delete', { id: group.id });
        await reloadGroups();
        await reloadProjects();
      });
    })();
  };

  const searching = query.trim().length > 0;
  const filtered = filterProjectTree([...groups].sort(byName), [...projects].sort(byName), query);
  const naming = projects.find((p) => p.id === namingId) ?? null;
  let visibleGroups = [...filtered.groups];
  if (naming?.groupId && !visibleGroups.some((entry) => entry.group.id === naming.groupId)) {
    const group = groups.find((item) => item.id === naming.groupId);
    if (group) visibleGroups.push({ group, projects: [naming] });
  }
  if (namingGroupId) {
    const group = groups.find((item) => item.id === namingGroupId);
    if (group) {
      const existing = visibleGroups.find((entry) => entry.group.id === group.id);
      visibleGroups = [...visibleGroups.filter((entry) => entry.group.id !== group.id), existing ?? { group, projects: projects.filter((item) => item.groupId === group.id) }];
    }
  }

  return (
    <div className="tree">
      <div className="tree-heading">
        <span>Projetos</span>
        <button type="button" className="tree-heading-add" title="Adicionar um grupo" aria-label="Adicionar um grupo" disabled={action.busy} onClick={() => void addGroup()}>
          <IconPlus />
        </button>
      </div>
      <label className="tree-search">
        <svg viewBox="0 0 16 16" aria-hidden="true">
          <circle cx="7" cy="7" r="4.25" fill="none" stroke="currentColor" strokeWidth="1.5" />
          <path d="M10.2 10.2 13 13" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        </svg>
        <input type="search" value={query} placeholder="Pesquisar projeto" aria-label="Pesquisar projeto" onChange={(e) => setQuery(e.target.value)} />
      </label>
      <ErrorBanner message={action.error} onClose={action.clear} />
      {groups.length === 0 && projects.length === 0 ? <Empty title="Nenhum projeto">Crie um grupo e, dentro dele, adicione a pasta de cada projeto.</Empty> : null}
      {searching && visibleGroups.length === 0 && filtered.ungrouped.length === 0 ? <div className="tree-empty">Nenhum projeto encontrado</div> : null}
      {visibleGroups.map(({ group, projects: children }) => {
        const inGroup = naming?.groupId === group.id ? naming : null;
        const listed = inGroup && !children.some((p) => p.id === inGroup.id) ? [...children, inGroup] : children;
        return (
          <GroupNode
            key={group.id}
            group={group}
            projects={listed}
            pinnedId={inGroup?.id ?? null}
            collapsed={searching ? false : (collapsed[group.id] ?? false)}
            currentId={currentProject?.id ?? null}
            busy={action.busy}
            editing={editing?.kind === 'group' && editing.id === group.id}
            menuOpen={menu?.kind === 'group' && menu.id === group.id}
            editingProjectId={editing?.kind === 'project' ? editing.id : null}
            freshProjectId={namingId}
            projectActivity={projectActivity}
            onToggle={() => setCollapsed((c) => ({ ...c, [group.id]: !c[group.id] }))}
            onOpen={(id) => void openProject(id)}
            onAdd={() => void addProject(group.id)}
            onEdit={() => beginEdit({ kind: 'group', id: group.id })}
            onRename={commitEdit}
            onCancelEdit={closeEdit}
            onDelete={() => deleteGroup(group)}
            onMenu={(open) => setMenu(open ? { kind: 'group', id: group.id } : null)}
          />
        );
      })}
      {filtered.ungrouped.length > 0 ? (
        <section className="tree-group">
          <div className="tree-row">
            <div className="tree-label muted">
              <span className="tree-chevron" />
              <span className="tree-name">
                <span className="tree-edit-slot">
                  <span className="tree-edit-text">Sem grupo</span>
                </span>
              </span>
            </div>
          </div>
          <ProjectNodes
            projects={filtered.ungrouped}
            pinnedId={null}
            currentId={currentProject?.id ?? null}
            editingProjectId={editing?.kind === 'project' ? editing.id : null}
            freshProjectId={namingId}
            projectActivity={projectActivity}
            onOpen={(id) => void openProject(id)}
            onRename={commitEdit}
            onCancelEdit={closeEdit}
          />
        </section>
      ) : null}
    </div>
  );
}

function GroupNode({
  group,
  projects,
  pinnedId,
  collapsed,
  currentId,
  busy,
  editing,
  menuOpen,
  editingProjectId,
  freshProjectId,
  projectActivity,
  onToggle,
  onOpen,
  onAdd,
  onEdit,
  onRename,
  onCancelEdit,
  onDelete,
  onMenu,
}: {
  group: ProjectGroup;
  projects: Project[];
  pinnedId: string | null;
  collapsed: boolean;
  currentId: string | null;
  busy: boolean;
  editing: boolean;
  menuOpen: boolean;
  editingProjectId: string | null;
  freshProjectId: string | null;
  projectActivity: ReadonlyMap<string, readonly TaskActivity[]>;
  onToggle(): void;
  onOpen(id: string): void;
  onAdd(): void;
  onEdit(): void;
  onRename(name: string): void;
  onCancelEdit(): void;
  onDelete(): void;
  onMenu(open: boolean): void;
}) {
  return (
    <section className="tree-group">
      <div className="tree-row">
        <div
          className={`tree-label ${editing ? 'editing' : ''}`}
          role={editing ? undefined : 'button'}
          tabIndex={editing ? -1 : 0}
          aria-expanded={!collapsed}
          onMouseDown={(event) => {
            if (!editing) return;
            const target = event.target;
            if (target instanceof Element && target.closest('.tree-edit-text')) return;
            event.preventDefault();
          }}
          onClick={() => {
            if (!editing) onToggle();
          }}
          onKeyDown={(event) => {
            if (editing) return;
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault();
              onToggle();
            }
          }}>
          <span className={`tree-chevron ${collapsed ? '' : 'open'}`} aria-hidden>
            <IconChevron />
          </span>
          <span className="tree-name">
            <span className="tree-edit-slot">
              {editing ? <InlineName ariaLabel="Novo nome do grupo" initial={group.name} onCommit={onRename} onCancel={onCancelEdit} /> : <span className="tree-edit-text">{group.name}</span>}
            </span>
          </span>
          <span className="tree-count">{projects.length}</span>
        </div>
        <KebabMenu
          label={`Opções de ${group.name}`}
          open={menuOpen}
          busy={busy}
          onOpen={() => onMenu(true)}
          onClose={() => onMenu(false)}
          items={[
            { kind: 'action', id: 'add', label: 'Adicionar projeto', icon: <IconPlus />, onSelect: onAdd },
            { kind: 'action', id: 'rename', label: 'Renomear', icon: <IconPencil />, onSelect: onEdit },
            { kind: 'separator', id: 'delete-sep' },
            { kind: 'action', id: 'delete', label: 'Excluir', icon: <IconTrash />, danger: true, onSelect: onDelete },
          ]}
        />
      </div>
      {collapsed ? null : (
        <ProjectNodes
          projects={projects}
          pinnedId={pinnedId}
          currentId={currentId}
          editingProjectId={editingProjectId}
          freshProjectId={freshProjectId}
          projectActivity={projectActivity}
          onOpen={onOpen}
          onRename={onRename}
          onCancelEdit={onCancelEdit}
        />
      )}
    </section>
  );
}

function ProjectNodes({
  projects,
  pinnedId,
  currentId,
  editingProjectId,
  freshProjectId,
  projectActivity,
  onOpen,
  onRename,
  onCancelEdit,
}: {
  projects: Project[];
  pinnedId: string | null;
  currentId: string | null;
  editingProjectId: string | null;
  freshProjectId: string | null;
  projectActivity: ReadonlyMap<string, readonly TaskActivity[]>;
  onOpen(id: string): void;
  onRename(name: string): void;
  onCancelEdit(): void;
}) {
  const pinned = pinnedId ? projects.find((p) => p.id === pinnedId) : undefined;
  const rows = pinned ? [...projects.filter((p) => p.id !== pinned.id), pinned] : projects;
  if (rows.length === 0) return <div className="tree-empty">Nenhum projeto neste grupo</div>;
  return (
    <ul className="tree-children">
      {rows.map((project) => {
        const selected = project.id === currentId;
        const renaming = editingProjectId === project.id;
        const activities = projectActivity.get(project.id) ?? [];
        return (
          <li key={project.id} className={`tree-item ${selected ? 'active' : ''} ${renaming ? 'renaming' : ''}`}>
            <div
              className="tree-project"
              role="button"
              tabIndex={renaming ? -1 : 0}
              data-testid="tree-project"
              data-name={project.name}
              title={project.path}
              onMouseDown={(event) => {
                if (!renaming) return;
                const target = event.target;
                if (target instanceof Element && target.closest('.tree-edit-text')) return;
                event.preventDefault();
              }}
              onClick={() => {
                if (renaming) return;
                onOpen(project.id);
              }}
              onKeyDown={(event) => {
                if (renaming) return;
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault();
                  onOpen(project.id);
                }
              }}>
              <span className="tree-edit-slot">
                {renaming ? (
                  <InlineName ariaLabel="Novo nome do projeto" initial={project.name} holdFocus={freshProjectId === project.id} onCommit={onRename} onCancel={onCancelEdit} />
                ) : (
                  <span className="tree-edit-text">{project.name}</span>
                )}
              </span>
            </div>
            {activities.length > 0 ? (
              <span className="tree-activities">
                {activities.map((activity) => (
                  <TaskActivityMark key={activity} activity={activity} className="tree-running" />
                ))}
              </span>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

/** Nome editável no mesmo elemento do texto. Um `<input>` no Windows desloca o texto para baixo. */
function InlineName({
  initial,
  ariaLabel,
  holdFocus = false,
  onCommit,
  onCancel,
}: {
  initial: string;
  ariaLabel: string;
  /** O diálogo de pasta devolve o foco depois e fechava o renome na hora. */
  holdFocus?: boolean;
  onCommit(name: string): void;
  onCancel(): void;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  const done = useRef(false);
  const holdUntil = useRef(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.textContent = initial;
    const focus = () => {
      const node = ref.current;
      if (!node || done.current) return;
      node.focus();
      selectText(node);
    };
    holdUntil.current = holdFocus ? Date.now() + 500 : 0;
    focus();
    el.scrollIntoView({ block: 'nearest' });
    if (!holdFocus) return;
    const timers = [0, 120, 360].map((delay) => window.setTimeout(focus, delay));
    return () => {
      for (const timer of timers) window.clearTimeout(timer);
    };
  }, [initial, holdFocus]);
  const finish = (save: boolean) => {
    if (done.current) return;
    done.current = true;
    if (save) onCommit(ref.current?.textContent ?? '');
    else onCancel();
  };
  return (
    <span
      ref={ref}
      className="tree-edit-text"
      role="textbox"
      aria-label={ariaLabel}
      contentEditable="plaintext-only"
      suppressContentEditableWarning
      spellCheck={false}
      onBlur={() => {
        if (Date.now() < holdUntil.current) return;
        finish(true);
      }}
      onInput={() => {
        const el = ref.current;
        if (!el) return;
        const text = el.textContent ?? '';
        if (text.length <= 200) return;
        el.textContent = text.slice(0, 200);
        selectText(el);
      }}
      onPaste={(event) => {
        event.preventDefault();
        const text = event.clipboardData.getData('text/plain').replace(/[\r\n]+/g, ' ');
        const selection = window.getSelection();
        if (!selection || selection.rangeCount === 0) return;
        const range = selection.getRangeAt(0);
        range.deleteContents();
        const node = document.createTextNode(text);
        range.insertNode(node);
        range.setStartAfter(node);
        range.collapse(true);
        selection.removeAllRanges();
        selection.addRange(range);
        const el = ref.current;
        if (el && (el.textContent ?? '').length > 200) {
          el.textContent = (el.textContent ?? '').slice(0, 200);
          selectText(el);
        }
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          event.stopPropagation();
          finish(true);
        } else if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          finish(false);
        }
      }}
    />
  );
}

function selectText(el: HTMLElement) {
  const range = document.createRange();
  range.selectNodeContents(el);
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
}

function KebabMenu({ label, open, busy, items, className, onOpen, onClose }: { label: string; open: boolean; busy: boolean; items: MenuEntry[]; className?: string; onOpen(): void; onClose(): void }) {
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLUListElement>(null);
  const [box, setBox] = useState<{ top: number; left: number } | null>(null);

  useLayoutEffect(() => {
    if (!open) {
      setBox(null);
      return;
    }
    const button = buttonRef.current;
    const panel = panelRef.current;
    if (!button || !panel) return;
    const anchor = button.getBoundingClientRect();
    const width = panel.offsetWidth;
    const height = panel.offsetHeight;
    const margin = 8;
    let top = anchor.bottom + 4;
    if (top + height > window.innerHeight - margin) top = Math.max(margin, anchor.top - height - 4);
    let left = anchor.right - width;
    left = Math.max(margin, Math.min(left, window.innerWidth - width - margin));
    setBox((current) => (current?.top === top && current.left === left ? current : { top, left }));
  }, [open, items]);

  useEffect(() => {
    if (!open) return;
    const onPointer = (event: MouseEvent) => {
      const target = event.target as Node;
      if (buttonRef.current?.contains(target) || panelRef.current?.contains(target)) return;
      onClose();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    const onScroll = (event: Event) => {
      const target = event.target;
      if (target instanceof Node && panelRef.current?.contains(target)) return;
      onClose();
    };
    document.addEventListener('mousedown', onPointer);
    document.addEventListener('keydown', onKey);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onClose);
    return () => {
      document.removeEventListener('mousedown', onPointer);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onClose);
    };
  }, [open, onClose]);

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className={`tree-action ${className ?? ''}`}
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        draggable={false}
        disabled={busy}
        onMouseDown={(event) => event.stopPropagation()}
        onClick={(event) => {
          event.stopPropagation();
          if (open) onClose();
          else onOpen();
        }}>
        <span className="tree-action-icon">
          <IconDots />
        </span>
      </button>
      {open
        ? createPortal(
            <ul ref={panelRef} className="workspace-corner-menu tree-dropdown" role="menu" style={{ top: box?.top ?? 0, left: box?.left ?? 0, visibility: box ? 'visible' : 'hidden' }}>
              {items.map((item) => {
                if (item.kind === 'separator') return <li key={item.id} className="tree-dropdown-sep" role="separator" />;
                if (item.kind === 'label') {
                  return (
                    <li key={item.id} className="tree-dropdown-label" role="presentation">
                      {item.label}
                    </li>
                  );
                }
                if (item.kind === 'note') {
                  return (
                    <li key={item.id} className="tree-dropdown-note" role="presentation">
                      {item.label}
                    </li>
                  );
                }
                return (
                  <li key={item.id} role="none">
                    <button
                      type="button"
                      role="menuitem"
                      className={item.danger ? 'danger' : undefined}
                      disabled={busy}
                      onClick={() => {
                        onClose();
                        item.onSelect();
                      }}>
                      {item.icon}
                      <span>{item.label}</span>
                    </button>
                  </li>
                );
              })}
            </ul>,
            document.body,
          )
        : null}
    </>
  );
}

function IconChevron() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path d="M6 4.25 9.75 8 6 11.75" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function IconDots() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="8" cy="3.5" r="1.15" fill="currentColor" />
      <circle cx="8" cy="8" r="1.15" fill="currentColor" />
      <circle cx="8" cy="12.5" r="1.15" fill="currentColor" />
    </svg>
  );
}

function IconPlus() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path d="M8 3.25v9.5M3.25 8h9.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}

function IconPencil() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path d="M9.2 3.3 12.7 6.8 6.1 13.4 2.4 13.6 2.6 9.9Z" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
      <path d="M8.2 4.3 11.7 7.8" fill="none" stroke="currentColor" strokeWidth="1.3" />
    </svg>
  );
}

function IconTrash() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path d="M3.25 4.25h9.5" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
      <path d="M6.2 4.2V3.15a.65.65 0 0 1 .65-.65h2.3a.65.65 0 0 1 .65.65V4.2" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
      <path d="M4.35 4.25 5 12.55h6l.65-8.3" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
      <path d="M6.7 6.55v3.7M9.3 6.55v3.7" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
    </svg>
  );
}
