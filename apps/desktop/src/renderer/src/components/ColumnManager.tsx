import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import {
  AUTOMATION_TEMPLATE_VARIABLES,
  COLUMN_AUTOMATION_STATUSES,
  COLUMN_COLORS,
  COLUMN_ICONS,
  insertAutomationTemplate,
  type AutomationTemplateName,
  ANY_AUTOMATION_STATUS,
  NEXT_COLUMN_TARGET,
  type BoardColumn,
  type ColumnAutomation,
  type ColumnAutomationMatch,
  type ColumnAutomationStatus,
  type ColumnIcon,
  type Task,
} from '@agent-studio/contracts';
import { call } from '../api';
import { layoutCenter, mergeColumnDrafts, rememberEdges, shiftColumn, shiftNeighbor, slide } from '../column-order';
import { useAction } from '../hooks';
import { Button, ErrorBanner, Field, confirmAction } from '../ui';
import { COLUMN_ICON_LABEL, ColumnGlyph, GripIcon } from './column-icons';

const UNAVAILABLE = 'Em implantação';

const AUTOMATION_STATUS_LABEL: Record<ColumnAutomationStatus, string> = {
  success: 'Sucesso',
  error: 'Erro',
  approval: 'Aguardando aprovação',
  timed_out: 'Tempo esgotado',
  cancelled: 'Cancelado',
  waiting_input: 'Aguardando entrada',
};

function completedMove(column: BoardColumn): ColumnAutomation | undefined {
  return column.automations.find((item) => item.enabled && item.trigger === 'task_completed' && item.action === 'move_to_column');
}

function moveTargetName(move: ColumnAutomation, columns: readonly BoardColumn[]): string {
  if (move.targetColumnId === NEXT_COLUMN_TARGET) return 'a próxima coluna';
  return columns.find((item) => item.id === move.targetColumnId)?.name ?? 'uma coluna indisponível';
}

const AUTOMATION_TRIGGERS = [
  { id: 'task_entered', label: 'Ao entrar uma tarefa' },
  { id: 'task_completed', label: 'Quando o agente finaliza' },
  { id: 'task_left', label: 'Ao sair uma tarefa' },
] as const;

const AUTOMATION_ACTIONS = [
  { id: 'send_agent_message', label: 'Enviar mensagem para o agente' },
  { id: 'execute_task', label: 'Executar a tarefa' },
  { id: 'move_to_column', label: 'Mover para a coluna' },
  { id: 'desktop_notification', label: 'Notificar' },
] as const;

function statusLabel(status: ColumnAutomationMatch): string {
  return status === ANY_AUTOMATION_STATUS ? 'Qualquer status' : AUTOMATION_STATUS_LABEL[status];
}

type AutomationDraft = Omit<ColumnAutomation, 'id' | 'enabled'>;

function storedAutomation(draft: AutomationDraft, id: string, enabled: boolean): ColumnAutomation {
  return { ...draft, id, enabled };
}

function actionSummary(item: ColumnAutomation, columns: readonly BoardColumn[]): string {
  if (item.action === 'execute_task') return 'Executa a tarefa';
  if (item.action === 'send_agent_message') {
    const text = item.message.trim();
    return text ? `Envia mensagem: ${text}` : 'Envia mensagem para o agente';
  }
  if (item.action === 'desktop_notification') return `Notifica: ${item.title.trim() || 'sem título'}`;
  if (item.targetColumnId === NEXT_COLUMN_TARGET) return 'Move a tarefa para a próxima coluna';
  const name = columns.find((column) => column.id === item.targetColumnId)?.name;
  return name ? `Move a tarefa para ${name}` : 'Move a tarefa para uma coluna indisponível';
}

function automationSummary(item: ColumnAutomation, columns: readonly BoardColumn[]): string {
  const action = actionSummary(item, columns);
  return item.status !== ANY_AUTOMATION_STATUS ? `${statusLabel(item.status)} · ${action}` : action;
}

function nextColumnName(columns: readonly BoardColumn[]): string {
  const used = new Set(columns.map((column) => column.name.trim().toLocaleLowerCase('pt-BR')));
  if (!used.has('nova coluna')) return 'Nova coluna';
  for (let index = 2; index < 100; index += 1) {
    const name = `Nova coluna ${index}`;
    if (!used.has(name.toLocaleLowerCase('pt-BR'))) return name;
  }
  return `Nova coluna ${columns.length + 1}`;
}

