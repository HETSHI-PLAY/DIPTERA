import { useMutation, useQueryClient } from '@tanstack/react-query';
import { AlertCircle, CheckCheck, ChevronDown, ChevronUp, ExternalLink } from 'lucide-react';
import { useState } from 'react';
import { completeRejection, type RejectionItem } from '../../lib/api';

export function RejectionBanner({
  items,
  onOpenApproval,
  onToast,
}: {
  items: RejectionItem[];
  onOpenApproval?: (approvalId: string, workspace?: string) => void;
  onToast: (tone: 'success' | 'error' | 'info', text: string) => void;
}) {
  const qc = useQueryClient();
  const [expanded, setExpanded] = useState(false);
  const [resolvingIds, setResolvingIds] = useState<string[]>([]);

  const invalidateRejections = () => {
    void qc.invalidateQueries({ queryKey: ['rejections'] });
    void qc.invalidateQueries({ queryKey: ['approvals'] });
  };

  const singleMut = useMutation({
    mutationFn: async (id: string) => {
      setResolvingIds((prev) => (prev.includes(id) ? prev : [...prev, id]));
      try {
        await completeRejection(id);
      } finally {
        setResolvingIds((prev) => prev.filter((x) => x !== id));
      }
    },
    onSuccess: () => {
      invalidateRejections();
      onToast('success', 'Notifikasi penolakan ditandai selesai');
    },
    onError: (err) => onToast('error', err instanceof Error ? err.message : 'Gagal update penolakan'),
  });

  const bulkMut = useMutation({
    mutationFn: async (ids: string[]) => {
      await Promise.all(ids.map((id) => completeRejection(id)));
    },
    onSuccess: (_data, ids) => {
      setExpanded(false);
      invalidateRejections();
      onToast('success', `${ids.length} notifikasi penolakan ditandai selesai`);
    },
    onError: (err) => onToast('error', err instanceof Error ? err.message : 'Gagal menyelesaikan semua penolakan'),
  });

  if (items.length === 0) return null;

  const getReason = (r: RejectionItem) => r.data?.reason || 'Alasan tidak dicatat';
  const getReviewer = (r: RejectionItem) => r.decidedBy || r.completedByName || 'Reviewer';

  if (items.length === 1) {
    const r = items[0];
    const busy = resolvingIds.includes(r.id);
    return (
      <div className="border-b border-[var(--rose-line)] bg-[var(--rose-bg)]">
        <div className="max-w-[1440px] mx-auto px-4 lg:px-6 py-2 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-xs text-[var(--rose)] min-w-0 flex-1">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span className="font-bold font-mono-tabular uppercase shrink-0">[{r.workspace}]</span>
            <span className="font-semibold truncate">{r.caseName || r.tenant || r.id}</span>
            <span className="text-[var(--text-2)] truncate hidden sm:inline">
              — {getReason(r)} (oleh {getReviewer(r)})
            </span>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            {onOpenApproval && r.approvalId && (
              <button
                type="button"
                onClick={() => onOpenApproval(r.approvalId!, r.workspace)}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-[var(--rose-line)] bg-[var(--surface)] hover:bg-[var(--surface-hover)] text-xs font-medium text-[var(--text)]"
              >
                <ExternalLink className="w-3 h-3" />
                Buka
              </button>
            )}
            <button
              type="button"
              disabled={busy}
              onClick={() => singleMut.mutate(r.id)}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-[var(--rose-line)] bg-[var(--surface)] hover:bg-[var(--surface-hover)] text-xs font-medium text-[var(--text)] disabled:opacity-50"
            >
              <CheckCheck className="w-3.5 h-3.5 text-[var(--green)]" />
              {busy ? 'Menyimpan...' : 'Tandai Selesai'}
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="border-b border-[var(--rose-line)] bg-[var(--rose-bg)]">
      <div className="max-w-[1440px] mx-auto px-4 lg:px-6 py-2 space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs text-[var(--rose)] min-w-0">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span className="font-bold">
              {items.length} laporan ditolak belum diselesaikan
            </span>
            <span className="text-[var(--text-2)] truncate hidden md:inline">
              — terbaru: [{items[0].workspace.toUpperCase()}] {items[0].caseName || items[0].tenant || items[0].id}
            </span>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-[var(--rose-line)] bg-[var(--surface)] hover:bg-[var(--surface-hover)] text-xs font-semibold text-[var(--text)]"
            >
              {expanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
              {expanded ? 'Tutup Daftar' : `Lihat Semua (${items.length})`}
            </button>
            <button
              type="button"
              disabled={bulkMut.isPending}
              onClick={() => bulkMut.mutate(items.map((x) => x.id))}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-[var(--rose-line)] bg-[var(--surface)] hover:bg-[var(--surface-hover)] text-xs font-medium text-[var(--text)] disabled:opacity-50"
            >
              <CheckCheck className="w-3.5 h-3.5 text-[var(--green)]" />
              {bulkMut.isPending ? 'Menyelesaikan...' : 'Tandai Semua Selesai'}
            </button>
          </div>
        </div>

        {expanded && (
          <div className="max-h-60 overflow-y-auto rounded-lg border border-[var(--rose-line)] bg-[var(--surface)] divide-y divide-[var(--line)]">
            {items.map((r) => {
              const busy = resolvingIds.includes(r.id) || bulkMut.isPending;
              return (
                <div key={r.id} className="px-3 py-2 flex items-center justify-between gap-3">
                  <div className="min-w-0 flex-1 text-xs">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="font-bold font-mono-tabular uppercase text-[var(--rose)] shrink-0">
                        [{r.workspace}]
                      </span>
                      <span className="font-semibold text-[var(--text)] truncate">
                        {r.caseName || r.tenant || r.id}
                      </span>
                    </div>
                    <div className="text-[var(--text-2)] truncate mt-0.5">
                      {getReason(r)} <span className="text-[var(--muted)]">(oleh {getReviewer(r)})</span>
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {onOpenApproval && r.approvalId && (
                      <button
                        type="button"
                        onClick={() => onOpenApproval(r.approvalId!, r.workspace)}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-[var(--line-strong)] bg-[var(--surface-2)] hover:bg-[var(--surface-hover)] text-xs font-medium text-[var(--text)]"
                      >
                        <ExternalLink className="w-3 h-3" />
                        Buka
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => singleMut.mutate(r.id)}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-[var(--rose-line)] bg-[var(--surface-2)] hover:bg-[var(--surface-hover)] text-xs font-medium text-[var(--text)] disabled:opacity-50"
                    >
                      <CheckCheck className="w-3.5 h-3.5 text-[var(--green)]" />
                      {resolvingIds.includes(r.id) ? '...' : 'Selesai'}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
