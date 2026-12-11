import { AlertTriangle, CheckCircle2, ChevronLeft, ChevronRight, Info, RefreshCw, X } from 'lucide-react';
import { Component, useEffect, type ErrorInfo, type ReactNode } from 'react';

export function SeverityBadge({ severity }: { severity?: string }) {
  const s = (severity || 'Medium').toLowerCase();
  let cls = 'bg-[var(--amber-bg)] text-[var(--amber)] border-[var(--amber-line)]';
  if (s === 'critical') {
    cls = 'bg-[var(--rose-bg)] text-[var(--rose)] border-[var(--rose-line)] font-bold';
  } else if (s === 'high') {
    cls = 'bg-[var(--orange-bg)] text-[var(--orange)] border-[var(--orange-line)]';
  } else if (s === 'low') {
    cls = 'bg-[var(--ws-accent-soft)] text-[var(--ws-accent-text)] border-[var(--ws-accent-line)]';
  }
  return (
    <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-mono-tabular border ${cls}`}>
      {(severity || 'Medium').toUpperCase()}
    </span>
  );
}

export function StatusPill({ status, label }: { status?: string; label?: string }) {
  const s = (status || '').toLowerCase();
  let cls = 'bg-[var(--control)] text-[var(--text-2)] border-[var(--line)]';
  if (['ok', 'completed', 'approved', 'sent', 'true positive'].includes(s)) {
    cls = 'bg-[var(--green-bg)] text-[var(--green)] border-[var(--green-line)]';
  } else if (
    ['pending', 'waiting_approval', 'queued', 'running', 'delivering', 'sandbox_simulated', 'sandbox', 'revising', 'degraded'].includes(s)
  ) {
    cls = 'bg-[var(--amber-bg)] text-[var(--amber)] border-[var(--amber-line)]';
  } else if (['failed', 'rejected', 'denied', 'unreachable', 'expired', 'delivery_partial_failed', 'error', 'deleted'].includes(s)) {
    cls = 'bg-[var(--rose-bg)] text-[var(--rose)] border-[var(--rose-line)]';
  } else if (['skipped', 'expired_preserved', 'unconfigured', 'false positive', 'cancelled'].includes(s)) {
    cls = 'bg-[var(--ws-accent-soft)] text-[var(--ws-accent-text)] border-[var(--ws-accent-line)]';
  }
  const displayLabel = label ?? (s === 'cancelled' ? 'Dibatalkan' : status || '-');
  return (
    <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-mono-tabular border ${cls}`}>
      {displayLabel}
    </span>
  );
}

export function UserAvatar({
  displayName,
  avatarUrl,
  size = 'md',
}: {
  displayName: string;
  avatarUrl?: string;
  size?: 'sm' | 'md' | 'lg';
}) {
  const dims = size === 'lg' ? 'w-12 h-12 text-base' : size === 'sm' ? 'w-7 h-7 text-xs' : 'w-9 h-9 text-sm';
  const initial = (displayName || '?').trim().slice(0, 1).toUpperCase();
  if (avatarUrl) {
    return (
      <img
        src={avatarUrl}
        alt={displayName}
        className={`${dims} rounded-full object-cover border border-[var(--line-strong)] shrink-0 bg-[var(--surface-2)]`}
      />
    );
  }
  return (
    <div
      className={`${dims} rounded-full bg-[var(--ws-accent-soft)] text-[var(--ws-accent-text)] border border-[var(--ws-accent-line)] flex items-center justify-center font-bold shrink-0`}
    >
      {initial}
    </div>
  );
}

export function SectionCard({
  title,
  subtitle,
  action,
  children,
  className = '',
  bodyClassName = '',
  noPadding = false,
}: {
  title?: string;
  subtitle?: string;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
  bodyClassName?: string;
  noPadding?: boolean;
}) {
  return (
    <section className={`rounded-xl glass-card flex flex-col ${className}`}>
      {(title || action) && (
        <div className="px-4 py-3 border-b border-[var(--line)] flex flex-wrap items-center justify-between gap-2 shrink-0">
          <div>
            {title && <h2 className="text-sm font-bold text-[var(--text)] font-display">{title}</h2>}
            {subtitle && <p className="text-xs text-[var(--muted)] mt-0.5">{subtitle}</p>}
          </div>
          {action}
        </div>
      )}
      <div className={`${noPadding ? '' : 'p-4'} flex-1 ${bodyClassName}`}>{children}</div>
    </section>
  );
}

