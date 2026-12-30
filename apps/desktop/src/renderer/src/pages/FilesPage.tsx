import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent as ReactMouseEvent, type PointerEvent } from 'react';
import type { GitFileChange } from '@bonsai-agent-studio/contracts';
import { call } from '../api';
import { useApp } from '../app-context';
import { useAction, useAsync } from '../hooks';
import { DiffView } from '../components/DiffView';
import { ChevronIcon } from '../icons';
import { Empty, ErrorBanner, InfoBanner, Loading, MenuOptionList, confirmAction } from '../ui';

type Side = 'staged' | 'unstaged';

/** `active` é o arquivo cujo diff aparece; `paths` são todos os selecionados do mesmo lado. */
interface Selection {
  side: Side;
  paths: string[];
  active: string;
}

const single = (side: Side, path: string): Selection => ({ side, paths: [path], active: path });

const LIST_WIDTH_KEY = 'bonsai-agent-studio.files.listWidth';
const LIST_WIDTH_DEFAULT = 300;

function clampListWidth(width: number): number {
  const max = Math.max(240, Math.floor(window.innerWidth * 0.7));
  return Math.min(max, Math.max(180, Math.round(width)));
}

function readListWidth(): number {
  try {
    const saved = Number(localStorage.getItem(LIST_WIDTH_KEY));
    return Number.isFinite(saved) && saved > 0 ? clampListWidth(saved) : LIST_WIDTH_DEFAULT;
  } catch {
    return LIST_WIDTH_DEFAULT;
  }
}

const STATUS_LABEL: Record<string, string> = {
  M: 'Modificado',
  A: 'Adicionado',
  D: 'Excluído',
  R: 'Renomeado',
  C: 'Copiado',
  U: 'Em conflito',
  T: 'Tipo alterado',
  '?': 'Não rastreado',
};

export function FilesPage() {
  const { currentProject } = useApp();
  if (!currentProject) {
    return (
      <div className="files-page">
        <Empty title="Nenhum projeto selecionado">Clique em um projeto na árvore para ver os arquivos alterados.</Empty>
      </div>
    );
  }
  return <FilesView key={currentProject.id} projectId={currentProject.id} />;
}

