import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Clock, Copy, Eye, Search, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { deleteHistory, listHistory, type HistoryEntry } from '../lib/api';
import { extractIPsFromText, renderSafeMarkdownHTML } from '../lib/markdown';
import { EmptyState, SectionCard, SeverityBadge, StatusPill } from '../components/ui/Primitives';

export function HistoryView({
  workspace,
  onInspectRun,
  onInspectIP,
  onToast,
}: {
  workspace: 'asoc' | 'soc';
  onInspectRun: (runId: string) => void;
  onInspectIP: (ip: string) => void;
  onToast: (tone: 'success' | 'error' | 'info', text: string) => void;
}) {
  const qc = useQueryClient();
  const [search, setSearch] = useState('');
  const [tenant, setTenant] = useState('all');
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const histQ = useQuery({
    queryKey: ['history', workspace, tenant, search],
    queryFn: () => listHistory({ workspace, tenant, q: search }),
  });

  const delMut = useMutation({
    mutationFn: deleteHistory,
    onSuccess: () => {
      setSelectedId(null);
      void qc.invalidateQueries({ queryKey: ['history'] });
      onToast('success', 'Entri riwayat dihapus & dicatat di Audit Trail');
    },
    onError: (err) => onToast('error', err instanceof Error ? err.message : 'Gagal menghapus riwayat'),
  });

  const items = histQ.data?.items ?? [];
  const selected: HistoryEntry | undefined = items.find((h) => h.id === selectedId) ?? items[0];
  const md = selected?.data?.reportMarkdown ?? '';
  const ips = extractIPsFromText(md);

  return (
    <div className="space-y-4">
      <SectionCard
        title={`Riwayat Laporan (${workspace.toUpperCase()})`}
        subtitle="Klik kasus untuk pratinjau Markdown, klik badge IP untuk Actor Quick Lookup"
        action={
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-[var(--muted)] absolute left-2.5 top-2" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Cari case, tiket, IRIS ID..."
                className="pl-8 pr-3 py-1.5 rounded-lg border border-[var(--line-strong)] bg-[var(--bg)] text-xs w-56"
              />
            </div>
            <select
              value={tenant}
              onChange={(e) => setTenant(e.target.value)}
              className="px-2.5 py-1.5 rounded-lg border border-[var(--line-strong)] bg-[var(--bg)] text-xs"
            >
              <option value="all">Semua Tenant</option>
              <option value="petra">Petra</option>
              <option value="sgu">SGU</option>
              <option value="praditauniversity">Pradita</option>
              <option value="ikmicirebon">IKMI</option>
              <option value="wicida">Wicida</option>
              <option value="instikibali">InstikiBali</option>
            </select>
          </div>
        }
      >
        {items.length === 0 ? (
          <EmptyState
            icon={<Clock className="w-5 h-5" />}
            title="Riwayat masih kosong"
            description="Laporan yang telah diproses oleh Go pipeline worker akan tampil di sini."
          />
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            <div className="lg:col-span-5 border border-[var(--line)] rounded-xl overflow-hidden divide-y divide-[var(--line)] max-h-[640px] overflow-y-auto bg-[var(--surface-2)]">
              {items.map((h) => {
                const active = selected?.id === h.id;
                return (
                  <button
                    key={h.id}
                    type="button"
                    onClick={() => setSelectedId(h.id)}
                    className={`w-full text-left p-3 transition-colors space-y-1 ${
                      active ? 'bg-[var(--ws-accent-soft)]' : 'hover:bg-[var(--surface-hover)] bg-[var(--surface)]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono-tabular text-xs font-bold text-[var(--ws-accent-text)]">
                        {h.ticketNumber || h.id}
                      </span>
                      <div className="flex items-center gap-1">
                        <SeverityBadge severity={h.severity} />
                        <StatusPill status={h.approvalStatus || h.status} />
                      </div>
                    </div>
                    <div className="text-xs font-medium text-[var(--text)] line-clamp-2">
                      {h.caseName || 'Incident Case'}
                    </div>
                    <div className="flex items-center justify-between text-[11px] font-mono-tabular text-[var(--muted)]">
                      <span>{h.tenant || '-'} · IRIS #{h.irisCaseId || '-'}</span>
                      <span>{new Date(h.createdAt).toLocaleString('id-ID')}</span>
                    </div>
                  </button>
                );
              })}
            </div>

            <div className="lg:col-span-7 border border-[var(--line)] rounded-xl bg-[var(--surface)] flex flex-col">
              {selected && (
                <>
                  <div className="px-4 py-3 border-b border-[var(--line)] bg-[var(--surface-2)] flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-xs font-bold text-[var(--text)] truncate">{selected.caseName}</div>
                      <div className="text-[11px] font-mono-tabular text-[var(--muted)]">
                        Oleh {selected.createdByName || '-'} · Reviewer: {selected.reviewedByName || '-'}
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          void navigator.clipboard.writeText(md);
                          onToast('success', 'Markdown disalin');
                        }}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-[var(--line)] bg-[var(--surface)] hover:bg-[var(--surface-hover)] text-xs"
                      >
                        <Copy className="w-3.5 h-3.5" />
                        Salin MD
                      </button>
                      <button
                        type="button"
                        onClick={() => onInspectRun(selected.id)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-[var(--line)] bg-[var(--surface)] hover:bg-[var(--surface-hover)] text-xs"
                      >
                        <Eye className="w-3.5 h-3.5" />
                        Step
                      </button>
                      <button
                        type="button"
                        disabled={delMut.isPending}
                        onClick={() => {
                          if (window.confirm(`Hapus riwayat ${selected.ticketNumber || selected.id}?`)) {
                            delMut.mutate(selected.id);
                          }
                        }}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-[var(--rose-line)] text-[var(--rose)] hover:bg-[var(--rose-bg)] text-xs"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  {ips.length > 0 && (
                    <div className="px-4 py-2 border-b border-[var(--line)] flex flex-wrap items-center gap-1.5 text-xs">
                      <span className="text-[11px] text-[var(--muted)] mr-1">Indikator IP:</span>
                      {ips.map((ip) => (
                        <button
                          key={ip}
                          type="button"
                          onClick={() => onInspectIP(ip)}
                          className="font-mono-tabular text-[11px] px-2 py-0.5 rounded-full bg-[var(--ws-accent-soft)] text-[var(--ws-accent-text)] border border-[var(--ws-accent-line)] hover:opacity-80"
                        >
                          {ip}
                        </button>
                      ))}
                    </div>
                  )}

                  <div
                    className="p-4 overflow-y-auto max-h-[540px]"
                    dangerouslySetInnerHTML={{ __html: renderSafeMarkdownHTML(md) }}
                  />
                </>
              )}
            </div>
          </div>
        )}
      </SectionCard>
    </div>
  );
}
