import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Clock, Copy, Download, Eye, FileText, Search, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { deleteHistory, getStudioOverview, listHistory, reportDocxUrl, reportPdfUrl, type HistoryEntry } from '../lib/api';
import { extractIPsFromText, renderSafeMarkdownHTML } from '../lib/markdown';
import { formatIrisID } from '../lib/numbering';
import { DateTimeRangePicker } from '../components/ui/DateTimeRangePicker';
import { ReportPreviewModal } from '../components/ui/ReportPreviewModal';
import { EmptyState, PaginationBar, SectionCard, SeverityBadge, SlideDrawer, StatusPill } from '../components/ui/Primitives';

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
  const [mode, setMode] = useState('all');
  const [creator, setCreator] = useState('');
  const [range, setRange] = useState<{ from: string; to: string }>({ from: '', to: '' });
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [drawerEntry, setDrawerEntry] = useState<HistoryEntry | null>(null);
  const [pdfOpen, setPdfOpen] = useState(false);

  useEffect(() => {
    setTenant('all');
    setMode('all');
    setPage(1);
  }, [workspace]);

  useEffect(() => {
    setPage(1);
  }, [workspace, tenant, mode, creator, search, range.from, range.to, pageSize]);

  const studioQ = useQuery({ queryKey: ['studio-overview'], queryFn: getStudioOverview });
  const tenants = useMemo(() => {
    const wp = studioQ.data?.workspaceProfiles.find((w) => w.workspace === workspace);
    if (wp) return wp.tenants ?? [];
    if (workspace === 'soc') return [];
    return [
      { key: 'petra', label: 'Petra' },
      { key: 'sgu', label: 'SGU' },
      { key: 'praditauniversity', label: 'Pradita' },
      { key: 'ikmicirebon', label: 'IKMI' },
      { key: 'wicida', label: 'Wicida' },
      { key: 'instikibali', label: 'InstikiBali' },
    ];
  }, [studioQ.data, workspace]);

  const histQ = useQuery({
    queryKey: ['history', workspace, tenant, mode, creator, search, range.from, range.to, page, pageSize],
    queryFn: () =>
      listHistory({
        workspace,
        tenant,
        mode,
        creator,
        q: search,
        from: range.from,
        to: range.to,
        limit: pageSize,
        offset: (page - 1) * pageSize,
      }),
  });

  const delMut = useMutation({
    mutationFn: deleteHistory,
    onSuccess: () => {
      setDrawerEntry(null);
      void qc.invalidateQueries({ queryKey: ['history'] });
      onToast('success', 'Entri riwayat dihapus & dicatat di Audit Trail');
    },
    onError: (err) => onToast('error', err instanceof Error ? err.message : 'Gagal menghapus riwayat'),
  });

  const items = histQ.data?.items ?? [];
  const total = histQ.data?.total ?? items.length;
  const drawerMD = drawerEntry?.data?.reportMarkdown ?? drawerEntry?.data?.markdown ?? '';
  const drawerCls = drawerEntry?.data?.reportClassification ?? drawerEntry?.data?.classification ?? '-';
  const drawerIPs = extractIPsFromText(drawerMD);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-[25px] font-bold tracking-tight text-[var(--text)] font-display">Riwayat</h1>
        <span className="text-xs font-mono-tabular text-[var(--muted)]">{total} kasus ditemukan</span>
      </div>

      {/* Unified Filter Bar */}
      <search className="rounded-xl border border-[var(--line)] bg-[var(--surface)] p-3 shadow-[var(--shadow)] flex flex-wrap items-center gap-2.5">
        <div className="relative flex-1 min-w-[230px]">
          <Search className="w-4 h-4 text-[var(--muted)] absolute left-3 top-2.5" />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Cari tiket, IRIS ID, nama case, atau isi konten laporan..."
            aria-label="Cari riwayat"
            className="w-full h-[38px] pl-9 pr-3 rounded-lg border border-[var(--line-strong)] bg-[var(--surface-2)] text-xs text-[var(--text)]"
          />
        </div>

        <DateTimeRangePicker from={range.from} to={range.to} onChange={setRange} />

        <select
          value={tenant}
          onChange={(e) => setTenant(e.target.value)}
          className="h-[38px] px-3 rounded-lg border border-[var(--line-strong)] bg-[var(--surface-2)] text-xs text-[var(--text)]"
        >
          <option value="all">Semua Tenant</option>
          {tenants.map((t) => (
            <option key={t.key} value={t.key}>
              {t.label}
            </option>
          ))}
        </select>

        {workspace === 'asoc' && (
          <select
            value={mode}
            onChange={(e) => setMode(e.target.value)}
            className="h-[38px] px-3 rounded-lg border border-[var(--line-strong)] bg-[var(--surface-2)] text-xs text-[var(--text)]"
          >
            <option value="all">Semua Mode</option>
            <option value="reporting">Reporting</option>
            <option value="repeating">Repeating</option>
          </select>
        )}

        <input
          type="text"
          value={creator}
          onChange={(e) => setCreator(e.target.value)}
          placeholder="Analis / Pembuat..."
          className="h-[38px] px-3 rounded-lg border border-[var(--line-strong)] bg-[var(--surface-2)] text-xs text-[var(--text)] w-40"
        />
      </search>

      {/* 9-Column Diptera v2 Table */}
      <SectionCard noPadding>
        {items.length === 0 ? (
          <div className="p-6">
            <EmptyState
              icon={<Clock className="w-5 h-5" />}
              title="Riwayat tidak ditemukan"
              description="Coba ubah kata kunci pencarian, tenant, atau rentang waktu WIB."
            />
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-[var(--line)] bg-[var(--surface-2)] text-[var(--muted)]">
                  <th className="py-3 px-4 font-semibold whitespace-nowrap">Waktu (WIB)</th>
                  <th className="py-3 px-3 font-semibold whitespace-nowrap">Tenant</th>
                  <th className="py-3 px-3 font-semibold whitespace-nowrap">Tiket</th>
                  <th className="py-3 px-3 font-semibold whitespace-nowrap">IRIS</th>
                  <th className="py-3 px-3 font-semibold">Case &amp; Cuplikan Laporan</th>
                  <th className="py-3 px-3 font-semibold whitespace-nowrap">Severity</th>
                  <th className="py-3 px-3 font-semibold whitespace-nowrap">Klasifikasi</th>
                  <th className="py-3 px-3 font-semibold whitespace-nowrap">Status</th>
                  <th className="py-3 px-4 font-semibold text-right whitespace-nowrap">Aksi</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--line)]">
                {items.map((h) => {
                  const cls = h.data?.reportClassification ?? h.data?.classification ?? '-';
                  return (
                    <tr
                      key={h.id}
                      onClick={() => setDrawerEntry(h)}
                      className="hover:bg-[var(--surface-hover)] transition-colors cursor-pointer"
                    >
                      <td className="py-3 px-4 font-mono-tabular text-[var(--muted)] whitespace-nowrap">
                        {new Date(h.createdAt).toLocaleString('id-ID', {
                          day: '2-digit',
                          month: 'short',
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                      </td>
                      <td className="py-3 px-3 font-medium text-[var(--text)] whitespace-nowrap">{h.tenant || '-'}</td>
                      <td className="py-3 px-3 font-mono-tabular font-bold text-[var(--ws-accent-text)] whitespace-nowrap">
                        {h.ticketNumber || '-'}
                      </td>
                      <td className="py-3 px-3 font-mono-tabular text-[var(--text-2)] whitespace-nowrap">
                        {formatIrisID(h.irisCaseId)}
                      </td>
                      <td className="py-3 px-3 max-w-md">
                        <div className="font-medium text-[var(--text)] line-clamp-1">{h.caseName || 'Incident Case'}</div>
                        <div className="text-xs text-[var(--muted)] mt-0.5">
                          Oleh {h.createdByName || '-'} · {h.mode}
                        </div>
                        {h.matchSnippet && (
                          <div className="mt-1 px-2 py-1 rounded bg-[var(--ws-accent-soft)] border border-[var(--ws-accent-line)] text-xs text-[var(--ws-accent-text)] font-mono-tabular line-clamp-2">
                            {h.matchSnippet}
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-3 whitespace-nowrap">
                        <SeverityBadge severity={h.severity} />
                      </td>
                      <td className="py-3 px-3 whitespace-nowrap">
                        <StatusPill status={cls} label={cls} />
                      </td>
                      <td className="py-3 px-3 whitespace-nowrap">
                        <StatusPill status={h.approvalStatus || h.status} />
                      </td>
                      <td className="py-3 px-4 text-right whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => setDrawerEntry(h)}
                            className="px-2.5 py-1 rounded-lg border border-[var(--line)] bg-[var(--surface)] hover:bg-[var(--surface-hover)] text-xs text-[var(--text-2)]"
                          >
                            Buka
                          </button>
                          <button
                            type="button"
                            onClick={() => onInspectRun(h.id)}
                            aria-label="Inspeksi Step"
                            className="p-1.5 rounded-lg border border-[var(--line)] bg-[var(--surface)] hover:bg-[var(--surface-hover)] text-[var(--text-2)]"
                          >
                            <Eye className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {total > 0 && (
          <PaginationBar
            total={total}
            page={page}
            pageSize={pageSize}
            onPageChange={setPage}
            onPageSizeChange={(n) => setPageSize(n)}
          />
        )}
      </SectionCard>

      {/* Slide-Over Report Markdown Drawer */}
      <SlideDrawer
        open={Boolean(drawerEntry)}
        onClose={() => {
          setDrawerEntry(null);
          setPdfOpen(false);
        }}
        title={drawerEntry?.caseName || 'Detail Laporan'}
        subtitle={
          drawerEntry
            ? `${drawerEntry.ticketNumber || drawerEntry.id} · IRIS ${formatIrisID(drawerEntry.irisCaseId)} · ${drawerCls}`
            : undefined
        }
        wide
      >
        {drawerEntry && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-[var(--line)]">
              <div className="flex flex-wrap items-center gap-2">
                <SeverityBadge severity={drawerEntry.severity} />
                <StatusPill status={drawerCls} label={drawerCls} />
                <StatusPill status={drawerEntry.approvalStatus || drawerEntry.status} />
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {drawerMD && (
                  <>
                    <button
                      type="button"
                      onClick={() => setPdfOpen(true)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[var(--ws-accent-line)] bg-[var(--ws-accent-soft)] text-xs font-semibold text-[var(--ws-accent-text)]"
                    >
                      <FileText className="w-3.5 h-3.5" />
                      Lihat PDF
                    </button>
                    <a
                      href={reportDocxUrl('history', drawerEntry.id)}
                      download
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[var(--line-strong)] bg-[var(--surface-2)] hover:bg-[var(--surface-hover)] text-xs font-medium"
                    >
                      <Download className="w-3.5 h-3.5" />
                      DOCX
                    </a>
                  </>
                )}
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard.writeText(drawerMD);
                    onToast('success', 'Markdown laporan disalin');
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[var(--line-strong)] bg-[var(--surface-2)] hover:bg-[var(--surface-hover)] text-xs font-medium"
                >
                  <Copy className="w-3.5 h-3.5" />
                  Salin MD
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setDrawerEntry(null);
                    onInspectRun(drawerEntry.id);
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[var(--line-strong)] bg-[var(--surface-2)] hover:bg-[var(--surface-hover)] text-xs font-medium"
                >
                  <Eye className="w-3.5 h-3.5" />
                  Inspeksi Step
                </button>
                <button
                  type="button"
                  disabled={delMut.isPending}
                  onClick={() => {
                    if (window.confirm(`Hapus riwayat ${drawerEntry.ticketNumber || drawerEntry.id}?`)) {
                      delMut.mutate(drawerEntry.id);
                    }
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[var(--rose-line)] text-[var(--rose)] hover:bg-[var(--rose-bg)] text-xs font-medium"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  Hapus
                </button>
              </div>
            </div>

            {drawerIPs.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-xs text-[var(--muted)] mr-1">Indikator IP:</span>
                {drawerIPs.map((ip) => (
                  <button
                    key={ip}
                    type="button"
                    onClick={() => onInspectIP(ip)}
                    className="font-mono-tabular text-xs px-2.5 py-0.5 rounded-full bg-[var(--ws-accent-soft)] text-[var(--ws-accent-text)] border border-[var(--ws-accent-line)]"
                  >
                    {ip}
                  </button>
                ))}
              </div>
            )}

            <div className="rounded-xl border border-[var(--line)] bg-[var(--surface-2)] p-4">
              {drawerMD ? (
                <div dangerouslySetInnerHTML={{ __html: renderSafeMarkdownHTML(drawerMD) }} />
              ) : (
                <div className="text-xs text-[var(--muted)] italic">Tidak ada konten Markdown pada entri ini.</div>
              )}
            </div>
          </div>
        )}
      </SlideDrawer>

      {drawerEntry && drawerMD && (
        <ReportPreviewModal
          open={pdfOpen}
          onClose={() => setPdfOpen(false)}
          title={drawerEntry.caseName || drawerEntry.ticketNumber || drawerEntry.id}
          pdfUrl={reportPdfUrl('history', drawerEntry.id, false)}
          docxUrl={reportDocxUrl('history', drawerEntry.id)}
        />
      )}
    </div>
  );
}
