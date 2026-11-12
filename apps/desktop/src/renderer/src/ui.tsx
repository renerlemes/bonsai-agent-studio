import { useEffect, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from 'react';
import type { NodeStatus, RunStatus } from '@agent-studio/contracts';
import type { TaskActivity } from './running-tasks';

/** Select sem registros. O valor vazio deixa o texto visível no controle fechado. */
export function EmptySelectOption({ empty }: { empty: boolean }) {
  if (!empty) return null;
  return <option value="">Nenhum registro...</option>;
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
  importItems?: { id: string; label: string; title?: string }[];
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
          <div className="theme-segment theme-segment-icons">
            <button
              type="button"
              className="workspace-corner-btn"
              aria-label={importLabel}
              aria-haspopup="menu"
              aria-expanded={open}
              title={importLabel}
              disabled={disabled}
              onClick={() => setOpen((current) => !current)}
            >
              <svg viewBox="0 0 16 16" aria-hidden="true">
                <path d="M8 2.6v6.8M5.2 6.6 8 9.4l2.8-2.8" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
                <path d="M3.2 11.2v1.1a.9.9 0 0 0 .9.9h7.8a.9.9 0 0 0 .9-.9v-1.1" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>
          </div>
          {open ? (
            <ul className="workspace-corner-menu" role="menu" aria-label={importLabel}>
              {importItems.length === 0 ? (
                <li>
                  <button type="button" disabled>
                    <span>Nenhum registro</span>
                  </button>
                </li>
              ) : (
                importItems.map((item) => (
                  <li key={item.id}>
                    <button
                      type="button"
                      role="menuitem"
                      title={item.title}
                      onClick={() => {
                        setOpen(false);
                        onImport?.(item.id);
                      }}
                    >
                      <span>{item.label}</span>
                    </button>
                  </li>
                ))
              )}
            </ul>
          ) : null}
        </div>
      ) : null}
      <div className="theme-segment theme-segment-icons">
        <button type="button" aria-label={label} title={label} disabled={disabled} onClick={onClick}>
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path d="M8 3.25v9.5M3.25 8h9.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
          </svg>
        </button>
      </div>
    </>
  );
}

export function Field({ label, hint, required = false, children }: { label: string; hint?: ReactNode; required?: boolean; children: ReactNode }) {
  return (
    <label className="field">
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
    </label>
  );
}

export function ErrorBanner({ message, onClose }: { message: string | null | undefined; onClose?: () => void }) {
  if (!message) return null;
  return (
    <div className="banner banner-error" role="alert">
      <span>{message}</span>
      {onClose ? (
        <button type="button" className="banner-close" onClick={onClose} aria-label="Fechar">
          ×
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
      <strong>{title}</strong>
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
  return <div className="muted pad">Carregando…</div>;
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

function RunningIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="8" cy="8" r="5.5" fill="none" stroke="currentColor" strokeWidth="1.7" opacity="0.28" />
      <path d="M8 2.5a5.5 5.5 0 0 1 5.5 5.5" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
    </svg>
  );
}

function ApprovalIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path d="M8 1.8 14.6 13.4H1.4L8 1.8z" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
      <path d="M8 6.1v3.2" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
      <circle cx="8" cy="11.2" r="0.7" fill="currentColor" />
    </svg>
  );
}

function ErrorIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="8" cy="8" r="5.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
      <path d="M8 4.7v3.7" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
      <circle cx="8" cy="11.2" r="0.75" fill="currentColor" />
    </svg>
  );
}

function SuccessIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path d="M3.1 8.3 6.4 11.5 12.9 4.6" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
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
  confirmLabel: string;
  resolve(ok: boolean): void;
}

const CONFIRM_SLOT = '__agentStudioConfirm';

type ConfirmFn = (request: ConfirmRequest) => void;

/** O registro fica na janela: um reload do módulo não pode zerar a confirmação enquanto o diálogo ainda está montado. */
function confirmSlot(): { current: ConfirmFn | null } {
  const host = window as Window & { [CONFIRM_SLOT]?: { current: ConfirmFn | null } };
  host[CONFIRM_SLOT] ??= { current: null };
  return host[CONFIRM_SLOT];
}

/** Diálogo de confirmação das ações de excluir. */
export function confirmAction(message: string, options?: { title?: string; confirmLabel?: string }): Promise<boolean> {
  return new Promise((resolve) => {
    const request: ConfirmRequest = {
      title: options?.title ?? 'Excluir',
      message,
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
          <span className="confirm-warn" aria-hidden>
            <svg viewBox="0 0 24 24" width="22" height="22">
              <path d="M12 3.2 21.2 20H2.8L12 3.2z" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" />
              <path d="M12 9.2v5.2" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
              <circle cx="12" cy="17.2" r="0.9" fill="currentColor" />
            </svg>
          </span>
          <h2 id="confirm-title">{request.title}</h2>
          <button type="button" className="confirm-close" aria-label="Fechar" onClick={() => close(false)}>
            <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
              <path d="M4.5 4.5 11.5 11.5M11.5 4.5 4.5 11.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
            </svg>
          </button>
        </div>
        <p className="confirm-body">{request.message}</p>
        <div className="confirm-actions">
          <Button onClick={() => close(false)}>Cancelar</Button>
          <Button variant="danger" autoFocus data-testid="confirm-accept" onClick={() => close(true)}>
            {request.confirmLabel}
          </Button>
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

/** Abre um seletor de arquivo e devolve o texto do arquivo escolhido. */
export function pickTextFile(accept = '.json,application/json'): Promise<string | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.onchange = () => {
      const file = input.files?.[0];
      if (!file) return resolve(null);
      file.text().then(resolve, () => resolve(null));
    };
    input.click();
  });
}

export const safeFileName = (name: string): string => name.replace(/[^\p{L}\p{N}_.-]+/gu, '-').replace(/-+/g, '-').slice(0, 80) || 'export';

/** Nome do arquivo exportado: `Recurso - Nome.json`. */
export function exportFileName(resource: string, name: string): string {
  const clean = (value: string) => value.replace(/[\\/:*?"<>|]+/g, '').replace(/\s+/g, ' ').trim();
  return `${clean(resource) || 'Recurso'} - ${clean(name).slice(0, 80) || 'export'}.json`;
}