function FilesView({ projectId }: { projectId: string }) {
  const changes = useAsync(() => call('git.changes', { id: projectId }), [projectId]);
  const [selected, setSelected] = useState<Selection | null>(null);
  const diff = useAsync(async () => (selected ? call('git.diff', { id: projectId, path: selected.active, side: selected.side }) : null), [projectId, selected?.side, selected?.active, changes.data]);
  const action = useAction();

  useEffect(() => {
    const onFocus = () => changes.reload();
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [changes.reload]);

  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  // Só confere quando a lista chega: logo após uma ação, a seleção nova ainda não está na lista antiga.
  useEffect(() => {
    const current = selectedRef.current;
    if (!current || !changes.data) return;
    const present = new Set(changes.data[current.side].map((file) => file.path));
    const paths = current.paths.filter((path) => present.has(path));
    if (paths.length === 0) setSelected(null);
    else if (paths.length !== current.paths.length) setSelected({ side: current.side, paths, active: paths.includes(current.active) ? current.active : paths[paths.length - 1]! });
  }, [changes.data]);

  /** Aplica a ação a cada arquivo em sequência; a primeira falha interrompe e a lista é recarregada mesmo assim. */
  const moveFiles = (paths: string[], channel: 'git.stage' | 'git.unstage') =>
    void action.run(async () => {
      try {
        for (const path of paths) await call(channel, { id: projectId, path });
      } finally {
        changes.reload();
      }
      setSelected({ side: channel === 'git.stage' ? 'staged' : 'unstaged', paths, active: paths[paths.length - 1]! });
    });

  const stage = (paths: string[]) => moveFiles(paths, 'git.stage');
  const unstage = (paths: string[]) => moveFiles(paths, 'git.unstage');

  const discard = (paths: string[]) => {
    void (async () => {
      const ok = await confirmAction('Você tem certeza que deseja desfazer todas alterações feitas nos arquivos selecionados?', { title: 'Desfazer alterações', confirmLabel: 'Desfazer' });
      if (!ok) return;
      await action.run(async () => {
        try {
          for (const path of paths) await call('git.discard', { id: projectId, path });
        } finally {
          changes.reload();
        }
      });
    })();
  };

  /** Ctrl/Cmd alterna um arquivo; Shift seleciona o intervalo a partir do último clicado; sem tecla, seleciona só ele. */
  const select = (side: Side, path: string, event: { ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }) => {
    const current = selected?.side === side ? selected : null;
    const order = (changes.data?.[side] ?? []).map((file) => file.path);
    if (current && event.shiftKey) {
      const from = order.indexOf(current.active);
      const to = order.indexOf(path);
      if (from >= 0 && to >= 0) {
        setSelected({ side, paths: order.slice(Math.min(from, to), Math.max(from, to) + 1), active: path });
        return;
      }
    }
    if (current && (event.ctrlKey || event.metaKey)) {
      if (!current.paths.includes(path)) {
        setSelected({ side, paths: [...current.paths, path], active: path });
      } else if (current.paths.length > 1) {
        const paths = current.paths.filter((item) => item !== path);
        setSelected({ side, paths, active: current.active === path ? paths[paths.length - 1]! : current.active });
      }
      return;
    }
    setSelected(single(side, path));
  };

  /** Ação sobre um arquivo: se ele faz parte da seleção, vale para toda a seleção. */
  const targets = (side: Side, path: string): string[] => (selected?.side === side && selected.paths.includes(path) ? selected.paths : [path]);

  const [listWidth, setListWidth] = useState(readListWidth);
  const resize = useRef<{ startX: number; startWidth: number } | null>(null);
  const startResize = (event: PointerEvent<HTMLDivElement>) => {
    event.currentTarget.setPointerCapture(event.pointerId);
    resize.current = { startX: event.clientX, startWidth: listWidth };
  };
  const moveResize = (event: PointerEvent<HTMLDivElement>) => {
    const start = resize.current;
    if (!start) return;
    setListWidth(clampListWidth(start.startWidth + event.clientX - start.startX));
  };
  const endResize = (event: PointerEvent<HTMLDivElement>) => {
    if (!resize.current) return;
    resize.current = null;
    event.currentTarget.releasePointerCapture(event.pointerId);
    try {
      localStorage.setItem(LIST_WIDTH_KEY, String(listWidth));
    } catch {
      // Sem armazenamento local, a largura vale só nesta sessão.
    }
  };

  const [subject, setSubject] = useState('');
  const [description, setDescription] = useState('');

  const [pushError, setPushError] = useState<string | null>(null);
  const [commitMenuOpen, setCommitMenuOpen] = useState(false);
  const commitMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!commitMenuOpen) return;
    const close = (event: MouseEvent) => {
      if (commitMenuRef.current?.contains(event.target as Node)) return;
      setCommitMenuOpen(false);
    };
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') setCommitMenuOpen(false);
    };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', onKey);
    };
  }, [commitMenuOpen]);

  const commit = (push: boolean) => {
    if (!subject.trim() || !changes.data?.staged.length || action.busy) return;
    setCommitMenuOpen(false);
    setPushError(null);
    void action.run(async () => {
      const result = await call('git.commit', { id: projectId, subject, description, push });
      setSubject('');
      setDescription('');
      if (result.pushError) setPushError(`O commit foi criado, mas o push falhou: ${result.pushError}`);
      changes.reload();
    });
  };

  const data = changes.data;
  const stagedCount = data?.staged.length ?? 0;
  const canCommit = Boolean(subject.trim()) && stagedCount > 0 && !action.busy;
  const onCommitKey = (event: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      commit(false);
    }
  };
  const selectedUnstaged = selected?.side === 'unstaged' ? selected.paths : [];
  const selectedStaged = selected?.side === 'staged' ? selected.paths : [];

  return (
    <div className="files-page">
      <ErrorBanner
        message={action.error ?? changes.error ?? pushError}
        onClose={() => {
          action.clear();
          setPushError(null);
        }}
      />
      {changes.loading && !data ? <Loading /> : null}
      {data && !data.isGitRepo ? <InfoBanner tone="warn">A pasta deste projeto não é um repositório Git. Não há alterações para mostrar.</InfoBanner> : null}
      {data?.isGitRepo ? (
        <div className="files-layout">
          <div
            className="files-lists"
            style={{ width: listWidth }}
            onClick={(event) => {
              if (!(event.target as HTMLElement).closest('.files-item, .files-section-action')) setSelected(null);
            }}
          >
            <FileList
              title="Unstaged"
              files={data.unstaged}
              selectedPaths={selectedUnstaged}
              actionLabel="Stage"
              actionTitle="Levar os arquivos selecionados para Staged"
              busy={action.busy}
              onSelect={(path, event) => select('unstaged', path, event)}
              onAction={() => stage(selectedUnstaged)}
              onActivate={(file) => stage(targets('unstaged', file.path))}
              onDelete={(file) => discard(targets('unstaged', file.path))}
              activateTitle="Clique duas vezes para levar para Staged. Delete desfaz as alterações. Ctrl ou Shift selecionam vários"
            />
            <FileList
              title="Staged"
              files={data.staged}
              selectedPaths={selectedStaged}
              actionLabel="Unstage"
              actionTitle="Voltar os arquivos selecionados para Unstaged"
              busy={action.busy}
              onSelect={(path, event) => select('staged', path, event)}
              onAction={() => unstage(selectedStaged)}
              onActivate={(file) => unstage(targets('staged', file.path))}
              activateTitle="Clique duas vezes para voltar para Unstaged. Ctrl ou Shift selecionam vários"
            />
          </div>
          <div
            className="files-resizer"
            role="separator"
            aria-orientation="vertical"
            aria-label="Redimensionar a lista de arquivos"
            onPointerDown={startResize}
            onPointerMove={moveResize}
            onPointerUp={endResize}
            onPointerCancel={endResize}
          />
          <div className="files-diff">
            <div className="files-diff-body">
              {selected ? (
                <>
                  <div className="files-diff-head">
                    <span className="files-diff-path">{selected.active}</span>
                  </div>
                  {diff.error ? <ErrorBanner message={diff.error} /> : diff.data ? <DiffView diff={diff.data.diff} truncated={diff.data.truncated} /> : <Loading />}
                </>
              ) : null}
            </div>
            <div className="files-commit">
              <input
                className="files-commit-subject"
                placeholder="Título"
                aria-label="Título do commit"
                value={subject}
                maxLength={500}
                onChange={(event) => setSubject(event.target.value)}
                onKeyDown={onCommitKey}
              />
              <textarea
                className="files-commit-description"
                placeholder="Descrição"
                aria-label="Descrição do commit"
                rows={2}
                value={description}
                onChange={(event) => setDescription(event.target.value)}
                onKeyDown={onCommitKey}
              />
              <div className="files-commit-actions">
                <BranchPicker
                  projectId={projectId}
                  busy={action.busy}
                  onSwitch={(branch, create) =>
                    void action.run(async () => {
                      await call('git.checkout', { id: projectId, branch, create });
                      changes.reload();
                    })
                  }
                  reloadKey={changes.data}
                />
                <div className="files-commit-split" ref={commitMenuRef}>
                  <button
                    type="button"
                    className="btn files-commit-main"
                    disabled={!canCommit}
                    title={stagedCount === 0 ? 'Leve arquivos para Staged para commitar' : 'Commit (Ctrl+Enter)'}
                    onClick={() => commit(false)}
                  >
                    {canCommit ? `Commit ${stagedCount} ${stagedCount === 1 ? 'file' : 'files'}` : 'Commit'}
                  </button>
                  <button
                    type="button"
                    className="btn files-commit-more"
                    aria-label="Mais opções de commit"
                    title="Mais opções"
                    aria-haspopup="menu"
                    aria-expanded={commitMenuOpen}
                    disabled={!canCommit}
                    onClick={() => setCommitMenuOpen((current) => !current)}
                  >
                    <ChevronIcon />
                  </button>
                  {commitMenuOpen ? (
                    <ul className="workspace-corner-menu menu-select-menu files-commit-menu" role="menu" aria-label="Mais opções de commit">
                      <MenuOptionList optionRole="menuitem" options={[{ id: 'push', label: 'Commit e Push' }]} onPick={() => commit(true)} />
                    </ul>
                  ) : null}
                </div>
              </div>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function BranchPicker({ projectId, busy, reloadKey, onSwitch }: { projectId: string; busy: boolean; reloadKey: unknown; onSwitch(branch: string, create: boolean): void }) {
  const branches = useAsync(() => call('git.branches', { id: projectId }), [projectId, reloadKey]);
  const [open, setOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const rootRef = useRef<HTMLDivElement>(null);

  const close = () => {
    setOpen(false);
    setCreating(false);
    setName('');
  };

  useEffect(() => {
    if (!open) return;
    const onDown = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) close();
    };
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') close();
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const data = branches.data;
  if (!data) return <div className="files-branch" />;
  const label = data.current ?? 'HEAD solto';
  const options = [
    ...data.branches.map((branch) => ({ id: `b:${branch}`, label: branch, description: branch === data.current ? 'Branch atual' : undefined })),
    { id: 'new', label: 'Criar novo branch…', separatorBefore: data.branches.length > 0 },
  ];

  const create = () => {
    const branch = name.trim();
    if (!branch) return;
    close();
    onSwitch(branch, true);
  };

  return (
    <div className="files-branch" ref={rootRef}>
      <button
        type="button"
        className="btn files-branch-button"
        title="Trocar de branch ou criar um novo"
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={busy}
        onClick={() => (open ? close() : setOpen(true))}
      >
        <span className="files-branch-name">{label}</span>
        <ChevronIcon />
      </button>
      {open ? (
        <ul className="workspace-corner-menu menu-select-menu" role="menu" aria-label="Branches">
          <MenuOptionList
            optionRole="menuitem"
            options={options}
            onPick={(id) => {
              if (id === 'new') {
                setCreating(true);
                return;
              }
              const branch = id.slice(2);
              close();
              if (branch !== data.current) onSwitch(branch, false);
            }}
          />
          {creating ? (
            <li className="files-branch-new">
              <input
                autoFocus
                placeholder="Nome do novo branch"
                aria-label="Nome do novo branch"
                value={name}
                maxLength={250}
                onChange={(event) => setName(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    create();
                  }
                }}
              />
            </li>
          ) : null}
        </ul>
      ) : null}
    </div>
  );
}

function FileList({
  title,
  files,
  selectedPaths,
  actionLabel,
  actionTitle,
  busy,
  activateTitle,
  onSelect,
  onAction,
  onActivate,
  onDelete,
}: {
  title: string;
  files: GitFileChange[];
  selectedPaths: string[];
  actionLabel: string;
  actionTitle: string;
  busy: boolean;
  activateTitle: string;
  onSelect(path: string, event: ReactMouseEvent<HTMLButtonElement>): void;
  onAction(): void;
  onActivate(file: GitFileChange): void;
  onDelete?(file: GitFileChange): void;
}) {
  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>, file: GitFileChange) => {
    if (event.key === 'Delete' && onDelete && !busy) {
      event.preventDefault();
      onDelete(file);
    }
  };
  return (
    <section className="files-section" aria-label={title}>
      <div className="files-section-head">
        <span>{title}</span>
        <button type="button" className="btn files-section-action" title={actionTitle} disabled={busy || selectedPaths.length === 0} onClick={onAction}>
          {selectedPaths.length > 1 ? `${actionLabel} (${selectedPaths.length})` : actionLabel}
        </button>
      </div>
      {files.length === 0 ? null : (
        <ul className="files-list">
          {files.map((file) => (
            <li key={file.path}>
              <button
                type="button"
                className={selectedPaths.includes(file.path) ? 'files-item on' : 'files-item'}
                title={`${file.fromPath ? `${file.fromPath} → ` : ''}${file.path}\n${activateTitle}`}
                onClick={(event) => onSelect(file.path, event)}
                onDoubleClick={() => {
                  if (!busy) onActivate(file);
                }}
                onKeyDown={(event) => onKeyDown(event, file)}
              >
                <span className={`files-status s-${file.status === '?' ? 'u' : file.status.toLowerCase()}`} title={STATUS_LABEL[file.status] ?? file.status}>
                  {file.status === '?' ? 'U' : file.status}
                </span>
                <span className="files-name">{baseName(file.path)}</span>
                <span className="files-dir">{dirName(file.path)}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function baseName(file: string): string {
  const parts = file.split('/');
  return parts[parts.length - 1] ?? file;
}

function dirName(file: string): string {
  const index = file.lastIndexOf('/');
  return index < 0 ? '' : file.slice(0, index);
}
