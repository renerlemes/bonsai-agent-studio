import { Fragment, useEffect, useLayoutEffect, useRef, useState, type ButtonHTMLAttributes, type InputHTMLAttributes, type MouseEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { NodeStatus, RunStatus } from '@bonsai-agent-studio/contracts';
import type { TaskActivity } from './running-tasks';
import { ApprovalIcon, ChevronIcon, CloseIcon, DotsIcon, ErrorIcon, EyeClosedIcon, EyeOpenIcon, ImportIcon, PlusIcon, RunningIcon, SuccessIcon } from './icons';

export { AzureDevOpsIcon, ChevronIcon, CloseIcon, ExportIcon, EyeIcon, HouseIcon, ImportIcon, PencilIcon, PlusIcon, TrashIcon } from './icons';

const EMPTY_OPTION = '';
const LOADING_OPTION = 'Carregando…';

export type MenuSelectOption = {
  id: string;
  label: string;
  description?: string;
  /** Título da categoria. Opções com o mesmo texto ficam no mesmo grupo. */
  group?: string;
  /** Texto do botão depois de fechar. A lista aberta continua com `label`. */
  closedLabel?: string;
  disabled?: boolean;
  icon?: ReactNode;
  separatorBefore?: boolean;
  title?: string;
};

type MenuSelectBase = {
  label: string;
  options: readonly MenuSelectOption[];
  disabled?: boolean;
  loading?: boolean;
  placeholder?: string;
  className?: string;
  testId?: string;
  searchable?: boolean;
  /** Quando falso, o valor escolhido não pode ser apagado. */
  clearable?: boolean;
  /** Disparado ao abrir a lista, antes das opções precisarem estar carregadas. */
  onOpen?: () => void;
};

type MenuSelectSingle = MenuSelectBase & {
  multiple?: false;
  value: string;
  onChange(id: string): void;
};

type MenuSelectMany = MenuSelectBase & {
  multiple: true;
  value: readonly string[];
  onChange(ids: string[]): void;
};

export function MenuOptionList({
  options,
  optionRole = 'option',
  selected,
  onPick,
  onItemMouseDown,
}: {
  options: readonly MenuSelectOption[];
  optionRole?: 'option' | 'menuitem';
  selected?(id: string): boolean;
  onPick(id: string): void;
  onItemMouseDown?(event: MouseEvent<HTMLButtonElement>): void;
}) {
  return options.map((option, index) => (
    <Fragment key={option.id}>
      {option.separatorBefore ? <li className="menu-select-sep" role="separator" /> : null}
      {option.group && options.findIndex((item) => item.group === option.group) === index ? (
        <li className="workspace-corner-label" role="presentation">
          {option.group}
        </li>
      ) : null}
      <li>
        <button
          type="button"
          role={optionRole}
          className={option.group ? 'is-grouped' : undefined}
          aria-selected={optionRole === 'option' ? Boolean(selected?.(option.id)) : undefined}
          disabled={option.disabled}
          title={option.title}
          onMouseDown={onItemMouseDown}
          onClick={() => {
            if (option.disabled) return;
            onPick(option.id);
          }}
        >
          {option.icon ? <span className="menu-select-mark">{option.icon}</span> : null}
          {option.description ? (
            <span className="menu-select-copy">
              <span>{option.label}</span>
              <span className="menu-select-desc">{option.description}</span>
            </span>
          ) : (
            <span>{option.label}</span>
          )}
        </button>
      </li>
    </Fragment>
  ));
}

/** Largura do texto das opções. O botão do chat é só o rótulo e não serve de medida. */
function menuContentWidth(menu: HTMLElement): number {
  const probe = document.createElement('span');
  probe.style.cssText = 'position:fixed;left:0;top:0;visibility:hidden;white-space:nowrap;pointer-events:none;';
  document.body.appendChild(probe);
  let widest = 0;
  const consider = (text: string, source: HTMLElement, extra: number) => {
    const style = getComputedStyle(source);
    probe.style.fontFamily = style.fontFamily;
    probe.style.fontSize = style.fontSize;
    probe.style.fontWeight = style.fontWeight;
    probe.style.fontStyle = style.fontStyle;
    probe.style.letterSpacing = style.letterSpacing;
    probe.textContent = text;
    widest = Math.max(widest, probe.offsetWidth + extra);
  };
  for (const label of menu.querySelectorAll<HTMLElement>('.workspace-corner-label')) {
    const style = getComputedStyle(label);
    consider(label.textContent ?? '', label, parseFloat(style.paddingLeft) + parseFloat(style.paddingRight));
  }
  for (const button of menu.querySelectorAll<HTMLElement>('button')) {
    const style = getComputedStyle(button);
    const mark = button.querySelector<HTMLElement>('.menu-select-mark');
    const icon = mark ? mark.getBoundingClientRect().width + 8 : 0;
    const extra = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight) + icon;
    for (const span of button.querySelectorAll<HTMLElement>(':scope > span:not(.menu-select-mark)')) {
      if (span.classList.contains('menu-select-copy')) {
        for (const line of span.querySelectorAll<HTMLElement>(':scope > span')) consider(line.textContent ?? '', line, extra);
      } else consider(span.textContent ?? '', span, extra);
    }
  }
  probe.remove();
  const menuStyle = getComputedStyle(menu);
  const chrome = parseFloat(menuStyle.paddingLeft) + parseFloat(menuStyle.paddingRight) + parseFloat(menuStyle.borderLeftWidth) + parseFloat(menuStyle.borderRightWidth);
  return Math.ceil(widest + chrome + 2);
}

