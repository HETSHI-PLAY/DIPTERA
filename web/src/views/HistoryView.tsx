import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ChevronDown,
  Clock,
  Copy,
  Download,
  ExternalLink,
  Eye,
  FileJson,
  FileText,
  MoreHorizontal,
  RotateCcw,
  Search,
  Trash2,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  deleteHistory,
  getHistoryRawLog,
  getStudioOverview,
  listHistory,
  listUserDirectory,
  reportDocxUrl,
  reportPdfUrl,
  type HistoryEntry,
} from '../lib/api';
import { copyToClipboard } from '../lib/clipboard';
import { renderSafeMarkdownHTML, resolveCaseAttackerIPs } from '../lib/markdown';
import { buildIrisCaseUrl, formatIrisID } from '../lib/numbering';
import { DateTimeRangePicker } from '../components/ui/DateTimeRangePicker';
import { ReportPreviewModal } from '../components/ui/ReportPreviewModal';
import { EmptyState, PaginationBar, SectionCard, SeverityBadge, SlideDrawer, StatusPill } from '../components/ui/Primitives';

export function HistoryView({
  workspace,
  irisBaseUrl,
  onInspectRun,
  onInspectIP,
  onRepeatCase,
  onToast,
}: {
  workspace: 'asoc' | 'soc';
  irisBaseUrl?: string;
  onInspectRun: (runId: string) => void;
  onInspectIP: (ip: string) => void;
  onRepeatCase?: (meta: { workspace: string; tenant?: string; ticketNumber?: string; irisCaseId?: string }) => void;
  onToast: (tone: 'success' | 'error' | 'info', text: string) => void;
}) {
  const qc = useQueryClient();
  const [search, setSearch] = useState('');
  const [tenant, setTenant] = useState('all');
  const [mode, setMode] = useState('all');
  const [creator, setCreator] = useState('all');
  const [range, setRange] = useState<{ from: string; to: string }>({ from: '', to: '' });
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [drawerEntry, setDrawerEntry] = useState<HistoryEntry | null>(null);
  const [pdfOpen, setPdfOpen] = useState(false);
  const [copyingLogId, setCopyingLogId] = useState<string | null>(null);
  const [drawerMoreOpen, setDrawerMoreOpen] = useState(false);
  const [showAllDrawerIPs, setShowAllDrawerIPs] = useState(false);
  const drawerMoreRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setDrawerMoreOpen(false);
    setShowAllDrawerIPs(false);
  }, [drawerEntry?.id]);

  useEffect(() => {
    if (!drawerMoreOpen) return;
    const onDown = (e: MouseEvent) => {
      if (drawerMoreRef.current && !drawerMoreRef.current.contains(e.target as Node)) {
        setDrawerMoreOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setDrawerMoreOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [drawerMoreOpen]);

  useEffect(() => {
    setTenant('all');
    setMode('all');
    setPage(1);
  }, [workspace]);

  useEffect(() => {
    setPage(1);
  }, [workspace, tenant, mode, creator, search, range.from, range.to, pageSize]);

  const studioQ = useQuery({ queryKey: ['studio-overview'], queryFn: getStudioOverview });
  const usersQ = useQuery({ queryKey: ['users-directory'], queryFn: listUserDirectory });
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
        creator: creator === 'all' ? '' : creator,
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

  const handleCopyRawLog = async (entryId: string) => {
    setCopyingLogId(entryId);
    try {
      const res = await getHistoryRawLog(entryId);
      const ok = await copyToClipboard(res.rawLog);
      onToast(ok ? 'success' : 'error', ok ? 'Raw log alert berhasil disalin ke clipboard' : 'Gagal menyalin raw log');
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Raw log tidak tersedia untuk entri ini');
    } finally {
      setCopyingLogId(null);
    }
  };

  const items = histQ.data?.items ?? [];
  const total = histQ.data?.total ?? items.length;
  const drawerMD = drawerEntry?.data?.reportMarkdown ?? drawerEntry?.data?.markdown ?? '';
  const drawerCls = drawerEntry?.data?.reportClassification ?? drawerEntry?.data?.classification ?? '-';
  const drawerIPChips = useMemo(
    () => resolveCaseAttackerIPs(drawerEntry?.data as Record<string, unknown> | undefined, drawerMD),
    [drawerEntry?.data, drawerMD],
  );
  const repeatLabel = workspace === 'asoc' ? 'Ulangi' : 'Duplikat';

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-[25px] font-bold tracking-tight text-[var(--text)] font-display">Riwayat</h1>
        <span className="text-xs font-mono-tabular text-[var(--muted)]">{total} kasus ditemukan</span>
      </div>

      {/* Unified Filter Bar */}
      <search className="rounded-xl glass-card p-3 flex flex-wrap items-center gap-2.5">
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
          aria-label="Filter tenant"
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
            aria-label="Filter mode"
            className="h-[38px] px-3 rounded-lg border border-[var(--line-strong)] bg-[var(--surface-2)] text-xs text-[var(--text)]"
          >
            <option value="all">Semua Mode</option>
            <option value="reporting">Reporting</option>
            <option value="repeating">Repeating</option>
          </select>
        )}

        <select
          value={creator}
          onChange={(e) => setCreator(e.target.value)}
          aria-label="Filter pembuat"
          className="h-[38px] px-3 rounded-lg border border-[var(--line-strong)] bg-[var(--surface-2)] text-xs text-[var(--text)] min-w-[165px]"
        >
          <option value="all">Semua Pembuat</option>
          {(usersQ.data?.users ?? []).map((u) => (
            <option key={u.id} value={u.displayName || u.username}>
              {u.displayName || u.username} (@{u.username})
            </option>
          ))}
        </select>
      </search>

      {/* Diptera v2 Parity History Table */}
      <SectionCard noPadding>
        {items.length === 0 ? (
          <div className="p-6">
            <EmptyState
              icon={<Clock className="w-5 h-5" />}
              title="Riwayat tidak ditemukan"
              description="Coba ubah kata kunci pencarian, pembuat, tenant, atau rentang waktu WIB."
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
                  <th className="py-3 px-3 font-semibold whitespace-nowrap">Analis (Buat / Review)</th>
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
                        <div className="text-xs font-mono-tabular text-[var(--muted)] mt-0.5 capitalize">{h.mode}</div>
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
                      <td className="py-3 px-3 whitespace-nowrap">
                        <div className="space-y-0.5 text-xs">
                          <div className="flex items-center gap-1.5">
                            <span className="px-1.5 py-0.2 rounded bg-[var(--control)] text-[var(--muted)] font-mono-tabular">Buat</span>
                            <span className="font-medium text-[var(--text)]">{h.createdByName || '-'}</span>
                          </div>
                          {h.reviewedByName ? (
                            <div className="flex items-center gap-1.5">
                              <span className="px-1.5 py-0.2 rounded bg-[var(--green-bg)] text-[var(--green)] font-mono-tabular">Review</span>
                              <span className="font-medium text-[var(--text-2)]">{h.reviewedByName}</span>
                            </div>
                          ) : (
                            <div className="text-[var(--muted)] font-mono-tabular">Belum direview</div>
                          )}
                        </div>
                      </td>
                      <td className="py-3 px-4 text-right whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => setDrawerEntry(h)}
                            className="h-[30px] px-2.5 rounded-lg border border-[var(--line)] bg-[var(--surface-2)] hover:bg-[var(--surface-hover)] text-xs font-medium text-[var(--text)]"
                          >
                            Buka
                          </button>
                          {h.hasRawLog && (
                            <button
                              type="button"
                              disabled={copyingLogId === h.id}
                              onClick={() => void handleCopyRawLog(h.id)}
                              title="Salin raw alert log JSON ke clipboard"
                              className="h-[30px] inline-flex items-center gap-1 px-2.5 rounded-lg border border-[var(--line)] bg-[var(--surface-2)] hover:bg-[var(--surface-hover)] text-xs font-medium text-[var(--text-2)] disabled:opacity-60"
                            >
                              <FileJson className="w-3.5 h-3.5" />
                              {copyingLogId === h.id ? 'Menyalin...' : 'Salin Log'}
                            </button>
                          )}
                          {onRepeatCase && (
                            <button
                              type="button"
                              onClick={() =>
                                onRepeatCase({
                                  workspace: h.workspace,
                                  tenant: h.tenant,
                                  ticketNumber: h.ticketNumber,
                                  irisCaseId: h.irisCaseId,
                                })
                              }
                              title={workspace === 'asoc' ? 'Ulangi case ini sebagai Repeating draft' : 'Duplikat metadata case ke antrean'}
                              className="h-[30px] inline-flex items-center gap-1 px-2.5 rounded-lg border border-[var(--ws-accent-line)] bg-[var(--ws-accent-soft)] hover:opacity-90 text-xs font-semibold text-[var(--ws-accent-text)]"
                            >
                              <RotateCcw className="w-3.5 h-3.5" />
                              {repeatLabel}
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => onInspectRun(h.id)}
                            title="Inspeksi Step Eksekusi"
                            aria-label="Inspeksi Step"
                            className="h-[30px] w-[30px] inline-flex items-center justify-center rounded-lg border border-[var(--line)] bg-[var(--surface-2)] hover:bg-[var(--surface-hover)] text-[var(--text-2)]"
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
            <div className="pb-3 border-b border-[var(--line)] space-y-2.5">
              {/* Row 1: Badges + Analis metadata + IRIS link */}
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="space-y-1.5 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <SeverityBadge severity={drawerEntry.severity} />
                    <StatusPill status={drawerCls} label={drawerCls} />
                    <StatusPill status={drawerEntry.approvalStatus || drawerEntry.status} />
                  </div>
                  <div className="text-xs font-mono-tabular text-[var(--muted)]">
                    Pembuat: <strong className="text-[var(--text)]">{drawerEntry.createdByName || '-'}</strong>
                    {' · '}
                    Reviewer: <strong className="text-[var(--text)]">{drawerEntry.reviewedByName || 'Belum direview'}</strong>
                  </div>
                </div>

                {(() => {
                  const irisHref = buildIrisCaseUrl(irisBaseUrl, drawerEntry.irisCaseId);
                  return irisHref ? (
                    <a
                      href={irisHref}
                      target="_blank"
                      rel="noopener noreferrer"
                      title={`Buka DFIR-IRIS Case ${formatIrisID(drawerEntry.irisCaseId)} di tab baru`}
                      className="h-[32px] inline-flex items-center gap-1.5 px-2.5 rounded-lg border border-[var(--ws-accent-line)] bg-[var(--ws-accent-soft)] text-xs font-semibold text-[var(--ws-accent-text)] hover:opacity-90 shrink-0"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      IRIS {formatIrisID(drawerEntry.irisCaseId)}
                    </a>
                  ) : null;
                })()}
              </div>

              {/* Row 2: Segmented Document & Log Bar + Operations + Lainnya Menu */}
              <div className="flex flex-wrap items-center justify-between gap-2 pt-2.5 border-t border-[var(--line)]/60">
                <div className="flex flex-wrap items-center gap-2">
                  <div className="inline-flex items-center rounded-lg border border-[var(--line-strong)] bg-[var(--surface-2)] divide-x divide-[var(--line)] overflow-hidden">
                    {drawerMD && (
                      <>
                        <button
                          type="button"
                          onClick={() => setPdfOpen(true)}
                          className="h-[32px] inline-flex items-center gap-1.5 px-2.5 bg-[var(--ws-accent-soft)] text-xs font-semibold text-[var(--ws-accent-text)] hover:opacity-90 transition-opacity"
                        >
                          <FileText className="w-3.5 h-3.5" />
                          Lihat PDF
                        </button>
                        <a
                          href={reportDocxUrl('history', drawerEntry.id)}
                          download
                          className="h-[32px] inline-flex items-center gap-1.5 px-2.5 text-xs font-medium text-[var(--text-2)] hover:bg-[var(--surface-hover)] transition-colors"
                        >
                          <Download className="w-3.5 h-3.5" />
                          DOCX
                        </a>
                      </>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        void copyToClipboard(drawerMD).then((ok) =>
                          onToast(ok ? 'success' : 'error', ok ? 'Markdown laporan disalin' : 'Gagal menyalin Markdown'),
                        );
                      }}
                      className="h-[32px] inline-flex items-center gap-1.5 px-2.5 text-xs font-medium text-[var(--text-2)] hover:bg-[var(--surface-hover)] transition-colors"
                    >
                      <Copy className="w-3.5 h-3.5" />
                      Salin MD
                    </button>
                    {drawerEntry.hasRawLog && (
                      <button
                        type="button"
                        disabled={copyingLogId === drawerEntry.id}
                        onClick={() => void handleCopyRawLog(drawerEntry.id)}
                        className="h-[32px] inline-flex items-center gap-1.5 px-2.5 text-xs font-medium text-[var(--text-2)] hover:bg-[var(--surface-hover)] transition-colors disabled:opacity-50"
                      >
                        <FileJson className="w-3.5 h-3.5" />
                        {copyingLogId === drawerEntry.id ? 'Menyalin...' : 'Salin Log'}
                      </button>
                    )}
                  </div>

                  <button
                    type="button"
                    onClick={() => {
                      setDrawerEntry(null);
                      onInspectRun(drawerEntry.id);
                    }}
                    className="h-[32px] inline-flex items-center gap-1.5 px-2.5 rounded-lg border border-[var(--line-strong)] bg-[var(--surface-2)] hover:bg-[var(--surface-hover)] text-xs font-medium text-[var(--text-2)]"
                  >
                    <Eye className="w-3.5 h-3.5" />
                    Inspeksi Step
                  </button>

                  {onRepeatCase && (
                    <button
                      type="button"
                      onClick={() => {
                        const target = drawerEntry;
                        setDrawerEntry(null);
                        onRepeatCase({
                          workspace: target.workspace,
                          tenant: target.tenant,
                          ticketNumber: target.ticketNumber,
                          irisCaseId: target.irisCaseId,
                        });
                      }}
                      className="h-[32px] inline-flex items-center gap-1.5 px-2.5 rounded-lg border border-[var(--ws-accent-line)] bg-[var(--ws-accent-soft)] text-xs font-semibold text-[var(--ws-accent-text)]"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      {repeatLabel}
                    </button>
                  )}
                </div>

                <div className="relative shrink-0" ref={drawerMoreRef}>
                  <button
                    type="button"
                    onClick={() => setDrawerMoreOpen((v) => !v)}
                    aria-expanded={drawerMoreOpen}
                    aria-haspopup="menu"
                    className="h-[32px] inline-flex items-center gap-1.5 px-2.5 rounded-lg border border-[var(--line-strong)] bg-[var(--surface-2)] hover:bg-[var(--surface-hover)] text-xs font-medium text-[var(--text-2)] transition-colors"
                  >
                    <MoreHorizontal className="w-3.5 h-3.5" />
                    <span>Lainnya</span>
                    <ChevronDown className="w-3 h-3 opacity-75" />
                  </button>

                  {drawerMoreOpen && (
                    <div
                      role="menu"
                      className="absolute right-0 top-full mt-1.5 z-50 min-w-[185px] rounded-xl border border-[var(--line-strong)] bg-[var(--surface-solid)] shadow-lg p-1"
                    >
                      <button
                        type="button"
                        role="menuitem"
                        disabled={delMut.isPending}
                        onClick={() => {
                          setDrawerMoreOpen(false);
                          if (window.confirm(`Hapus riwayat ${drawerEntry.ticketNumber || drawerEntry.id}?`)) {
                            delMut.mutate(drawerEntry.id);
                          }
                        }}
                        className="w-full flex items-center gap-2 px-2.5 py-2 rounded-lg text-left text-xs font-semibold text-[var(--rose)] hover:bg-[var(--rose-bg)] transition-colors disabled:opacity-50"
                      >
                        <Trash2 className="w-3.5 h-3.5 shrink-0" />
                        <span>Hapus Riwayat</span>
                      </button>
                    </div>
                  )}
                </div>
              </div>
            </div>

            {drawerIPChips.length > 0 && (
              <div
                className={`flex flex-wrap items-center gap-1.5 ${
                  showAllDrawerIPs ? 'max-h-36 overflow-y-auto overscroll-contain pr-1' : ''
                }`}
              >
                <span className="text-xs text-[var(--muted)] mr-1">Indikator IP:</span>
                {(showAllDrawerIPs ? drawerIPChips : drawerIPChips.slice(0, 5)).map((chip) => {
                  const metaBadge = [
                    typeof chip.abuseScore === 'number' && chip.abuseScore > 0 ? `${chip.abuseScore}%` : '',
                    typeof chip.hits === 'number' && chip.hits > 1 ? `${chip.hits}x` : '',
                  ]
                    .filter(Boolean)
                    .join(' · ');
                  return (
                    <button
                      key={chip.ip}
                      type="button"
                      onClick={() => onInspectIP(chip.ip)}
                      title={
                        chip.isPrimary
                          ? 'IP penyerang utama pada laporan ini — klik untuk inspeksi profil aktor'
                          : 'Klik untuk inspeksi profil aktor'
                      }
                      className={`inline-flex items-center gap-1.5 font-mono-tabular text-xs px-2.5 py-0.5 rounded-full border transition-colors ${
                        chip.isPrimary
                          ? 'bg-[var(--ws-accent-soft)] text-[var(--ws-accent-text)] border-[var(--ws-accent-line)] font-semibold'
                          : 'bg-[var(--surface-2)] text-[var(--text-2)] border-[var(--line-strong)] hover:bg-[var(--surface-hover)]'
                      }`}
                    >
                      <span>{chip.ip}</span>
                      {metaBadge && <span className="text-[10px] opacity-80">({metaBadge})</span>}
                    </button>
                  );
                })}
                {drawerIPChips.length > 5 && (
                  <button
                    type="button"
                    onClick={() => setShowAllDrawerIPs((v) => !v)}
                    className="inline-flex items-center font-mono-tabular text-xs px-2.5 py-0.5 rounded-full border border-[var(--ws-accent-line)] bg-[var(--ws-accent-soft)] text-[var(--ws-accent-text)] hover:opacity-90 font-semibold transition-opacity"
                  >
                    {showAllDrawerIPs ? 'Ringkas (Top 5)' : `Tampilkan semua (+${drawerIPChips.length - 5})`}
                  </button>
                )}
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