export function EmptyState({
  icon,
  title,
  description,
  action,
}: {
  icon: ReactNode;
  title: string;
  description: string;
  action?: ReactNode;
}) {
  return (
    <div className="rounded-xl border border-dashed border-[var(--line-strong)] bg-[var(--surface-2)] py-10 px-6 text-center flex flex-col items-center gap-2">
      <div className="w-10 h-10 rounded-full bg-[var(--ws-accent-soft)] text-[var(--ws-accent-text)] flex items-center justify-center">
        {icon}
      </div>
      <div className="text-sm font-semibold text-[var(--text)]">{title}</div>
      <p className="text-xs text-[var(--muted)] max-w-md">{description}</p>
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}

export function SlideDrawer({
  open,
  onClose,
  title,
  subtitle,
  wide = false,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  wide?: boolean;
  children: ReactNode;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex justify-end" role="dialog" aria-modal="true" aria-label={title}>
      <div className="fixed inset-0 bg-slate-950/45 backdrop-blur-[2px]" onClick={onClose} />
      <div
        className={`relative z-10 h-full bg-[var(--surface-solid)] backdrop-blur-2xl border-l border-[var(--line)] shadow-2xl flex flex-col w-full ${
          wide ? 'max-w-3xl' : 'max-w-xl'
        }`}
      >
        <div className="px-5 py-3.5 border-b border-[var(--line)] bg-[var(--surface-2)] flex items-start justify-between gap-3">
          <div>
            <h3 className="text-sm font-bold text-[var(--text)] font-display">{title}</h3>
            {subtitle && <p className="text-xs font-mono-tabular text-[var(--muted)] mt-0.5">{subtitle}</p>}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Tutup panel"
            className="p-2 rounded-lg border border-[var(--line)] hover:bg-[var(--surface-hover)] text-[var(--text-2)]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="flex-1 overflow-y-auto p-5 space-y-4">{children}</div>
      </div>
    </div>
  );
}

export interface ToastItem {
  id: string;
  tone: 'success' | 'error' | 'info';
  text: string;
}

export function ToastStack({
  toasts,
  onDismiss,
}: {
  toasts: ToastItem[];
  onDismiss: (id: string) => void;
}) {
  if (toasts.length === 0) return null;
  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed bottom-4 right-4 z-50 space-y-2 max-w-sm w-full pointer-events-none"
    >
      {toasts.map((t) => {
        const cls =
          t.tone === 'success'
            ? 'bg-[var(--green-bg)] text-[var(--green)] border-[var(--green-line)] backdrop-blur-xl'
            : t.tone === 'error'
              ? 'bg-[var(--rose-bg)] text-[var(--rose)] border-[var(--rose-line)] backdrop-blur-xl'
              : 'bg-[var(--surface-solid)] text-[var(--text)] border-[var(--line-strong)] backdrop-blur-xl';
        const Icon = t.tone === 'success' ? CheckCircle2 : t.tone === 'error' ? AlertTriangle : Info;
        return (
          <div
            key={t.id}
            role={t.tone === 'error' ? 'alert' : undefined}
            className={`pointer-events-auto rounded-xl border px-3.5 py-2.5 shadow-lg flex items-start justify-between gap-2 text-xs ${cls}`}
          >
            <span className="flex items-start gap-2">
              <Icon className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{t.text}</span>
            </span>
            <button type="button" onClick={() => onDismiss(t.id)} aria-label="Tutup notifikasi">
              <X className="w-3.5 h-3.5 opacity-75 hover:opacity-100" />
            </button>
          </div>
        );
      })}
    </div>
  );
}