/** Lista no visual do menu de configurações. Busca, vários valores e ícone ficam nas telas que já usam isso. */
export function MenuSelect(props: MenuSelectSingle | MenuSelectMany) {
  const { label, options, disabled = false, loading = false, className, testId, searchable = false, clearable = true, onOpen } = props;
  const multiple = props.multiple === true;
  const placeholder = props.placeholder ?? (multiple ? 'Todos' : '');
  const blocked = disabled || loading;
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [query, setQuery] = useState('');
  const [box, setBox] = useState<{ top: number; left: number; width: number; maxHeight: number } | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLUListElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const openedWhileLoading = useRef(false);
  const ignoreOpen = useRef(false);
  const singleValue = multiple ? '' : props.value;
  const manyValue = multiple ? props.value : [];
  const selected = multiple ? undefined : options.find((option) => option.id === singleValue);
  const emptyLabel = options.length === 0 && !disabled ? EMPTY_OPTION : placeholder;
  const closedLabel = loading ? LOADING_OPTION : (selected?.closedLabel ?? selected?.label ?? emptyLabel);

  useEffect(() => {
    if (!searchable || editing) return;
    setQuery(selected?.label ?? '');
  }, [editing, searchable, selected?.label]);

  useEffect(() => {
    if (!searchable || multiple) return;
    if (loading) {
      openedWhileLoading.current = open;
      return;
    }
    if (!openedWhileLoading.current) return;
    openedWhileLoading.current = false;
    if (!open) return;
    const active = document.activeElement;
    if (active instanceof HTMLElement && active !== document.body && !rootRef.current?.contains(active)) return;
    inputRef.current?.focus();
  }, [loading, open, searchable, multiple]);

  const place = () => {
    const anchor = rootRef.current?.querySelector<HTMLElement>('input, .menu-select-button, .status-multi-control') ?? rootRef.current;
    const rect = anchor?.getBoundingClientRect();
    if (!rect || rect.width === 0) return;
    const gap = 4;
    const margin = 8;
    const spaceBelow = window.innerHeight - rect.bottom - gap - margin;
    const spaceAbove = rect.top - gap - margin;
    const menu = menuRef.current;
    const row = options.some((option) => option.description) ? 48 : 34;
    const groups = new Set(options.map((option) => option.group).filter((group) => group)).size;
    const needed = menu?.scrollHeight ?? Math.max(36, options.length * row + 12 + groups * 26);
    const neededHeight = Math.min(needed, 240);
    // Para cima só quando a lista não cabe abaixo, como o chat no fim da janela.
    const openUp = spaceBelow < neededHeight && spaceAbove > spaceBelow;
    const maxHeight = Math.min(240, Math.max(80, openUp ? spaceAbove : spaceBelow));
    const height = Math.min(needed, maxHeight);
    const top = openUp ? Math.max(margin, rect.top - gap - height) : rect.bottom + gap;
    const content = menu ? menuContentWidth(menu) : Math.max(rect.width, 220);
    const scrolls = menu ? menu.scrollHeight > maxHeight + 1 : needed > maxHeight;
    const width = Math.round(Math.min(Math.max(rect.width, content + (scrolls ? 12 : 0)), window.innerWidth - margin * 2));
    let left = rect.left;
    const overflowRight = left + width - (window.innerWidth - margin);
    if (overflowRight > 0) left = Math.max(margin, left - overflowRight);
    left = Math.round(left);
    setBox((current) => {
      if (current && current.top === top && current.left === left && current.width === width && current.maxHeight === maxHeight) return current;
      return { top, left, width, maxHeight };
    });
  };

  useLayoutEffect(() => {
    if (!open) return;
    place();
    const menu = menuRef.current;
    const current = menu?.querySelector<HTMLElement>('[aria-selected="true"]');
    const item = current?.closest('li');
    if (menu && item) menu.scrollTop = Math.max(0, item.offsetTop - menu.clientHeight / 2 + item.clientHeight / 2);
  }, [open, options, singleValue, box]);

  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent) => {
      const target = event.target as Node;
      if (rootRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setOpen(false);
      setEditing(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      event.preventDefault();
      setOpen(false);
      setEditing(false);
    };
    document.addEventListener('mousedown', close, true);
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', place);
    return () => {
      document.removeEventListener('mousedown', close, true);
      document.removeEventListener('keydown', onKey, true);
      window.removeEventListener('resize', place);
    };
  }, [open]);

  const needle = searchable && editing ? query.trim().toLocaleLowerCase('pt-BR') : '';
  const visible = options.filter((option) => option.label.toLocaleLowerCase('pt-BR').includes(needle));
  const chooseOne = (id: string) => {
    if (props.multiple) return;
    props.onChange(id);
    setQuery(options.find((option) => option.id === id)?.label ?? '');
    setEditing(false);
    setOpen(false);
    inputRef.current?.blur();
  };
  const toggleMany = (id: string) => {
    if (!props.multiple) return;
    const next = manyValue.includes(id) ? manyValue.filter((item) => item !== id) : [...manyValue, id];
    props.onChange(next);
    setOpen(false);
  };
  const openList = () => {
    if (!open) onOpen?.();
    setOpen(true);
  };
  const canClear = clearable && !blocked && (multiple ? manyValue.length > 0 : Boolean(selected && selected.id !== ''));
  const clearValue = () => {
    setOpen(false);
    setEditing(false);
    setQuery('');
    if (props.multiple) props.onChange([]);
    else props.onChange('');
  };
  const clearButton = canClear ? (
    <button
      type="button"
      className="menu-select-clear"
      aria-label={`Limpar ${label}`}
      onMouseDown={(event) => {
        event.preventDefault();
        event.stopPropagation();
      }}
      onClick={(event) => {
        event.stopPropagation();
        clearValue();
      }}
    >
      <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
        <path fill="currentColor" d="M4.22 4.22a.75.75 0 0 1 1.06 0L8 6.94l2.72-2.72a.75.75 0 1 1 1.06 1.06L9.06 8l2.72 2.72a.75.75 0 1 1-1.06 1.06L8 9.06l-2.72 2.72a.75.75 0 0 1-1.06-1.06L6.94 8 4.22 5.28a.75.75 0 0 1 0-1.06z" />
      </svg>
    </button>
  ) : null;
  const loadingMark = loading ? (
    <span className="menu-select-clear is-loading" aria-hidden="true">
      <svg viewBox="0 0 16 16">
        <circle cx="8" cy="8" r="5.5" fill="none" stroke="currentColor" strokeWidth="1.7" opacity="0.28" />
        <path d="M8 2.5a5.5 5.5 0 0 1 5.5 5.5" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
      </svg>
    </span>
  ) : null;

  const menu =
    open && !blocked && box
      ? createPortal(
          <ul
            ref={menuRef}
            className="workspace-corner-menu menu-select-menu"
            role="listbox"
            aria-label={label}
            aria-multiselectable={multiple || undefined}
            style={{ top: box.top, left: box.left, width: box.width, minWidth: box.width, maxWidth: box.width, maxHeight: box.maxHeight }}
            onMouseDown={(event) => event.stopPropagation()}
          >
            {visible.length === 0 ? (
              <li>
                <button type="button" disabled>
                  <span>{EMPTY_OPTION}</span>
                </button>
              </li>
            ) : (
              <MenuOptionList
                options={visible}
                selected={(id) => (multiple ? manyValue.includes(id) : id === singleValue)}
                onItemMouseDown={(event) => {
                  if (searchable) event.preventDefault();
                }}
                onPick={(id) => {
                  if (multiple) toggleMany(id);
                  else chooseOne(id);
                }}
              />
            )}
          </ul>,
          document.body,
        )
      : null;

  if (searchable && !multiple) {
    return (
      <div className={`menu-select menu-select-search${className ? ` ${className}` : ''}`} ref={rootRef}>
        <input
          ref={inputRef}
          role="combobox"
          aria-label={label}
          aria-expanded={open}
          aria-busy={loading}
          data-testid={testId}
          disabled={blocked}
          value={loading ? '' : query}
          placeholder={loading ? LOADING_OPTION : emptyLabel}
          onMouseDown={(event) => {
            if (!open) return;
            event.preventDefault();
            ignoreOpen.current = true;
            setOpen(false);
            setEditing(false);
          }}
          onClick={() => {
            if (ignoreOpen.current) {
              ignoreOpen.current = false;
              return;
            }
            openList();
          }}
          onFocus={(event) => {
            if (ignoreOpen.current) return;
            openList();
            setEditing(false);
            event.currentTarget.select();
          }}
          onChange={(event) => {
            setQuery(event.target.value);
            setEditing(true);
            openList();
            if (!event.target.value.trim() && !props.multiple) props.onChange('');
          }}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.stopPropagation();
              setOpen(false);
              setEditing(false);
            }
          }}
        />
        {!blocked && (singleValue || query.trim()) ? (
          <button
            type="button"
            className="menu-select-clear"
            aria-label={`Limpar ${label}`}
            onMouseDown={(event) => {
              event.preventDefault();
              setQuery('');
              setEditing(false);
              setOpen(false);
              if (!props.multiple) props.onChange('');
            }}
          >
            <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
              <path fill="currentColor" d="M4.22 4.22a.75.75 0 0 1 1.06 0L8 6.94l2.72-2.72a.75.75 0 1 1 1.06 1.06L9.06 8l2.72 2.72a.75.75 0 1 1-1.06 1.06L8 9.06l-2.72 2.72a.75.75 0 0 1-1.06-1.06L6.94 8 4.22 5.28a.75.75 0 0 1 0-1.06z" />
            </svg>
          </button>
        ) : null}
        {loadingMark}
        {loading || (!blocked && (singleValue || query.trim())) ? null : (
          <span className="menu-select-chevron" aria-hidden="true">
            <ChevronIcon />
          </span>
        )}
        {menu}
      </div>
    );
  }

  if (multiple) {
    return (
      <div className={`menu-select status-multi${blocked ? ' is-disabled' : ''}${className ? ` ${className}` : ''}`} ref={rootRef}>
        <div
          className="status-multi-control"
          role="combobox"
          aria-label={label}
          aria-expanded={open}
          aria-disabled={blocked}
          data-testid={testId}
          tabIndex={blocked ? -1 : 0}
          onClick={() => {
            if (blocked) return;
            if (open) setOpen(false);
            else openList();
          }}
          onKeyDown={(event) => {
            if (blocked) return;
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault();
              setOpen((current) => !current);
            }
          }}
        >
          {manyValue.length === 0 ? <span className="muted">{loading ? LOADING_OPTION : emptyLabel}</span> : null}
          {manyValue.map((id) => (
            <span key={id} className="status-badge">
              <span>{options.find((option) => option.id === id)?.label ?? id}</span>
              <button
                type="button"
                aria-label={`Remover ${id}`}
                disabled={blocked}
                onMouseDown={(event) => event.stopPropagation()}
                onClick={(event) => {
                  event.stopPropagation();
                  props.onChange(manyValue.filter((item) => item !== id));
                }}
              >
                <CloseIcon />
              </button>
            </span>
          ))}
          {loading || canClear ? null : <ChevronIcon />}
        </div>
        {loadingMark}
        {clearButton}
        {menu}
      </div>
    );
  }

  return (
    <div className={`menu-select${className ? ` ${className}` : ''}`} ref={rootRef}>
      <button
        type="button"
        className={canClear || loading ? 'menu-select-button has-clear' : 'menu-select-button'}
        aria-label={label}
        aria-haspopup="listbox"
        aria-expanded={open}
        data-testid={testId}
        disabled={blocked}
        onClick={() => (open ? setOpen(false) : openList())}
      >
        <span className="menu-select-value">
          {selected?.icon ? <span className="menu-select-mark">{selected.icon}</span> : null}
          <span>{closedLabel}</span>
        </span>
        {loading || canClear ? null : <ChevronIcon />}
      </button>
      {loadingMark}
      {clearButton}
      {menu}
    </div>
  );
}

