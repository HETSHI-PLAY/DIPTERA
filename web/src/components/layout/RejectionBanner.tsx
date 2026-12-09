import { useMutation, useQueryClient } from '@tanstack/react-query';
import { AlertOctagon, Check } from 'lucide-react';
import { completeRejection, type RejectionItem } from '../../lib/api';

export function RejectionBanner({
  items,
  onToast,
}: {
  items: RejectionItem[];
  onToast: (tone: 'success' | 'error' | 'info', text: string) => void;
}) {
  const qc = useQueryClient();
  const mut = useMutation({
    mutationFn: completeRejection,
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['rejections'] });
      onToast('success', 'Item penolakan ditandai selesai');
    },
    onError: (err) => {
      onToast('error', err instanceof Error ? err.message : 'Gagal menyelesaikan penolakan');
    },
  });

  if (items.length === 0) return null;

  return (
    <div className="border-b border-[var(--rose-line)] bg-[var(--rose-bg)] px-4 lg:px-6 py-2.5">
      <div className="max-w-7xl mx-auto space-y-1.5">
        {items.slice(0, 3).map((r) => (
          <div key={r.id} className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--rose)]">
            <div className="flex items-center gap-2 min-w-0">
              <AlertOctagon className="w-4 h-4 shrink-0" />
              <span className="font-bold uppercase font-mono-tabular">[{r.workspace}]</span>
              <span className="font-semibold truncate">{r.caseName || r.irisCaseId || r.id}</span>
              <span className="text-[var(--text-2)] truncate">
                — {r.data?.reason || 'Ditolak reviewer'} (oleh {r.decidedBy || 'Reviewer'})
              </span>
            </div>
            <button
              type="button"
              disabled={mut.isPending}
              onClick={() => mut.mutate(r.id)}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[var(--surface)] border border-[var(--rose-line)] text-[var(--rose)] hover:bg-[var(--surface-hover)] font-semibold shrink-0"
            >
              <Check className="w-3.5 h-3.5" />
              Tandai Selesai
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}