/** Gerencia as colunas do projeto. A visão geral lista todas; a alça reordena com a mesma transição do board. */
export function ColumnManager({
  projectId,
  columns,
  tasks,
  initialId,
  onClose,
  onChanged,
}: {
  projectId: string;
  columns: BoardColumn[];
  tasks: Task[];
  initialId: string;
  onClose: () => void;
  onChanged: () => void;
}) {
  const action = useAction();
  const [drafts, setDrafts] = useState(columns);
  const [selectedId, setSelectedId] = useState<string | null>(initialId);
  const [dirty, setDirty] = useState<ReadonlySet<string>>(() => new Set());
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dragOrder, setDragOrder] = useState<string[] | null>(null);
  const draftsRef = useRef(drafts);
  const dirtyRef = useRef(dirty);
  const columnsRef = useRef(columns);
  const nameRef = useRef<HTMLInputElement>(null);
  const focusName = useRef(false);
  const listRef = useRef<HTMLDivElement>(null);
  const tableRef = useRef<HTMLDivElement>(null);
  const draggingRef = useRef<string | null>(null);
  const orderRef = useRef<string[]>([]);
  const listShift = useRef(new Map<string, number>());
  const tableShift = useRef(new Map<string, number>());
  draftsRef.current = drafts;
  dirtyRef.current = dirty;
  columnsRef.current = columns;
  const columnKey = columns.map((column) => column.id).join('\n');

  useEffect(() => {
    const latest = columnsRef.current;
    setDrafts((current) => mergeColumnDrafts(latest, current, dirtyRef.current));
    setSelectedId((current) => {
      if (current === null) return null;
      return latest.some((column) => column.id === current) ? current : (latest[0]?.id ?? null);
    });
  }, [columnKey]);

  useEffect(() => {
    if (!focusName.current) return;
    focusName.current = false;
    nameRef.current?.focus();
    nameRef.current?.select();
  }, [selectedId, drafts]);

  useLayoutEffect(() => {
    slide(listRef.current?.querySelectorAll<HTMLElement>('[data-cm-id]'), listShift.current, 'y', 'data-cm-id');
    slide(tableRef.current?.querySelectorAll<HTMLElement>('[data-cm-id]'), tableShift.current, 'y', 'data-cm-id');
  }, [dragOrder]);

  const close = () => {
    if (!action.busy) onClose();
  };

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || document.querySelector('[data-testid="confirm-dialog"], [data-testid="automation-dialog"]')) return;
      close();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  });

  const overview = selectedId === null;
  const draft = overview ? undefined : (drafts.find((column) => column.id === selectedId) ?? drafts[0]);
  const index = draft ? drafts.findIndex((column) => column.id === draft.id) : -1;
  const palette = draft && (COLUMN_COLORS as readonly string[]).includes(draft.color) ? COLUMN_COLORS : draft ? [...COLUMN_COLORS, draft.color] : COLUMN_COLORS;
  const visualIds = dragOrder ?? drafts.map((column) => column.id);
  const columnById = new Map(drafts.map((column) => [column.id, column]));

  const patchId = (id: string, partial: Partial<BoardColumn>) => {
    setDrafts((current) => current.map((column) => (column.id === id ? { ...column, ...partial } : column)));
    setDirty((current) => new Set(current).add(id));
  };

  const patch = (partial: Partial<BoardColumn>) => {
    if (!draft) return;
    patchId(draft.id, partial);
  };

  const finishColumnDrag = () => {
    draggingRef.current = null;
    setDraggingId(null);
  };

  const commitColumnOrder = (ids: readonly string[]) => {
    const current = draftsRef.current.map((column) => column.id);
    listShift.current.clear();
    tableShift.current.clear();
    finishColumnDrag();
    if (ids.length === 0 || ids.join('\n') === current.join('\n')) {
      setDragOrder(null);
      return;
    }
    const byId = new Map(draftsRef.current.map((column) => [column.id, column]));
    const next = ids.flatMap((id) => {
      const column = byId.get(id);
      return column ? [column] : [];
    });
    if (next.length !== draftsRef.current.length) {
      setDragOrder(null);
      return;
    }
    setDrafts(next);
    setDragOrder(null);
  };

  const moveColumnWithPointer = (clientY: number) => {
    const draggedId = draggingRef.current;
    const root = listRef.current;
    if (!draggedId || !root) return;
    const ids = orderRef.current;
    const from = ids.indexOf(draggedId);
    if (from < 1) return;
    const backlogId = draftsRef.current.find((column) => column.backlog)?.id;
    const nodes = new Map<string, HTMLElement>();
    root.querySelectorAll<HTMLElement>('[data-cm-id]').forEach((element) => {
      const id = element.getAttribute('data-cm-id');
      if (id) nodes.set(id, element);
    });
    const aboveId = ids[from - 1];
    const belowId = ids[from + 1];
    const below = belowId ? nodes.get(belowId) : undefined;
    const above = aboveId && aboveId !== backlogId ? nodes.get(aboveId) : undefined;
    let direction: -1 | 1 | null = null;
    if (below && clientY > layoutCenter(below, root, 'y')) direction = 1;
    if (direction === null && above && clientY < layoutCenter(above, root, 'y')) direction = -1;
    if (direction === null) return;
    const next = shiftColumn(ids, draggedId, direction, backlogId);
    if (!next) return;
    rememberEdges(root, '[data-cm-id]', 'data-cm-id', 'y', listShift.current);
    rememberEdges(tableRef.current, '[data-cm-id]', 'data-cm-id', 'y', tableShift.current);
    orderRef.current = next;
    setDragOrder([...next]);
  };

  const startColumnDrag = (event: ReactPointerEvent<HTMLButtonElement>, columnId: string) => {
    if (event.button !== 0 || action.busy) return;
    event.preventDefault();
    const ids = draftsRef.current.map((column) => column.id);
    draggingRef.current = columnId;
    orderRef.current = ids;
    listShift.current.clear();
    tableShift.current.clear();
    listRef.current?.querySelectorAll<HTMLElement>('[data-cm-id]').forEach((element) => {
      element.getAnimations().forEach((animation) => animation.cancel());
    });
    tableRef.current?.querySelectorAll<HTMLElement>('[data-cm-id]').forEach((element) => {
      element.getAnimations().forEach((animation) => animation.cancel());
    });
    setDraggingId(columnId);
    setDragOrder(ids);
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const add = () =>
    action.run(async () => {
      const created = await call('columns.create', { projectId, name: nextColumnName(draftsRef.current) });
      focusName.current = true;
      setSelectedId(created.id);
      setDrafts((current) => (current.some((column) => column.id === created.id) ? current : [...current, created]));
      onChanged();
    });

  const remove = (column: BoardColumn) => {
    if (column.backlog || drafts.length <= 1) return;
    const ordered = drafts;
    const at = ordered.findIndex((item) => item.id === column.id);
    const fallback = ordered[at - 1] ?? ordered[at + 1];
    const count = tasks.filter((task) => task.columnId === column.id).length;
    void (async () => {
      const moved =
        count > 0 && fallback
          ? count === 1
            ? ` A tarefa dela passa para “${fallback.name}”.`
            : ` As ${count} tarefas passam para “${fallback.name}”.`
          : '';
      const ok = await confirmAction(`A coluna “${column.name}” será excluída.${moved}`, { title: 'Excluir coluna' });
      if (!ok) return;
      const deleted = await action.run(async () => {
        await call('columns.delete', { id: column.id });
        return true;
      });
      if (!deleted) return;
      const neighbor = fallback?.id ?? null;
      setDirty((current) => {
        const next = new Set(current);
        next.delete(column.id);
        return next;
      });
      setDrafts((current) =>
        current
          .filter((item) => item.id !== column.id)
          .map((item) => ({ ...item, automations: item.automations.filter((automation) => automation.targetColumnId !== column.id) })),
      );
      if (neighbor) setSelectedId(neighbor);
      onChanged();
    })();
  };

  const save = () =>
    action.run(async () => {
      const changed = draftsRef.current.filter((column) => dirtyRef.current.has(column.id));
      if (changed.some((column) => !column.name.trim())) throw new Error('Informe o nome da coluna.');
      for (const column of changed) {
        await call('columns.update', {
          id: column.id,
          name: column.name,
          description: column.description,
          icon: column.icon,
          color: column.color,
          startAgent: column.startAgent,
          agentId: column.agentId,
          model: column.model,
          permissionMode: column.permissionMode,
          handoffContext: column.handoffContext,
          clearStatus: column.clearStatus,
          automations: column.automations,
        });
      }
      const ids = draftsRef.current.map((column) => column.id);
      const serverIds = columnsRef.current.map((column) => column.id);
      const sameOrder = ids.length === serverIds.length && ids.every((id, at) => id === serverIds[at]);
      if (!sameOrder) await call('columns.reorder', { projectId, ids });
      onChanged();
      onClose();
    });

  const columnsReady = drafts.length > 0 && drafts.every((column) => column.name.trim() !== '');
  const removeDisabled = overview || !draft || draft.backlog || drafts.length <= 1;
  const removeTitle = overview
    ? 'Selecione uma coluna para excluir.'
    : draft?.backlog
      ? 'A coluna inicial não pode ser excluída.'
      : drafts.length <= 1
        ? 'O quadro precisa de pelo menos uma coluna.'
        : 'Excluir coluna';

  return (
    <div
      className="confirm-backdrop cm-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) close();
      }}
    >
      <form
        className="column-manager"
        role="dialog"
        aria-modal="true"
        aria-labelledby="column-manager-title"
        data-testid="column-manager"
        onMouseDown={(event) => event.stopPropagation()}
        onSubmit={(event) => {
          event.preventDefault();
          if (event.target !== event.currentTarget || action.busy || !columnsReady) return;
          void save();
        }}
      >
        <header className="cm-head">
          <ColumnsTitleIcon />
          <h2 id="column-manager-title">Gerenciar colunas</h2>
          <button type="button" className="confirm-close" aria-label="Fechar" onClick={close}>
            <CloseIcon />
          </button>
        </header>
        <div className={`cm-body ${overview ? 'is-overview' : ''}`}>
          <aside className="cm-side">
            <p className="cm-kicker">Visão geral</p>
            <button
              type="button"
              className={`cm-col ${overview ? 'active' : ''}`}
              data-testid="column-overview"
              aria-current={overview ? 'true' : undefined}
              onClick={() => setSelectedId(null)}
            >
              <span className="cm-grip-gap" aria-hidden="true" />
              <span className="cm-col-icon">
                <OverviewIcon />
              </span>
              <span className="ellipsis">Todas as colunas</span>
            </button>
            <p className="cm-kicker">Colunas</p>
            <div className="cm-list" ref={listRef}>
              {visualIds.map((id) => {
                const column = columnById.get(id);
                if (!column) return null;
                const selected = !overview && draft?.id === column.id;
                return (
                  <div key={column.id} data-cm-id={column.id} className={`cm-col ${selected ? 'active' : ''} ${draggingId === column.id ? 'is-dragging' : ''}`}>
                    {column.backlog ? (
                      <span className="cm-grip-gap" aria-hidden="true" />
                    ) : (
                      <button
                        type="button"
                        className="board-col-grip"
                        data-testid="column-grip"
                        aria-label={`Reordenar ${column.name}`}
                        title="Arrastar para reordenar"
                        disabled={action.busy}
                        onPointerDown={(event) => startColumnDrag(event, column.id)}
                        onPointerMove={(event) => {
                          if (draggingRef.current === column.id) moveColumnWithPointer(event.clientY);
                        }}
                        onPointerUp={(event) => {
                          if (draggingRef.current !== column.id) return;
                          if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
                          commitColumnOrder(orderRef.current);
                        }}
                        onPointerCancel={() => {
                          if (draggingRef.current !== column.id) return;
                          listShift.current.clear();
                          tableShift.current.clear();
                          setDragOrder(null);
                          finishColumnDrag();
                        }}
                      >
                        <GripIcon />
                      </button>
                    )}
                    <button
                      type="button"
                      className="cm-col-hit"
                      aria-current={selected ? 'true' : undefined}
                      onClick={() => setSelectedId(column.id)}
                    >
                      <span className="cm-col-icon" style={{ color: column.color }}>
                        <ColumnGlyph name={column.icon} />
                      </span>
                      <span className="ellipsis">{column.name}</span>
                    </button>
                  </div>
                );
              })}
            </div>
            <button type="button" className="cm-add" disabled={action.busy} onClick={() => void add()}>
              <PlusIcon />
              Adicionar coluna
            </button>
            <Button type="button" variant="danger" className="cm-remove" disabled={action.busy || removeDisabled} title={removeTitle} onClick={() => draft && remove(draft)}>
              <TrashIcon />
              Remover coluna
            </Button>
          </aside>
          {overview ? (
            <div className="cm-main cm-main-overview">
              <ErrorBanner message={action.error} onClose={action.clear} />
              <ColumnOverview
                columns={visualIds.flatMap((id) => {
                  const column = columnById.get(id);
                  return column ? [column] : [];
                })}
                draggingId={draggingId}
                tableRef={tableRef}
                busy={action.busy}
                onPatch={patchId}
                onOpen={setSelectedId}
              />
            </div>
          ) : (
            <div className="cm-main">
              {draft ? (
                <>
                  <div className="cm-current">
                    <span className="cm-col-icon" style={{ color: draft.color }}>
                      <ColumnGlyph name={draft.icon} />
                    </span>
                    <strong className="ellipsis">{draft.name.trim() || 'Sem nome'}</strong>
                    <span className="badge">
                      {index + 1} de {drafts.length}
                    </span>
                  </div>
                  <ErrorBanner message={action.error} onClose={action.clear} />
                  <section className="cm-card">
                    <h3 className="cm-card-title">Geral</h3>
                    <div className="stack">
                      <Field label="Nome" required>
                        <input
                          ref={nameRef}
                          value={draft.name}
                          maxLength={80}
                          aria-label="Nome"
                          onChange={(event) => patch({ name: event.target.value })}
                        />
                      </Field>
                      <Field label="Descrição">
                        <input
                          value={draft.description}
                          maxLength={500}
                          placeholder="Para que serve esta coluna?"
                          aria-label="Descrição"
                          onChange={(event) => patch({ description: event.target.value })}
                        />
                      </Field>
                      <div className="cm-appearance">
                        <Field label="Ícone">
                          <SplitSelect
                            label="Ícone"
                            testId="column-icon"
                            value={draft.icon}
                            separated={false}
                            first={iconOption(COLUMN_ICONS[0], draft.color)}
                            options={COLUMN_ICONS.slice(1).map((icon) => iconOption(icon, draft.color))}
                            onChange={(icon) => patch({ icon: icon as ColumnIcon })}
                          />
                        </Field>
                        <Field label="Cor">
                          <div className="cm-colors" role="group" aria-label="Cor">
                            {palette.map((color) => (
                              <button
                                key={color}
                                type="button"
                                className={`cm-swatch ${draft.color === color ? 'selected' : ''}`}
                                style={{ background: color }}
                                aria-label={`Cor ${color}`}
                                aria-pressed={draft.color === color}
                                onClick={() => patch({ color })}
                              />
                            ))}
                            <label className="cm-color-more" title="Outra cor">
                              <input
                                type="color"
                                value={draft.color}
                                aria-label="Outra cor"
                                onChange={(event) => patch({ color: event.target.value.toLowerCase() })}
                              />
                              <ChevronIcon />
                            </label>
                          </div>
                        </Field>
                      </div>
                    </div>
                  </section>
                  <section className="cm-card">
                    <h3 className="cm-card-title">
                      <ConversationIcon />
                      Conversa
                    </h3>
                    <div className="cm-toggle-row">
                      <div>
                        <strong>Repassar o contexto quando o agente muda</strong>
                        <p className="field-hint">Leva adiante o contexto da conversa quando outro agente assume a coluna.</p>
                      </div>
                      <button
                        type="button"
                        role="switch"
                        className={draft.handoffContext ? 'switch on' : 'switch'}
                        aria-checked={draft.handoffContext}
                        aria-label="Repassar o contexto quando o agente muda"
                        onClick={() => patch({ handoffContext: !draft.handoffContext })}
                      >
                        <span />
                      </button>
                    </div>
                  </section>
                  <section className="cm-card">
                    <h3 className="cm-card-title">
                      <StatusClearIcon />
                      Status
                    </h3>
                    <div className="cm-toggle-row">
                      <div>
                        <strong>Limpar status</strong>
                        <p className="field-hint">Esconde o indicador da execução quando a tarefa entra nesta coluna.</p>
                      </div>
                      <button
                        type="button"
                        role="switch"
                        className={draft.clearStatus ? 'switch on' : 'switch'}
                        aria-checked={draft.clearStatus}
                        aria-label="Limpar status"
                        onClick={() => patch({ clearStatus: !draft.clearStatus })}
                      >
                        <span />
                      </button>
                    </div>
                  </section>
                </>
              ) : (
                <ErrorBanner message={action.error} onClose={action.clear} />
              )}
            </div>
          )}
          {overview ? null : (
            <aside className="cm-auto">
              <h3 className="cm-card-title">
                <AutomationIcon />
                Automações
              </h3>
              <div className="cm-auto-list">
                {draft ? <ColumnAutomations column={draft} columns={drafts} busy={action.busy} onChange={(automations) => patch({ automations })} /> : null}
              </div>
            </aside>
          )}
        </div>
        <footer className="cm-foot">
          <Button type="button" onClick={close} disabled={action.busy}>
            Cancelar
          </Button>
          <Button variant="primary" type="submit" disabled={action.busy || !columnsReady}>
            Salvar
          </Button>
        </footer>
      </form>
    </div>
  );
}