export function SplitCapsule({
  label,
  menuLabel,
  menuOpen = false,
  onClick,
  onMenu,
  children,
}: {
  label: string;
  menuLabel: string;
  menuOpen?: boolean;
  onClick(): void;
  onMenu(): void;
  children: ReactNode;
}) {
  return (
    <div className="theme-segment theme-segment-icons theme-segment-split">
      <button type="button" className="split-main" aria-label={label} title={label} onClick={onClick}>
        {children}
      </button>
      <span className="split-rule" aria-hidden="true" />
      <button type="button" className="split-more" aria-label={menuLabel} title={menuLabel} aria-haspopup="menu" aria-expanded={menuOpen} onClick={onMenu}>
        <DotsIcon />
      </button>
    </div>
  );
}

export function CapsuleButton({
  label,
  tone,
  children,
  className,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { label: string; tone?: 'danger'; children: ReactNode }) {
  return (
    <div className={`theme-segment theme-segment-icons${tone === 'danger' ? ' danger-capsule' : ''}${className ? ` ${className}` : ''}`}>
      <button type="button" aria-label={label} title={rest.title ?? label} {...rest}>
        {children}
      </button>
    </div>
  );
}

export function PageHeader({ title, subtitle, actions, count }: { title: string; subtitle?: ReactNode; actions?: ReactNode; count?: number }) {
  return (
    <header className="page-header">
      <div>
        <div className="page-title-row">
          <h1 data-testid="page-title">{title}</h1>
          {count === undefined ? null : <Badge>{count}</Badge>}
        </div>
        {subtitle ? <p className="muted">{subtitle}</p> : null}
      </div>
      {actions ? <div className="row gap">{actions}</div> : null}
    </header>
  );
}

type Variant = 'primary' | 'secondary' | 'danger' | 'ghost';
export function Button({ variant = 'secondary', className, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant }) {
  return <button type="button" className={`btn btn-${variant} ${className ?? ''}`} {...rest} />;
}

export function AddCapsule({
  disabled,
  onClick,
  label = 'Adicionar',
  importItems,
  importLabel = 'Importar',
  onImport,
}: {
  disabled?: boolean;
  onClick(): void;
  label?: string;
  importItems?: MenuSelectOption[];
  importLabel?: string;
  onImport?(id: string): void;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const canImport = importItems !== undefined;

  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent) => {
      if (rootRef.current?.contains(event.target as Node)) return;
      setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <>
      {canImport ? (
        <div className="add-capsule" ref={rootRef}>
          <CapsuleButton
            label={importLabel}
            aria-haspopup="menu"
            aria-expanded={open}
            disabled={disabled}
            onClick={() => setOpen((current) => !current)}
          >
            <ImportIcon />
          </CapsuleButton>
          {open ? (
            <ul className="workspace-corner-menu menu-select-menu" role="menu" aria-label={importLabel}>
              {importItems.length === 0 ? (
                <li>
                  <button type="button" disabled>
                    <span>{EMPTY_OPTION}</span>
                  </button>
                </li>
              ) : (
                <MenuOptionList
                  options={importItems}
                  optionRole="menuitem"
                  onPick={(id) => {
                    setOpen(false);
                    onImport?.(id);
                  }}
                />
              )}
            </ul>
          ) : null}
        </div>
      ) : null}
      <CapsuleButton label={label} disabled={disabled} onClick={onClick}>
        <PlusIcon />
      </CapsuleButton>
    </>
  );
}

export function PasswordInput({ disabled, ...props }: Omit<InputHTMLAttributes<HTMLInputElement>, 'type'>) {
  const [visible, setVisible] = useState(false);
  return (
    <div className="password-field">
      <input {...props} type={visible ? 'text' : 'password'} disabled={disabled} spellCheck={props.spellCheck ?? false} />
      <button type="button" className="password-toggle" aria-label={visible ? 'Ocultar senha' : 'Mostrar senha'} aria-pressed={visible} disabled={disabled} onClick={() => setVisible((current) => !current)}>
        {visible ? <EyeOpenIcon /> : <EyeClosedIcon />}
      </button>
    </div>
  );
}

export function Field({ label, hint, required = false, children }: { label: string; hint?: ReactNode; required?: boolean; children: ReactNode }) {
  return (
    <div className="field">
      <span className="field-label">
        {label}
        {required ? (
          <span className="field-required" title="Obrigatório">
            *<span className="field-required-text"> obrigatório</span>
          </span>
        ) : null}
      </span>
      {children}
      {hint ? <span className="field-hint">{hint}</span> : null}
    </div>
  );
}

export function ErrorBanner({ message, onClose }: { message: string | null | undefined; onClose?: () => void }) {
  if (!message) return null;
  return (
    <div className="banner banner-error" role="alert">
      <span>{message}</span>
      {onClose ? (
        <button type="button" className="banner-close" onClick={onClose} aria-label="Fechar">
          <CloseIcon />
        </button>
      ) : null}
    </div>
  );
}

export function InfoBanner({ children, tone = 'info' }: { children: ReactNode; tone?: 'info' | 'warn' | 'success' }) {
  return (
    <div className={`banner banner-${tone}`}>
      <div>{children}</div>
    </div>
  );
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <span>{title}</span>
      {children ? <div className="muted">{children}</div> : null}
    </div>
  );
}