export class ErrorBoundary extends Component<{ children: ReactNode }, { hasError: boolean; message: string }> {
  constructor(props: { children: ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error) {
    return { hasError: true, message: error.message || 'Terjadi kesalahan render halaman' };
  }

  componentDidCatch(_error: Error, _info: ErrorInfo) {
    // Error captured cleanly by boundary UI
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="rounded-xl border border-[var(--rose-line)] bg-[var(--rose-bg)] p-6 text-center space-y-3 my-6">
          <div className="text-sm font-bold text-[var(--rose)]">Halaman mengalami gangguan render</div>
          <div className="text-xs font-mono-tabular text-[var(--text-2)]">{this.state.message}</div>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="h-[36px] inline-flex items-center gap-1.5 px-4 rounded-lg bg-[var(--primary-bg)] text-[var(--primary-ink)] text-xs font-semibold"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Muat Ulang Halaman
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

export function PaginationBar({
  total,
  page,
  pageSize,
  onPageChange,
  onPageSizeChange,
  pageSizeOptions = [10, 25, 50, 100],
  compact = false,
}: {
  total: number;
  page: number;
  pageSize: number;
  onPageChange: (nextPage: number) => void;
  onPageSizeChange: (nextSize: number) => void;
  pageSizeOptions?: number[];
  compact?: boolean;
}) {
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const safePage = Math.min(Math.max(1, page), totalPages);
  const start = total === 0 ? 0 : (safePage - 1) * pageSize + 1;
  const end = Math.min(total, safePage * pageSize);

  const pageNumbers = (() => {
    if (totalPages <= 5 || compact) {
      const maxWin = compact ? 3 : 5;
      let s = Math.max(1, safePage - Math.floor(maxWin / 2));
      const e = Math.min(totalPages, s + maxWin - 1);
      s = Math.max(1, e - maxWin + 1);
      const arr: Array<number | 'ellipsis'> = [];
      for (let i = s; i <= e; i++) arr.push(i);
      return arr;
    }
    const arr: Array<number | 'ellipsis'> = [1];
    if (safePage > 3) arr.push('ellipsis');
    const midStart = Math.max(2, safePage - 1);
    const midEnd = Math.min(totalPages - 1, safePage + 1);
    for (let i = midStart; i <= midEnd; i++) arr.push(i);
    if (safePage < totalPages - 2) arr.push('ellipsis');
    if (totalPages > 1) arr.push(totalPages);
    return arr;
  })();

  return (
    <div
      className={`flex flex-wrap items-center justify-between gap-2 border-t border-[var(--line)] bg-[var(--surface-2)] text-xs ${
        compact ? 'px-3 py-2.5' : 'px-4 py-3'
      }`}
    >
      <div className="flex items-center gap-2 font-mono-tabular text-[var(--muted)]">
        <span>
          {compact ? `${start}–${end} / ${total}` : `Menampilkan ${start}–${end} dari ${total} case`}
        </span>
        <select
          aria-label="Jumlah item per halaman"
          value={pageSize}
          onChange={(e) => onPageSizeChange(Number(e.target.value))}
          className="h-[30px] px-2 rounded-md border border-[var(--line-strong)] bg-[var(--surface)] text-xs text-[var(--text)] font-mono-tabular"
        >
          {pageSizeOptions.map((n) => (
            <option key={n} value={n}>
              {n} / hal
            </option>
          ))}
        </select>
      </div>

      <div className="inline-flex items-center gap-1 font-mono-tabular">
        <button
          type="button"
          disabled={safePage <= 1}
          onClick={() => onPageChange(safePage - 1)}
          aria-label="Halaman sebelumnya"
          className="h-[30px] px-2 inline-flex items-center justify-center rounded-md border border-[var(--line)] bg-[var(--surface)] hover:bg-[var(--surface-hover)] text-[var(--text-2)] disabled:opacity-40"
        >
          <ChevronLeft className="w-3.5 h-3.5" />
        </button>

        {pageNumbers.map((item, idx) =>
          item === 'ellipsis' ? (
            <span key={`e-${idx}`} className="px-1.5 text-[var(--muted)]">
              ...
            </span>
          ) : (
            <button
              key={item}
              type="button"
              onClick={() => onPageChange(item)}
              aria-current={item === safePage ? 'page' : undefined}
              className={`h-[30px] min-w-[30px] px-2 inline-flex items-center justify-center rounded-md border text-xs font-semibold transition-colors ${
                item === safePage
                  ? 'bg-[var(--primary-bg)] text-[var(--primary-ink)] border-[var(--primary-bg)]'
                  : 'border-[var(--line)] bg-[var(--surface)] hover:bg-[var(--surface-hover)] text-[var(--text-2)]'
              }`}
            >
              {item}
            </button>
          ),
        )}

        <button
          type="button"
          disabled={safePage >= totalPages}
          onClick={() => onPageChange(safePage + 1)}
          aria-label="Halaman berikutnya"
          className="h-[30px] px-2 inline-flex items-center justify-center rounded-md border border-[var(--line)] bg-[var(--surface)] hover:bg-[var(--surface-hover)] text-[var(--text-2)] disabled:opacity-40"
        >
          <ChevronRight className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
}