function ColumnOverview({
  columns,
  draggingId,
  tableRef,
  busy,
  onPatch,
  onOpen,
}: {
  columns: BoardColumn[];
  draggingId: string | null;
  tableRef: RefObject<HTMLDivElement | null>;
  busy: boolean;
  onPatch: (id: string, partial: Partial<BoardColumn>) => void;
  onOpen: (id: string) => void;
}) {
  return (
    <div className="cm-ov" ref={tableRef} role="table" aria-label="Todas as colunas">
      <div className="cm-ov-sticky">
        <div className="cm-ov-line cm-ov-groups" role="row">
          <span />
          <span className="cm-ov-group cm-ov-span-2 cm-ov-split" role="columnheader">
            Conversa
          </span>
          <span className="cm-ov-group cm-ov-split" role="columnheader">
            Status
          </span>
          <span className="cm-ov-group cm-ov-split" role="columnheader">
            Automações
          </span>
        </div>
        <div className="cm-ov-line cm-ov-head" role="row">
          <span role="columnheader">Coluna</span>
          <span className="cm-ov-center cm-ov-split" role="columnheader">
            Repasse
          </span>
          <span role="columnheader" title={UNAVAILABLE}>
            Sessão
          </span>
          <span className="cm-ov-center cm-ov-split" role="columnheader">
            Limpar
          </span>
          <span className="cm-ov-split" role="columnheader">
            Ao concluir
          </span>
        </div>
      </div>
      {columns.map((column) => {
        return (
          <div key={column.id} data-cm-id={column.id} className={`cm-ov-line cm-ov-row ${draggingId === column.id ? 'is-dragging' : ''}`} role="row">
            <span role="cell">
              <button type="button" className="cm-ov-name" title="Editar coluna" onClick={() => onOpen(column.id)}>
                <span className="cm-col-icon" style={{ color: column.color }}>
                  <ColumnGlyph name={column.icon} />
                </span>
                <span className="ellipsis">{column.name}</span>
              </button>
            </span>
            <span className="cm-ov-center cm-ov-split" role="cell">
              <button
                type="button"
                role="switch"
                className={column.handoffContext ? 'switch on' : 'switch'}
                aria-checked={column.handoffContext}
                aria-label={`Repassar o contexto em ${column.name}`}
                disabled={busy}
                onClick={() => onPatch(column.id, { handoffContext: !column.handoffContext })}
              >
                <span />
              </button>
            </span>
            <span role="cell">
              <Unavailable />
            </span>
            <span className="cm-ov-center cm-ov-split" role="cell">
              <button
                type="button"
                role="switch"
                className={column.clearStatus ? 'switch on' : 'switch'}
                aria-checked={column.clearStatus}
                aria-label={`Limpar status em ${column.name}`}
                disabled={busy}
                onClick={() => onPatch(column.id, { clearStatus: !column.clearStatus })}
              >
                <span />
              </button>
            </span>
            <span className="cm-ov-split ellipsis" role="cell">
              <CompletedMove column={column} columns={columns} />
            </span>
          </div>
        );
      })}
    </div>
  );
}