export function TableEmpty({ children }: { children: ReactNode }) {
  return (
    <div className="task-table">
      <div className="table-empty">{children}</div>
    </div>
  );
}

export function Loading() {
  return (
    <div className="card loading-card" role="status">
      <svg className="loading-card-spinner" viewBox="0 0 16 16" width="28" height="28" aria-hidden="true">
        <circle cx="8" cy="8" r="5.5" fill="none" stroke="currentColor" strokeWidth="1.7" opacity="0.28" />
        <path d="M8 2.5a5.5 5.5 0 0 1 5.5 5.5" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
      </svg>
      <span>Carregando…</span>
    </div>
  );
}

const ACTIVITY_LABEL = {
  running: 'Em execução',
  approval: 'Aguardando aprovação',
  error: 'Erro na execução',
  success: 'Concluída com sucesso',
} as const;

/** Indicador da execução: spinner verde, triângulo amarelo ou ícone de erro. */
export function TaskActivityMark({ activity, className }: { activity: TaskActivity; className?: string }) {
  const label = ACTIVITY_LABEL[activity];
  return (
    <span className={`activity-mark is-${activity}${className ? ` ${className}` : ''}`} title={label} aria-label={label}>
      {activity === 'running' ? <RunningIcon /> : activity === 'approval' ? <ApprovalIcon /> : activity === 'error' ? <ErrorIcon /> : <SuccessIcon />}
    </span>
  );
}

export type Tone = 'neutral' | 'info' | 'success' | 'warn' | 'danger';
export function Badge({ tone = 'neutral', children, title }: { tone?: Tone; children: ReactNode; title?: string }) {
  return (
    <span className={`badge badge-${tone}`} title={title}>
      {children}
    </span>
  );
}

const STATUS_LABEL: Record<NodeStatus, string> = {
  PENDING: 'Pendente',
  STARTING: 'Iniciando',
  RUNNING: 'Executando',
  WAITING_INPUT: 'Aguardando entrada',
  WAITING_APPROVAL: 'Aguardando aprovação',
  SUCCEEDED: 'Sucesso',
  FAILED: 'Falhou',
  CANCELLED: 'Cancelado',
  TIMED_OUT: 'Tempo esgotado',
  SKIPPED: 'Pulado',
};

export function statusTone(status: NodeStatus | RunStatus): Tone {
  switch (status) {
    case 'SUCCEEDED':
      return 'success';
    case 'FAILED':
    case 'TIMED_OUT':
      return 'danger';
    case 'WAITING_APPROVAL':
    case 'WAITING_INPUT':
      return 'warn';
    case 'RUNNING':
    case 'STARTING':
      return 'info';
    default:
      return 'neutral';
  }
}

export function statusLabel(status: NodeStatus | RunStatus): string {
  return STATUS_LABEL[status];
}