function Muted({ children, title }: { children: ReactNode; title?: string }) {
  return (
    <span className="cm-ov-muted" title={title}>
      {children}
    </span>
  );
}

function Unavailable() {
  return <Muted title={UNAVAILABLE}>—</Muted>;
}

function CompletedMove({ column, columns }: { column: BoardColumn; columns: readonly BoardColumn[] }) {
  const move = completedMove(column);
  if (!move) return <Muted>—</Muted>;
  const name = move.targetColumnId === NEXT_COLUMN_TARGET ? 'Próxima' : moveTargetName(move, columns);
  return (
    <span className="ellipsis" title={automationSummary(move, columns)}>
      {name}
    </span>
  );
}

function ColumnAutomations({
  column,
  columns,
  busy,
  onChange,
}: {
  column: BoardColumn;
  columns: readonly BoardColumn[];
  busy: boolean;
  onChange: (automations: ColumnAutomation[]) => void;
}) {
  const [moveOpen, setMoveOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dragOrder, setDragOrder] = useState<string[] | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const draggingRef = useRef<string | null>(null);
  const orderRef = useRef<string[]>([]);
  const shiftRef = useRef(new Map<string, number>());
  const automations = column.automations ?? [];
  const editing = automations.find((item) => item.id === editingId) ?? null;
  const choices = columns.filter((item) => item.id !== column.id);
  const byId = new Map(automations.map((item) => [item.id, item]));
  const visible = (dragOrder ?? automations.map((item) => item.id)).flatMap((id) => {
    const item = byId.get(id);
    return item ? [item] : [];
  });

  useLayoutEffect(() => {
    slide(listRef.current?.querySelectorAll<HTMLElement>('[data-auto-id]'), shiftRef.current, 'y', 'data-auto-id');
  }, [dragOrder]);

  useEffect(() => {
    draggingRef.current = null;
    setDraggingId(null);
    setDragOrder(null);
  }, [column.id]);

  const finishDrag = () => {
    draggingRef.current = null;
    setDraggingId(null);
  };

  const commitOrder = (ids: readonly string[]) => {
    const current = automations.map((item) => item.id);
    shiftRef.current.clear();
    finishDrag();
    if (ids.length === 0 || ids.join('\n') === current.join('\n')) {
      setDragOrder(null);
      return;
    }
    const next = ids.flatMap((id) => {
      const item = byId.get(id);
      return item ? [item] : [];
    });
    if (next.length !== automations.length) {
      setDragOrder(null);
      return;
    }
    setDragOrder(null);
    onChange(next);
  };

  const moveWithPointer = (clientY: number) => {
    const draggedId = draggingRef.current;
    const root = listRef.current;
    if (!draggedId || !root) return;
    const ids = orderRef.current;
    const from = ids.indexOf(draggedId);
    if (from < 0) return;
    const nodes = new Map<string, HTMLElement>();
    root.querySelectorAll<HTMLElement>('[data-auto-id]').forEach((element) => {
      const id = element.getAttribute('data-auto-id');
      if (id) nodes.set(id, element);
    });
    const aboveId = ids[from - 1];
    const belowId = ids[from + 1];
    const below = belowId ? nodes.get(belowId) : undefined;
    const above = aboveId ? nodes.get(aboveId) : undefined;
    let direction: -1 | 1 | null = null;
    if (below && clientY > layoutCenter(below, root, 'y')) direction = 1;
    if (direction === null && above && clientY < layoutCenter(above, root, 'y')) direction = -1;
    if (direction === null) return;
    const next = shiftNeighbor(ids, draggedId, direction);
    if (!next) return;
    rememberEdges(root, '[data-auto-id]', 'data-auto-id', 'y', shiftRef.current);
    orderRef.current = next;
    setDragOrder([...next]);
  };

  const startDrag = (event: ReactPointerEvent<HTMLButtonElement>, automationId: string) => {
    if (event.button !== 0 || busy) return;
    event.preventDefault();
    const ids = automations.map((item) => item.id);
    draggingRef.current = automationId;
    orderRef.current = ids;
    shiftRef.current.clear();
    listRef.current?.querySelectorAll<HTMLElement>('[data-auto-id]').forEach((element) => {
      element.getAnimations().forEach((animation) => animation.cancel());
    });
    setDraggingId(automationId);
    setDragOrder(ids);
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const openMove = (id: string | null) => {
    setEditingId(id);
    setMoveOpen(true);
  };

  const saveAutomation = (draft: AutomationDraft) => {
    const next = editing
      ? automations.map((item) => (item.id === editing.id ? storedAutomation(draft, editing.id, editing.enabled) : item))
      : [...automations, storedAutomation(draft, crypto.randomUUID(), true)];
    onChange(next);
    setMoveOpen(false);
    setEditingId(null);
  };

  return (
    <div className="cm-auto-block">
      <div className="cm-auto-group" ref={listRef}>
        <button type="button" className={`cm-auto-add ${automations.length > 0 ? 'has-next' : ''}`} data-testid="add-automation" disabled={busy} onClick={() => openMove(null)}>
          <PlusIcon />
          Adicionar automação
        </button>
        {visible.map((item) => {
          const summary = automationSummary(item, columns);
          return (
            <div key={item.id} data-auto-id={item.id} className={`cm-auto-item ${item.enabled ? '' : 'is-off'} ${draggingId === item.id ? 'is-dragging' : ''}`} data-testid="automation-move-summary">
              <button
                type="button"
                className="board-col-grip"
                data-testid="automation-grip"
                aria-label="Reordenar automação"
                title="Arrastar para reordenar"
                disabled={busy}
                onPointerDown={(event) => startDrag(event, item.id)}
                onPointerMove={(event) => {
                  if (draggingRef.current === item.id) moveWithPointer(event.clientY);
                }}
                onPointerUp={(event) => {
                  if (draggingRef.current !== item.id) return;
                  if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
                  commitOrder(orderRef.current);
                }}
                onPointerCancel={() => {
                  if (draggingRef.current !== item.id) return;
                  shiftRef.current.clear();
                  setDragOrder(null);
                  finishDrag();
                }}
              >
                <GripIcon />
              </button>
              <span className="cm-auto-glyph">
                <ActionGlyph action={item.action} />
              </span>
              <span className="cm-auto-copy">
                <strong>{triggerLabel(item.trigger)}</strong>
                <em title={summary}>{summary}</em>
              </span>
              <span className="cm-auto-actions">
                <button type="button" className="cm-auto-icon" aria-label="Editar automação" disabled={busy} onClick={() => openMove(item.id)}>
                  <PencilIcon />
                </button>
                <button
                  type="button"
                  className="cm-auto-icon"
                  aria-label="Excluir automação"
                  disabled={busy}
                  onClick={() => onChange(automations.filter((current) => current.id !== item.id))}
                >
                  <TrashIcon />
                </button>
                <button
                  type="button"
                  role="switch"
                  className={item.enabled ? 'switch on' : 'switch'}
                  aria-checked={item.enabled}
                  aria-label="Habilitar automação"
                  disabled={busy}
                  onClick={() => onChange(automations.map((current) => (current.id === item.id ? { ...current, enabled: !current.enabled } : current)))}
                >
                  <span />
                </button>
              </span>
            </div>
          );
        })}
      </div>
      {moveOpen ? (
        <MoveColumnDialog
          key={editing?.id ?? 'new'}
          columns={choices}
          automation={editing}
          onClose={() => {
            setMoveOpen(false);
            setEditingId(null);
          }}
          onConfirm={saveAutomation}
        />
      ) : null}
    </div>
  );
}

function iconOption(icon: ColumnIcon, color: string): SplitOption {
  return { value: icon, label: COLUMN_ICON_LABEL[icon], icon, color };
}

type SplitOption = { value: string; label: string; icon?: ColumnIcon; color?: string; arrow?: boolean; glyph?: ReactNode };

function SplitOptionFace({ item }: { item: SplitOption }) {
  return (
    <span className="split-select-value">
      {item.glyph ? (
        <span className="cm-auto-glyph">{item.glyph}</span>
      ) : item.icon ? (
        <span className="split-select-mark" style={item.color ? { color: item.color } : undefined}>
          <ColumnGlyph name={item.icon} />
        </span>
      ) : item.arrow ? (
        <span className="split-select-mark split-select-arrow">
          <ArrowRightIcon />
        </span>
      ) : null}
      <span>{item.label}</span>
    </span>
  );
}

function SplitSelect({
  label,
  testId,
  value,
  first,
  options,
  separated = true,
  onChange,
}: {
  label: string;
  testId: string;
  value: string;
  first: SplitOption;
  options: readonly SplitOption[];
  separated?: boolean;
  onChange: (value: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLUListElement>(null);
  const [box, setBox] = useState<{ top: number; left: number; width: number; maxHeight: number } | null>(null);
  const selected = value === first.value ? first : (options.find((item) => item.value === value) ?? first);
  useLayoutEffect(() => {
    if (!open) {
      setBox(null);
      return;
    }
    const button = buttonRef.current;
    if (!button) return;
    const anchor = button.getBoundingClientRect();
    const gap = 4;
    const margin = 8;
    const top = anchor.bottom + gap;
    const maxHeight = Math.min(240, Math.max(80, window.innerHeight - top - margin));
    setBox({ top, left: anchor.left, width: anchor.width, maxHeight });
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const close = () => setOpen(false);
    const onPointer = (event: MouseEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (buttonRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      close();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      event.preventDefault();
      close();
    };
    document.addEventListener('mousedown', onPointer);
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('mousedown', onPointer);
      document.removeEventListener('keydown', onKey, true);
    };
  }, [open]);
  const choose = (next: string) => {
    onChange(next);
    setOpen(false);
  };
  return (
    <div className="split-select">
      <button
        ref={buttonRef}
        type="button"
        className="split-select-button"
        aria-label={label}
        aria-haspopup="listbox"
        aria-expanded={open}
        data-testid={testId}
        onClick={() => setOpen((current) => !current)}
      >
        <SplitOptionFace item={selected} />
        <ChevronIcon />
      </button>
      {open
        ? createPortal(
            <ul
              ref={menuRef}
              className="split-select-menu"
              role="listbox"
              aria-label={label}
              style={{
                top: box?.top ?? 0,
                left: box?.left ?? 0,
                width: box?.width ?? undefined,
                maxHeight: box?.maxHeight,
                visibility: box ? 'visible' : 'hidden',
              }}
              onMouseDown={(event) => event.stopPropagation()}
            >
              {separated ? (
                <li role="none">
                  <button type="button" role="option" aria-selected={value === first.value} onClick={() => choose(first.value)}>
                    <SplitOptionFace item={first} />
                  </button>
                </li>
              ) : null}
              {separated ? <li className="split-select-sep" role="separator" /> : null}
              {(separated ? options : [first, ...options]).map((item) => (
                <li key={item.value} role="none">
                  <button type="button" role="option" aria-selected={value === item.value} onClick={() => choose(item.value)}>
                    <SplitOptionFace item={item} />
                  </button>
                </li>
              ))}
            </ul>,
            document.body,
          )
        : null}
    </div>
  );
}

function triggerLabel(trigger: ColumnAutomation['trigger']): string {
  return AUTOMATION_TRIGGERS.find((item) => item.id === trigger)?.label ?? 'Automação';
}

function MoveColumnDialog({
  columns,
  automation,
  onClose,
  onConfirm,
}: {
  columns: readonly BoardColumn[];
  automation: ColumnAutomation | null;
  onClose: () => void;
  onConfirm: (draft: AutomationDraft) => void;
}) {
  const knownTarget = !automation || automation.targetColumnId === NEXT_COLUMN_TARGET || columns.some((item) => item.id === automation.targetColumnId);
  const [trigger, setTrigger] = useState<ColumnAutomation['trigger']>(automation?.trigger ?? 'task_entered');
  const [status, setStatus] = useState<ColumnAutomationMatch>(automation?.status ?? ANY_AUTOMATION_STATUS);
  const [action, setAction] = useState<ColumnAutomation['action']>(automation?.action ?? 'send_agent_message');
  const [message, setMessage] = useState(automation?.message ?? '');
  const [noticeTitle, setNoticeTitle] = useState(automation?.title ?? '');
  const [noticeBody, setNoticeBody] = useState(automation?.body ?? '');
  const messageRef = useRef<HTMLTextAreaElement>(null);
  const titleRef = useRef<HTMLInputElement>(null);
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  const [targetId, setTargetId] = useState(knownTarget && automation ? automation.targetColumnId : NEXT_COLUMN_TARGET);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);
  const ready =
    action === 'execute_task'
      ? true
      : action === 'send_agent_message'
        ? message.trim().length > 0
        : action === 'desktop_notification'
          ? noticeTitle.trim().length > 0 && noticeBody.trim().length > 0
          : Boolean(targetId);
  return createPortal(
    <div
      className="confirm-backdrop automation-backdrop"
      data-testid="automation-dialog"
      onMouseDown={(event) => {
        event.stopPropagation();
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <form
        className="form-dialog automation-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="automation-title"
        onMouseDown={(event) => event.stopPropagation()}
        onSubmit={(event) => {
          event.preventDefault();
          event.stopPropagation();
          if (!ready) return;
          onConfirm({
            trigger,
            statusEnabled: status !== ANY_AUTOMATION_STATUS,
            status,
            action,
            message: message.trim(),
            title: noticeTitle.trim(),
            body: noticeBody.trim(),
            targetColumnId: targetId,
          });
        }}
      >
        <header className="form-dialog-head">
          <h2 id="automation-title">{automation ? 'Editar automação' : 'Adicionar automação'}</h2>
          <button type="button" className="confirm-close" aria-label="Fechar" onClick={onClose}>
            <CloseIcon />
          </button>
        </header>
        <div className="form-dialog-body stack">
          <section className="cm-card cm-auto-panel">
            <header className="cm-auto-panel-head">
              <span className="cm-auto-panel-icon" aria-hidden="true">
                <TriggerIcon />
              </span>
              <div>
                <h3>Trigger</h3>
                <p>O que inicia a automação.</p>
              </div>
            </header>
            <div className="cm-trigger-bar" role="radiogroup" aria-label="Trigger">
              {AUTOMATION_TRIGGERS.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  role="radio"
                  aria-checked={trigger === item.id}
                  className={trigger === item.id ? 'selected' : ''}
                  data-testid={`automation-trigger-${item.id}`}
                  onClick={() => setTrigger(item.id)}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </section>
          <section className="cm-card cm-auto-panel" data-testid="automation-status-panel">
            <header className="cm-auto-panel-head">
              <span className="cm-auto-panel-icon" aria-hidden="true">
                <StatusIcon />
              </span>
              <div>
                <h3>Status</h3>
                <p>Só executa quando a tarefa chega nesse status.</p>
              </div>
            </header>
            <SplitSelect
              label="Status"
              testId="automation-status"
              value={status}
              first={{ value: ANY_AUTOMATION_STATUS, label: 'Qualquer status' }}
              options={COLUMN_AUTOMATION_STATUSES.map((item) => ({ value: item, label: AUTOMATION_STATUS_LABEL[item] }))}
              onChange={(value) => setStatus(value as ColumnAutomationMatch)}
            />
          </section>
          <section className="cm-card cm-auto-panel" data-testid="automation-settings">
            <header className="cm-auto-panel-head">
              <span className="cm-auto-panel-icon" aria-hidden="true">
                <ActionIcon />
              </span>
              <div>
                <h3>Ação</h3>
                <p>O que a automação faz.</p>
              </div>
            </header>
            <div className="stack">
              <Field label="Tipo">
                <SplitSelect
                  label="Tipo"
                  testId="automation-action"
                  value={action}
                  separated={false}
                  first={actionOption(AUTOMATION_ACTIONS[0])}
                  options={AUTOMATION_ACTIONS.slice(1).map(actionOption)}
                  onChange={(value) => setAction(value as ColumnAutomation['action'])}
                />
              </Field>
              {action === 'send_agent_message' ? (
                <Field label="Mensagem" required>
                  <textarea ref={messageRef} rows={4} value={message} data-testid="automation-message" onChange={(event) => setMessage(event.target.value)} />
                  <TemplateVariableButton inputRef={messageRef} value={message} onChange={setMessage} />
                </Field>
              ) : null}
              {action === 'desktop_notification' ? (
                <>
                  <Field label="Título" required>
                    <input ref={titleRef} value={noticeTitle} data-testid="automation-notice-title" onChange={(event) => setNoticeTitle(event.target.value)} />
                    <TemplateVariableButton inputRef={titleRef} value={noticeTitle} onChange={setNoticeTitle} />
                  </Field>
                  <Field label="Conteúdo" required>
                    <textarea ref={bodyRef} rows={3} value={noticeBody} data-testid="automation-notice-body" onChange={(event) => setNoticeBody(event.target.value)} />
                    <TemplateVariableButton inputRef={bodyRef} value={noticeBody} onChange={setNoticeBody} />
                  </Field>
                </>
              ) : null}
              {action === 'move_to_column' ? (
                <Field label="Coluna" required hint="Próxima coluna é a que vem depois desta no quadro.">
                  <SplitSelect
                    label="Coluna de destino"
                    testId="automation-target"
                    value={targetId}
                    first={{ value: NEXT_COLUMN_TARGET, label: 'Próxima coluna', arrow: true }}
                    options={columns.map((item) => ({ value: item.id, label: item.name, icon: item.icon, color: item.color }))}
                    onChange={setTargetId}
                  />
                </Field>
              ) : null}
            </div>
          </section>
        </div>
        <footer className="form-dialog-actions">
          <Button type="button" onClick={onClose}>
            Cancelar
          </Button>
          <Button variant="primary" type="submit" disabled={!ready}>
            Salvar
          </Button>
        </footer>
      </form>
    </div>,
    document.body,
  );
}

function TemplateVariableButton({
  inputRef,
  value,
  onChange,
}: {
  inputRef: { current: HTMLInputElement | HTMLTextAreaElement | null };
  value: string;
  onChange: (value: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLUListElement>(null);
  const [box, setBox] = useState<{ top: number; left: number; maxHeight: number } | null>(null);
  useLayoutEffect(() => {
    if (!open) {
      setBox(null);
      return;
    }
    const button = buttonRef.current;
    if (!button) return;
    const anchor = button.getBoundingClientRect();
    const gap = 4;
    const margin = 8;
    const below = window.innerHeight - anchor.bottom - gap - margin;
    const above = anchor.top - gap - margin;
    const openUp = below < 180 && above > below;
    const maxHeight = Math.min(280, Math.max(80, openUp ? above : below));
    setBox({ top: openUp ? Math.max(margin, anchor.top - gap - maxHeight) : anchor.bottom + gap, left: anchor.left, maxHeight });
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const close = () => setOpen(false);
    const onPointer = (event: MouseEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (buttonRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      close();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      event.preventDefault();
      close();
    };
    document.addEventListener('mousedown', onPointer);
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('mousedown', onPointer);
      document.removeEventListener('keydown', onKey, true);
    };
  }, [open]);
  const insert = (name: AutomationTemplateName) => {
    const field = inputRef.current;
    const start = field?.selectionStart ?? value.length;
    const end = field?.selectionEnd ?? start;
    const next = insertAutomationTemplate(value, start, end, name);
    onChange(next.value);
    setOpen(false);
    requestAnimationFrame(() => {
      const node = inputRef.current;
      if (!node) return;
      node.focus();
      node.setSelectionRange(next.caret, next.caret);
    });
  };
  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className="template-var"
        aria-haspopup="listbox"
        aria-expanded={open}
        data-testid="template-variable"
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => setOpen((current) => !current)}
      >
        <PlusIcon />
        Variável de modelo
      </button>
      {open
        ? createPortal(
            <ul
              ref={menuRef}
              className="template-var-menu"
              role="listbox"
              aria-label="Variáveis de modelo"
              style={{ top: box?.top ?? 0, left: box?.left ?? 0, maxHeight: box?.maxHeight, visibility: box ? 'visible' : 'hidden' }}
              onMouseDown={(event) => event.stopPropagation()}
            >
              {AUTOMATION_TEMPLATE_VARIABLES.map((item) => (
                <li key={item.name} role="none">
                  <button type="button" role="option" data-testid={`template-variable-${item.name}`} onMouseDown={(event) => event.preventDefault()} onClick={() => insert(item.name)}>
                    <span className="template-var-token">{`{{${item.name}}}`}</span>
                    <span className="template-var-hint">{item.label}</span>
                  </button>
                </li>
              ))}
            </ul>,
            document.body,
          )
        : null}
    </>
  );
}

function ColumnsTitleIcon() {
  return (
    <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
      <rect x="1.6" y="2.2" width="3.4" height="11.6" rx="0.8" fill="none" stroke="currentColor" strokeWidth="1.3" />
      <rect x="6.3" y="2.2" width="3.4" height="11.6" rx="0.8" fill="none" stroke="currentColor" strokeWidth="1.3" />
      <rect x="11" y="2.2" width="3.4" height="11.6" rx="0.8" fill="none" stroke="currentColor" strokeWidth="1.3" />
    </svg>
  );
}

function OverviewIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <rect x="2.2" y="2.2" width="4.6" height="4.6" rx="1" fill="none" stroke="currentColor" strokeWidth="1.3" />
      <rect x="9.2" y="2.2" width="4.6" height="4.6" rx="1" fill="none" stroke="currentColor" strokeWidth="1.3" />
      <rect x="2.2" y="9.2" width="4.6" height="4.6" rx="1" fill="none" stroke="currentColor" strokeWidth="1.3" />
      <rect x="9.2" y="9.2" width="4.6" height="4.6" rx="1" fill="none" stroke="currentColor" strokeWidth="1.3" />
    </svg>
  );
}

function CloseIcon() {
  return (
    <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
      <path d="M4.5 4.5 11.5 11.5M11.5 4.5 4.5 11.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}

function TrashIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path d="M3.2 4.4h9.6M6.2 4.3V3.2h3.6v1.1M4.4 4.4l.6 8.2h6l.6-8.2" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function PlusIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path d="M8 3.2v9.6M3.2 8h9.6" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  );
}

function PencilIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path d="M9.2 3.1 12.9 6.8 6.1 13.6 2.2 13.9 2.5 10 9.2 3.1z" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
      <path d="M8.2 4.1 11.9 7.8" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
    </svg>
  );
}

function TriggerIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path d="M8.8 1.6 4.2 8.8h3.1L6.8 14.4 12 6.8H8.7L8.8 1.6z" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
    </svg>
  );
}

function StatusIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path d="M2.4 3.2h11.2L9.4 8.2v4.2l-2.6 1.2V8.2L2.4 3.2z" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
    </svg>
  );
}

function ActionIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path d="M2.6 8h8.2M8.4 4.8 11.6 8 8.4 11.2" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M13.2 3.4v9.2" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  );
}

function MessageIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path d="M3 3.2h10a1 1 0 0 1 1 1v6.2a1 1 0 0 1-1 1H6.2L3 13.6V4.2a1 1 0 0 1 1-1z" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
    </svg>
  );
}

function BellIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path d="M8 2.2a3.6 3.6 0 0 0-3.6 3.6v2.1L3.2 9.6v1h9.6v-1L11.6 7.9V5.8A3.6 3.6 0 0 0 8 2.2z" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
      <path d="M6.7 11.4a1.3 1.3 0 0 0 2.6 0" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
    </svg>
  );
}

function ArrowRightIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path d="M2.6 8h9.4M8.4 4.4 12.2 8 8.4 11.6" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function MoveIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path d="M2.4 8h7.2M7.2 4.8 10.4 8 7.2 11.2" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M12.4 3.4v9.2" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  );
}

function ChevronIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path d="M6 4.2 10 8 6 11.8" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function actionOption(item: (typeof AUTOMATION_ACTIONS)[number]): SplitOption {
  return { value: item.id, label: item.label, glyph: <ActionGlyph action={item.id} /> };
}

function ActionGlyph({ action }: { action: ColumnAutomation['action'] }) {
  if (action === 'move_to_column') return <MoveIcon />;
  if (action === 'desktop_notification') return <BellIcon />;
  if (action === 'execute_task') return <PlayIcon />;
  return <MessageIcon />;
}

function PlayIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path d="M5.2 3.4v9.2L12.4 8 5.2 3.4z" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
    </svg>
  );
}

function StatusClearIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path d="M3.2 8.2 6.1 11 12.8 4.4" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M3.4 13.2h9.2" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  );
}

function ConversationIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path d="M3 3.4h10v7.2H6.2L3.4 12.8V3.4z" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
    </svg>
  );
}

function AutomationIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path d="M8 2.2v2.1M8 11.7v2.1M2.2 8h2.1M11.7 8h2.1M4 4l1.5 1.5M10.5 10.5 12 12M12 4 10.5 5.5M5.5 10.5 4 12" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
      <circle cx="8" cy="8" r="2.1" fill="none" stroke="currentColor" strokeWidth="1.3" />
    </svg>
  );
}