export function StatusBadge({ status }: { status: NodeStatus | RunStatus }) {
  return <Badge tone={statusTone(status)}>{statusLabel(status)}</Badge>;
}

export function formatDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString('pt-BR');
}

export function formatRelative(iso: string | null | undefined): string {
  if (!iso) return '—';
  const time = new Date(iso).getTime();
  if (Number.isNaN(time)) return iso;
  const days = Math.floor((Date.now() - time) / 86_400_000);
  if (days <= 0) return 'hoje';
  if (days === 1) return 'ontem';
  if (days < 7) return `há ${days} dias`;
  if (days < 14) return 'semana passada';
  if (days < 30) {
    const weeks = Math.floor(days / 7);
    return weeks === 1 ? 'há 1 semana' : `há ${weeks} semanas`;
  }
  const months = Math.floor(days / 30);
  if (months < 12) return months === 1 ? 'há 1 mês' : `há ${months} meses`;
  const years = Math.floor(months / 12);
  return years === 1 ? 'há 1 ano' : `há ${years} anos`;
}

export function formatDuration(startIso: string | null, endIso: string | null): string {
  if (!startIso) return '—';
  const ms = (endIso ? new Date(endIso).getTime() : Date.now()) - new Date(startIso).getTime();
  if (ms < 1000) return `${ms} ms`;
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  return `${m} min ${s % 60} s`;
}

export function Tabs<T extends string>({ value, options, onChange }: { value: T; options: { id: NoInfer<T>; label: string }[]; onChange(v: NoInfer<T>): void }) {
  return (
    <div className="tabs" role="tablist">
      {options.map((o) => (
        <button key={o.id} type="button" role="tab" aria-selected={o.id === value} className={`tab ${o.id === value ? 'active' : ''}`} onClick={() => onChange(o.id)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

interface ConfirmRequest {
  title: string;
  message: string;
  items?: string[];
  confirmLabel: string;
  resolve(ok: boolean): void;
}

/** Nomes únicos, em ordem, para a lista do modal. Vazio quando nenhum projeto usa o recurso. */
export function projectNames(names: readonly string[]): string[] {
  return [...new Set(names)].sort((a, b) => a.localeCompare(b, 'pt-BR'));
}

const CONFIRM_SLOT = '__bonsaiAgentStudioConfirm';

type ConfirmFn = (request: ConfirmRequest) => void;

/** O registro fica na janela: um reload do módulo não pode zerar a confirmação enquanto o diálogo ainda está montado. */
function confirmSlot(): { current: ConfirmFn | null } {
  const host = window as Window & { [CONFIRM_SLOT]?: { current: ConfirmFn | null } };
  host[CONFIRM_SLOT] ??= { current: null };
  return host[CONFIRM_SLOT];
}

/** Diálogo de confirmação das ações de excluir. */
export function confirmAction(message: string, options?: { title?: string; confirmLabel?: string; items?: string[] }): Promise<boolean> {
  return new Promise((resolve) => {
    const request: ConfirmRequest = {
      title: options?.title ?? 'Excluir',
      message,
      items: options?.items && options.items.length > 0 ? options.items : undefined,
      confirmLabel: options?.confirmLabel ?? 'Excluir',
      resolve,
    };
    const open = confirmSlot().current;
    if (!open) {
      resolve(false);
      return;
    }
    open(request);
  });
}

/** O trecho entre aspas curvas (“…”) é o item afetado: aparece em negrito e sem as aspas. */
function boldQuoted(message: string): ReactNode[] {
  return message.split(/“([^”]*)”/).map((part, index) => (index % 2 === 1 ? <strong key={index}>{part}</strong> : part));
}

export function ConfirmDialogHost() {
  const [request, setRequest] = useState<ConfirmRequest | null>(null);
  const setRequestRef = useRef(setRequest);
  setRequestRef.current = setRequest;
  const publishRef = useRef<ConfirmFn | null>(null);
  if (!publishRef.current) publishRef.current = (next) => setRequestRef.current(next);
  confirmSlot().current = publishRef.current;
  useEffect(() => {
    const mine = publishRef.current;
    const slot = confirmSlot();
    slot.current = mine;
    return () => {
      if (slot.current === mine) slot.current = null;
    };
  }, []);
  useEffect(() => {
    if (!request) return;
    const frame = requestAnimationFrame(() => {
      document.querySelector<HTMLButtonElement>('[data-testid="confirm-accept"]')?.focus();
    });
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        request.resolve(false);
        setRequest(null);
      }
    };
    document.addEventListener('keydown', onKey);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener('keydown', onKey);
    };
  }, [request]);
  if (!request) return null;
  const close = (ok: boolean) => {
    request.resolve(ok);
    setRequest(null);
  };
  return (
    <div className="confirm-backdrop confirm-host" onMouseDown={() => close(false)}>
      <div
        className="confirm-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="confirm-title"
        data-testid="confirm-dialog"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="confirm-head">
          <h2 id="confirm-title">{request.title}</h2>
          <button type="button" className="confirm-close" aria-label="Fechar" onClick={() => close(false)}>
            <CloseIcon />
          </button>
        </div>
        <div className="confirm-body">
          <p>{boldQuoted(request.message)}</p>
          {request.items ? (
            <ul className="confirm-projects">
              {request.items.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          ) : null}
        </div>
        <div className="confirm-actions">
          {request.confirmLabel === 'Excluir' ? <Button onClick={() => close(false)}>Cancelar</Button> : null}
          <button type="button" className="about-action danger" autoFocus data-testid="confirm-accept" onClick={() => close(true)}>
            {request.confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

/** Baixa um JSON pelo mecanismo de download do Chromium (o Electron pergunta onde salvar). */
export function downloadJson(filename: string, data: unknown): void {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Abre um seletor de arquivo e devolve o texto do arquivo escolhido. Cancelar devolve null. */
export function pickTextFile(accept = '.json,application/json'): Promise<string | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.style.display = 'none';
    document.body.appendChild(input);
    let settled = false;
    let blurred = false;
    const finish = (value: string | null) => {
      if (settled) return;
      settled = true;
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('focus', onFocus);
      input.remove();
      resolve(value);
    };
    const onBlur = () => {
      blurred = true;
    };
    const onFocus = () => {
      if (!blurred) return;
      window.setTimeout(() => {
        if (!input.files?.length) finish(null);
      }, 400);
    };
    input.addEventListener('cancel', () => finish(null));
    input.addEventListener('change', () => {
      const file = input.files?.[0];
      if (!file) return finish(null);
      if (settled) return;
      settled = true;
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('focus', onFocus);
      input.remove();
      void file.text().then(resolve, () => resolve(null));
    });
    window.addEventListener('blur', onBlur);
    window.addEventListener('focus', onFocus);
    input.click();
  });
}

export const safeFileName = (name: string): string => name.replace(/[^\p{L}\p{N}_.-]+/gu, '-').replace(/-+/g, '-').slice(0, 80) || 'export';

/** Nome do arquivo exportado: `Recurso - Nome.json`. */
export function exportFileName(resource: string, name: string): string {
  const clean = (value: string) => value.replace(/[\\/:*?"<>|]+/g, '').replace(/\s+/g, ' ').trim();
  return `${clean(resource) || 'Recurso'} - ${clean(name).slice(0, 80) || 'export'}.json`;
}
