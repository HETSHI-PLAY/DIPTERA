import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  ArrowDownWideNarrow,
  ArrowUpNarrowWide,
  Ban,
  CheckCircle2,
  ChevronDown,
  Clock,
  Copy,
  Download,
  Edit3,
  ExternalLink,
  FileText,
  Filter,
  Maximize2,
  Minimize2,
  MoreHorizontal,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Sparkles,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  cancelApproval,
  checkApprovalDeadlines,
  decideApproval,
  deleteApproval,
  getApproval,
  getStudioOverview,
  listApprovals,
  listUserDirectory,
  purgeApprovals,
  reportDocxUrl,
  reportPdfUrl,
  retryDeliveryChannel,
  syncApprovalClassification,
  updateApprovalInline,
} from '../lib/api';
import { copyToClipboard } from '../lib/clipboard';
import { resolveCaseAttackerIPs, renderSafeMarkdownHTML } from '../lib/markdown';
import { buildIrisCaseUrl, formatIrisID } from '../lib/numbering';
import { DateTimeRangePicker } from '../components/ui/DateTimeRangePicker';
import { PurgeConfirmModal } from '../components/ui/PurgeConfirmModal';
import { ReportPreviewModal } from '../components/ui/ReportPreviewModal';
import { EmptyState, PaginationBar, SectionCard, SeverityBadge, StatusPill } from '../components/ui/Primitives';

type SortByKey = 'time' | 'case' | 'severity';
type SortDirKey = 'desc' | 'asc';

export function ApprovalView({
  workspace,
  irisBaseUrl,
  currentUserId,
  initialApprovalId,
  onSelectApprovalId,
  onInspectIP,
  onRepeatCase,
  onToast,
}: {
  workspace: 'asoc' | 'soc';
  irisBaseUrl?: string;
  currentUserId?: string;
  initialApprovalId?: string;
  onSelectApprovalId?: (id: string | null) => void;
  onInspectIP: (ip: string) => void;
  onRepeatCase?: (meta: { workspace: string; tenant?: string; ticketNumber?: string; irisCaseId?: string }) => void;
  onToast: (tone: 'success' | 'error' | 'info', text: string) => void;
}) {
  const qc = useQueryClient();
  const [statusFilter, setStatusFilter] = useState<'pending' | 'all' | 'approved' | 'rejected' | 'expired' | 'cancelled'>('pending');
  const [searchQ, setSearchQ] = useState('');
  const [tenantFilter, setTenantFilter] = useState('all');
  const [severityFilter, setSeverityFilter] = useState('all');
  const [classificationFilter, setClassificationFilter] = useState('all');
  const [creatorFilter, setCreatorFilter] = useState('all');
  const [range, setRange] = useState<{ from: string; to: string }>({ from: '', to: '' });
  const [sortBy, setSortBy] = useState<SortByKey>('time');
  const [sortDir, setSortDir] = useState<SortDirKey>('desc');
  const [filterOpen, setFilterOpen] = useState(false);
  const filterPopRef = useRef<HTMLDivElement>(null);

  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [selectedId, setSelectedId] = useState<string | null>(initialApprovalId ?? null);

  const [editing, setEditing] = useState(false);
  const [enlarged, setEnlarged] = useState(false);
  const [pdfPreviewOpen, setPdfPreviewOpen] = useState(false);
  const [draftMD, setDraftMD] = useState('');
  const [draftCls, setDraftCls] = useState('True Positive');
  const [draftSev, setDraftSev] = useState('Medium');
  const [reason, setReason] = useState('');

  const [deleteTargetId, setDeleteTargetId] = useState<string | null>(null);
  const [cancelTargetId, setCancelTargetId] = useState<string | null>(null);
  const [purgeOpen, setPurgeOpen] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [showAllIPs, setShowAllIPs] = useState(false);
  const moreMenuRef = useRef<HTMLDivElement>(null);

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

  useEffect(() => {
    setTenantFilter('all');
  }, [workspace]);

  useEffect(() => {
    if (initialApprovalId) {
      setSelectedId(initialApprovalId);
    }
  }, [initialApprovalId]);

  useEffect(() => {
    setPage(1);
  }, [
    workspace,
    statusFilter,
    searchQ,
    tenantFilter,
    severityFilter,
    classificationFilter,
    creatorFilter,
    range.from,
    range.to,
    sortBy,
    sortDir,
    pageSize,
  ]);

  useEffect(() => {
    if (!filterOpen) return;
    const onDown = (e: MouseEvent) => {
      if (filterPopRef.current && !filterPopRef.current.contains(e.target as Node)) {
        setFilterOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setFilterOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [filterOpen]);

  useEffect(() => {
    setMoreMenuOpen(false);
    setShowAllIPs(false);
  }, [selectedId]);

  useEffect(() => {
    if (!moreMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (moreMenuRef.current && !moreMenuRef.current.contains(e.target as Node)) {
        setMoreMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMoreMenuOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [moreMenuOpen]);

  const listQ = useQuery({
    queryKey: [
      'approvals',
      workspace,
      statusFilter,
      searchQ,
      tenantFilter,
      severityFilter,
      classificationFilter,
      creatorFilter,
      range.from,
      range.to,
      sortBy,
      sortDir,
      page,
      pageSize,
    ],
    queryFn: () =>
      listApprovals({
        workspace,
        status: statusFilter,
        q: searchQ,
        tenant: tenantFilter,
        severity: severityFilter,
        classification: classificationFilter,
        creator: creatorFilter,
        from: range.from,
        to: range.to,
        sortBy,
        sortDir,
        limit: pageSize,
        offset: (page - 1) * pageSize,
      }),
    refetchInterval: 10000,
  });

  const activeFilterCount =
    (tenantFilter !== 'all' ? 1 : 0) +
    (severityFilter !== 'all' ? 1 : 0) +
    (classificationFilter !== 'all' ? 1 : 0) +
    (creatorFilter !== 'all' ? 1 : 0) +
    (range.from || range.to ? 1 : 0);

  const resetAllFilters = () => {
    setTenantFilter('all');
    setSeverityFilter('all');
    setClassificationFilter('all');
    setCreatorFilter('all');
    setRange({ from: '', to: '' });
    setSortBy('time');
    setSortDir('desc');
  };

  const quickSortLabel = useMemo(() => {
    if (sortBy === 'case') return sortDir === 'asc' ? 'IRIS: Kecil -> Besar' : 'IRIS: Besar -> Kecil';
    if (sortBy === 'severity') return sortDir === 'desc' ? 'Severity: Tertinggi' : 'Severity: Terendah';
    return sortDir === 'desc' ? 'Waktu: Terbaru -> Terlama' : 'Waktu: Terlama -> Terbaru';
  }, [sortBy, sortDir]);

  const items = listQ.data?.items ?? [];
  const total = listQ.data?.total ?? items.length;
  const activeId = selectedId && items.some((x) => x.id === selectedId) ? selectedId : items[0]?.id ?? null;

  const detailQ = useQuery({
    queryKey: ['approvals', 'detail', activeId],
    queryFn: () => getApproval(activeId!),
    enabled: Boolean(activeId),
    retry: 1,
  });

  const detail = detailQ.data?.approval ?? items.find((x) => x.id === activeId) ?? null;

  useEffect(() => {
    if (detail) {
      setDraftMD(detail.data?.reportMarkdown ?? (detail.data?.markdown as string) ?? '');
      setDraftCls((detail.data?.classification as string) || 'True Positive');
      setDraftSev(detail.severity || 'Medium');
      setEditing(false);
      setReason('');
    }
  }, [detail?.id, detail?.revisionCount]);

  useEffect(() => {
    if (!enlarged) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setEnlarged(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [enlarged]);

  const inlineMut = useMutation({
    mutationFn: () =>
      updateApprovalInline(detail!.id, {
        reportMarkdown: draftMD,
        classification: draftCls,
        severity: draftSev,
      }),
    onSuccess: () => {
      setEditing(false);
      void qc.invalidateQueries({ queryKey: ['approvals'] });
      onToast('success', 'Perubahan Markdown & klasifikasi tersinkron ke DFIR-IRIS');
    },
    onError: (err) => onToast('error', err instanceof Error ? err.message : 'Gagal update inline'),
  });

  const quickClsMut = useMutation({
    mutationFn: ({ id, classification }: { id: string; classification: string }) =>
      syncApprovalClassification(id, { classification }),
    onSuccess: (_res, vars) => {
      void qc.invalidateQueries({ queryKey: ['approvals'] });
      onToast('success', `Klasifikasi diubah ke ${vars.classification} & disinkronkan ke DFIR-IRIS`);
    },
    onError: (err) => onToast('error', err instanceof Error ? err.message : 'Gagal sinkron klasifikasi'),
  });

  const decideMut = useMutation({
    mutationFn: (args: { decision: 'approve' | 'reject' | 'revise'; reviseWithAi?: boolean }) =>
      decideApproval(detail!.id, {
        decision: args.decision,
        reason: reason.trim(),
        reviseWithAi: args.reviseWithAi,
        sync: true,
      }),
    onSuccess: (res) => {
      setReason('');
      void qc.invalidateQueries({ queryKey: ['approvals'] });
      void qc.invalidateQueries({ queryKey: ['rejections'] });
      void qc.invalidateQueries({ queryKey: ['history'] });
      void qc.invalidateQueries({ queryKey: ['queue'] });
      const st = res.approval.status;
      onToast('success', st === 'pending' ? 'Revisi AI Tahap 3 selesai — siap ditinjau ulang' : `Approval diproses (${st})`);
    },
    onError: (err) => onToast('error', err instanceof Error ? err.message : 'Keputusan gagal diproses'),
  });

  const retryChMut = useMutation({
    mutationFn: ({ runId, channel }: { runId: string; channel: string }) => retryDeliveryChannel(runId, channel),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['approvals', 'detail', activeId] });
      onToast('success', 'Channel delivery berhasil dijalankan ulang');
    },
    onError: (err) => onToast('error', err instanceof Error ? err.message : 'Retry channel gagal'),
  });

  const deadlineMut = useMutation({
    mutationFn: checkApprovalDeadlines,
    onSuccess: (r) => {
      void qc.invalidateQueries({ queryKey: ['approvals'] });
      if (r.result.expired === 0) {
        onToast('info', 'Tidak ada case pending yang melewati batas deadline saat ini.');
      } else {
        onToast(
          'info',
          `${r.result.expired} case melewati deadline dan dipindahkan ke tab Kedaluwarsa (IRIS case tidak dihapus otomatis).`,
        );
      }
    },
    onError: (err) => onToast('error', err instanceof Error ? err.message : 'Gagal memeriksa deadline approval'),
  });

  const deleteMut = useMutation({
    mutationFn: ({ id, phrase }: { id: string; phrase: string }) => deleteApproval(id, phrase),
    onSuccess: (r) => {
      setDeleteTargetId(null);
      setEnlarged(false);
      void qc.invalidateQueries({ queryKey: ['approvals'] });
      void qc.invalidateQueries({ queryKey: ['queue'] });
      void qc.invalidateQueries({ queryKey: ['rejections'] });
      onToast(
        'success',
        r.irisDeleted
          ? 'Case dihapus & DFIR-IRIS dihapus'
          : r.irisPreserved
            ? 'Approval dihapus (DFIR-IRIS Closed dipertahankan)'
            : 'Approval & eksekusi dihentikan',
      );
    },
    onError: (err) => onToast('error', err instanceof Error ? err.message : 'Gagal menghapus case'),
  });

  const cancelMut = useMutation({
    mutationFn: ({ id, phrase }: { id: string; phrase: string }) => cancelApproval(id, phrase),
    onSuccess: (r) => {
      setCancelTargetId(null);
      setEnlarged(false);
      void qc.invalidateQueries({ queryKey: ['approvals'] });
      void qc.invalidateQueries({ queryKey: ['queue'] });
      void qc.invalidateQueries({ queryKey: ['rejections'] });
      void qc.invalidateQueries({ queryKey: ['history'] });
      onToast(
        'info',
        r.alreadyCancelled
          ? 'Approval ini sudah berstatus Dibatalkan'
          : 'Case dibatalkan dari approval (DFIR-IRIS dipertahankan tanpa delivery lanjutan)',
      );
    },
    onError: (err) => onToast('error', err instanceof Error ? err.message : 'Gagal membatalkan case'),
  });

  const purgeMut = useMutation({
    mutationFn: (phrase: string) => purgeApprovals({ workspace, status: statusFilter, confirmPhrase: phrase }),
    onSuccess: (r) => {
      setPurgeOpen(false);
      setEnlarged(false);
      void qc.invalidateQueries({ queryKey: ['approvals'] });
      void qc.invalidateQueries({ queryKey: ['queue'] });
      void qc.invalidateQueries({ queryKey: ['rejections'] });
      onToast(
        'success',
        `Purge selesai: ${r.result.deletedCount} approval, ${r.result.irisDeletedCount} IRIS dihapus (${r.result.irisPreservedCount} Closed aman)`,
      );
    },
    onError: (err) => onToast('error', err instanceof Error ? err.message : 'Purge approval gagal'),
  });

  const counts = listQ.data?.counts ?? { pending: 0, approved: 0, rejected: 0, expired: 0, cancelled: 0 };
  const mdText = editing ? draftMD : detail?.data?.reportMarkdown ?? (detail?.data?.markdown as string) ?? '';
  const ipChips = useMemo(
    () => resolveCaseAttackerIPs(detail?.data as Record<string, unknown> | undefined, mdText),
    [detail?.data, mdText],
  );

  const renderDetailContent = () => {
    if (detailQ.isLoading && !detail) {
      return <div className="p-8 text-center text-xs font-mono-tabular text-[var(--muted)]">Memuat detail laporan...</div>;
    }
    if (!detail) return null;
    const isActionable = detail.status === 'pending' || detail.status === 'expired' || detail.status === 'expired_preserved';
    const isExpiredStatus = detail.status === 'expired' || detail.status === 'expired_preserved';
    const isOwnCase = Boolean(currentUserId && detail.createdByUserId && detail.createdByUserId === currentUserId);
    const curClassification = String(detail.data?.classification || detail.data?.lockedClassification || 'True Positive');
    const pdfPreviewLink = reportPdfUrl('approval', detail.id, false);
    const docxDownloadLink = reportDocxUrl('approval', detail.id);

    return (
      <>
        {detailQ.isError && (
          <div className="px-4 py-2 bg-[var(--amber-bg)] border-b border-[var(--amber-line)] text-xs text-[var(--amber)]">
            {detailQ.error instanceof Error ? detailQ.error.message : 'Gagal sinkron detail terbaru — menampilkan cache daftar.'}
          </div>
        )}
        <div className="p-4 border-b border-[var(--line)] bg-[var(--surface-2)] space-y-2.5 shrink-0">
          {(() => {
            const irisHref = buildIrisCaseUrl(irisBaseUrl, detail.irisCaseId);
            const showCancelAction = detail.status !== 'approved' && detail.status !== 'cancelled';
            return (
              <>
                {/* Row 1: Case identity + IRIS link + Quick Classification */}
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <h2 className="text-base font-bold text-[var(--text)] font-display leading-snug">{detail.caseName}</h2>
                    <div className="text-xs font-mono-tabular text-[var(--muted)] mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5">
                      <span>{detail.tenant || '-'}</span>
                      <span>
                        · Pembuat: <strong className="text-[var(--text)]">{detail.createdByName || 'Otomatis'}</strong>
                      </span>
                      {detail.decidedBy && (
                        <span>
                          · Reviewer: <strong className="text-[var(--text)]">{detail.decidedBy}</strong>
                        </span>
                      )}
                      {detail.deadlineAt && <span>· Deadline: {new Date(detail.deadlineAt).toLocaleString('id-ID')}</span>}
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    {irisHref && (
                      <a
                        href={irisHref}
                        target="_blank"
                        rel="noopener noreferrer"
                        title={`Buka DFIR-IRIS Case ${formatIrisID(detail.irisCaseId)} di tab baru`}
                        className="h-[32px] inline-flex items-center gap-1.5 px-2.5 rounded-lg border border-[var(--ws-accent-line)] bg-[var(--ws-accent-soft)] text-xs font-semibold text-[var(--ws-accent-text)] hover:opacity-90"
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                        IRIS {formatIrisID(detail.irisCaseId)}
                      </a>
                    )}
                    {isActionable && !editing && (
                      <select
                        value={curClassification.toLowerCase().includes('false') ? 'False Positive' : 'True Positive'}
                        disabled={quickClsMut.isPending}
                        onChange={(e) => quickClsMut.mutate({ id: detail.id, classification: e.target.value })}
                        title="Ubah cepat TP/FP & sinkron ke DFIR-IRIS"
                        aria-label="Ubah cepat klasifikasi"
                        className={`h-[32px] px-2.5 rounded-lg border text-xs font-semibold transition-colors ${
                          curClassification.toLowerCase().includes('false')
                            ? 'border-[var(--amber-line)] bg-[var(--amber-bg)] text-[var(--amber)]'
                            : 'border-[var(--green-line)] bg-[var(--green-bg)] text-[var(--green)]'
                        }`}
                      >
                        <option value="True Positive">True Positive</option>
                        <option value="False Positive">False Positive</option>
                      </select>
                    )}
                  </div>
                </div>

                {/* Row 2: Segmented Export & Editor Actions + More Actions Menu */}
                <div className="flex flex-wrap items-center justify-between gap-2 pt-2.5 border-t border-[var(--line)]/60">
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="inline-flex items-center rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] divide-x divide-[var(--line)] overflow-hidden">
                      <button
                        type="button"
                        onClick={() => setPdfPreviewOpen(true)}
                        title="Pratinjau PDF via Gotenberg"
                        className="h-[32px] inline-flex items-center gap-1.5 px-2.5 bg-[var(--ws-accent-soft)] text-xs font-semibold text-[var(--ws-accent-text)] hover:opacity-90 transition-opacity"
                      >
                        <FileText className="w-3.5 h-3.5" />
                        Lihat PDF
                      </button>
                      <a
                        href={docxDownloadLink}
                        download
                        title="Unduh laporan format Microsoft Word (.docx)"
                        className="h-[32px] inline-flex items-center gap-1.5 px-2.5 text-xs font-medium text-[var(--text-2)] hover:bg-[var(--surface-hover)] transition-colors"
                      >
                        <Download className="w-3.5 h-3.5" />
                        DOCX
                      </a>
                      <button
                        type="button"
                        onClick={() => {
                          void copyToClipboard(mdText).then((ok) =>
                            onToast(ok ? 'success' : 'error', ok ? 'Markdown laporan disalin' : 'Gagal menyalin Markdown'),
                          );
                        }}
                        className="h-[32px] inline-flex items-center gap-1.5 px-2.5 text-xs font-medium text-[var(--text-2)] hover:bg-[var(--surface-hover)] transition-colors"
                      >
                        <Copy className="w-3.5 h-3.5" />
                        Salin MD
                      </button>
                    </div>

                    {isActionable && (
                      <button
                        type="button"
                        onClick={() => setEditing((v) => !v)}
                        className="h-[32px] inline-flex items-center gap-1.5 px-2.5 rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] hover:bg-[var(--surface-hover)] text-xs font-medium text-[var(--text-2)]"
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                        {editing ? 'Batal Edit' : 'Edit Inline'}
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => setEnlarged((v) => !v)}
                      className="h-[32px] inline-flex items-center gap-1.5 px-2.5 rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] hover:bg-[var(--surface-hover)] text-xs font-medium text-[var(--text-2)]"
                    >
                      {enlarged ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
                      {enlarged ? 'Kecilkan' : 'Perbesar'}
                    </button>

                    {(detail.status === 'rejected' || detail.status === 'denied') && onRepeatCase && detail.workspace === 'asoc' && (
                      <button
                        type="button"
                        onClick={() =>
                          onRepeatCase({
                            workspace: detail.workspace,
                            tenant: detail.tenant,
                            ticketNumber: String(detail.data?.ticketNumber || ''),
                            irisCaseId: detail.irisCaseId,
                          })
                        }
                        className="h-[32px] inline-flex items-center gap-1.5 px-2.5 rounded-lg border border-[var(--ws-accent-line)] bg-[var(--ws-accent-soft)] text-[var(--ws-accent-text)] text-xs font-semibold"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                        Ulangi
                      </button>
                    )}
                  </div>

                  <div className="relative shrink-0" ref={moreMenuRef}>
                    <button
                      type="button"
                      onClick={() => setMoreMenuOpen((v) => !v)}
                      aria-expanded={moreMenuOpen}
                      aria-haspopup="menu"
                      className="h-[32px] inline-flex items-center gap-1.5 px-2.5 rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] hover:bg-[var(--surface-hover)] text-xs font-medium text-[var(--text-2)] transition-colors"
                    >
                      <MoreHorizontal className="w-3.5 h-3.5" />
                      <span>Lainnya</span>
                      <ChevronDown className="w-3 h-3 opacity-75" />
                    </button>

                    {moreMenuOpen && (
                      <div
                        role="menu"
                        className="absolute right-0 top-full mt-1.5 z-50 min-w-[205px] rounded-xl border border-[var(--line-strong)] bg-[var(--surface)] shadow-lg p-1 space-y-0.5"
                      >
                        {showCancelAction && (
                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => {
                              setMoreMenuOpen(false);
                              setCancelTargetId(detail.id);
                            }}
                            title="Batalkan case dari antrean approval tanpa menghapus di DFIR-IRIS & tanpa delivery lanjutan (3FA)"
                            className="w-full flex items-center gap-2 px-2.5 py-2 rounded-lg text-left text-xs font-semibold text-[var(--amber)] hover:bg-[var(--amber-bg)] transition-colors"
                          >
                            <Ban className="w-3.5 h-3.5 shrink-0" />
                            <span>Cancel Case (3FA)</span>
                          </button>
                        )}
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setMoreMenuOpen(false);
                            setDeleteTargetId(detail.id);
                          }}
                          title="Hentikan eksekusi & hapus case dari DFIR-IRIS (3FA)"
                          className="w-full flex items-center gap-2 px-2.5 py-2 rounded-lg text-left text-xs font-semibold text-[var(--rose)] hover:bg-[var(--rose-bg)] transition-colors"
                        >
                          <Trash2 className="w-3.5 h-3.5 shrink-0" />
                          <span>Hapus Case (3FA)</span>
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              </>
            );
          })()}

          {isActionable && isOwnCase && (
            <div className="px-3 py-2 rounded-lg border border-[var(--amber-line)] bg-[var(--amber-bg)] text-xs text-[var(--amber)] flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>Case ini dibuat oleh Anda sendiri — sebaiknya di-review dan disetujui oleh analis lain.</span>
            </div>
          )}

          {!isActionable && (detail.decidedBy || detail.reason) && (
            <div className="px-3 py-2 rounded-lg border border-[var(--line)] bg-[var(--surface)] text-xs text-[var(--text-2)] flex flex-wrap items-center justify-between gap-2">
              <span>
                Keputusan oleh <strong>{detail.decidedBy || '-'}</strong>
                {detail.decidedAt && ` pada ${new Date(detail.decidedAt).toLocaleString('id-ID')} WIB`}
              </span>
              {detail.reason && <span className="font-mono-tabular text-[var(--muted)]">Catatan: {detail.reason}</span>}
            </div>
          )}

          <ReportPreviewModal
            open={pdfPreviewOpen}
            onClose={() => setPdfPreviewOpen(false)}
            title={detail.caseName || `IRIS ${formatIrisID(detail.irisCaseId)}`}
            pdfUrl={pdfPreviewLink}
            docxUrl={docxDownloadLink}
          />

          {editing && (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 pt-1">
              <select
                value={draftCls}
                onChange={(e) => setDraftCls(e.target.value)}
                className="h-[38px] px-3 rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] text-xs font-semibold"
              >
                <option value="True Positive">True Positive</option>
                <option value="False Positive">False Positive</option>
              </select>
              <select
                value={draftSev}
                onChange={(e) => setDraftSev(e.target.value)}
                className="h-[38px] px-3 rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] text-xs font-semibold"
              >
                <option value="Critical">Critical</option>
                <option value="High">High</option>
                <option value="Medium">Medium</option>
                <option value="Low">Low</option>
              </select>
              <button
                type="button"
                disabled={inlineMut.isPending}
                onClick={() => inlineMut.mutate()}
                className="h-[38px] inline-flex items-center justify-center gap-1.5 px-3 rounded-lg bg-[var(--primary-bg)] text-[var(--primary-ink)] text-xs font-semibold"
              >
                <Save className="w-3.5 h-3.5" />
                {inlineMut.isPending ? 'Menyimpan...' : 'Simpan & Sinkron IRIS'}
              </button>
            </div>
          )}
        </div>

        {ipChips.length > 0 && (
          <div
            className={`px-4 py-2 border-b border-[var(--line)] flex flex-wrap items-center gap-1.5 shrink-0 ${
              showAllIPs ? 'max-h-36 overflow-y-auto overscroll-contain' : ''
            }`}
          >
            <span className="text-xs text-[var(--muted)] mr-1">Indikator IP:</span>
            {(showAllIPs ? ipChips : ipChips.slice(0, 5)).map((chip) => {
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
            {ipChips.length > 5 && (
              <button
                type="button"
                onClick={() => setShowAllIPs((v) => !v)}
                className="inline-flex items-center font-mono-tabular text-xs px-2.5 py-0.5 rounded-full border border-[var(--ws-accent-line)] bg-[var(--ws-accent-soft)] text-[var(--ws-accent-text)] hover:opacity-90 font-semibold transition-opacity"
              >
                {showAllIPs ? 'Ringkas (Top 5)' : `Tampilkan semua (+${ipChips.length - 5})`}
              </button>
            )}
          </div>
        )}

        {editing ? (
          <div className={`p-4 ${enlarged ? 'flex-1 min-h-0 overflow-y-auto overscroll-contain flex flex-col' : ''}`}>
            <textarea
              rows={enlarged ? 24 : 16}
              value={draftMD}
              onChange={(e) => setDraftMD(e.target.value)}
              className={`w-full p-3 rounded-lg border border-[var(--line-strong)] bg-[var(--bg)] font-mono-tabular text-xs ${
                enlarged ? 'flex-1 min-h-[280px]' : ''
              }`}
            />
          </div>
        ) : (
          <div
            className={`p-5 overflow-y-auto overscroll-contain ${enlarged ? 'flex-1 min-h-0' : 'max-h-[460px]'}`}
            dangerouslySetInnerHTML={{ __html: renderSafeMarkdownHTML(mdText) }}
          />
        )}

        {isActionable && (
          <div className="p-4 border-t border-[var(--line)] bg-[var(--surface-2)] space-y-2.5 shrink-0">
            {isExpiredStatus && (
              <div className="px-3 py-2 rounded-lg border border-[var(--amber-line)] bg-[var(--amber-bg)] text-xs text-[var(--amber)]">
                Case ini melewati batas deadline (Kedaluwarsa). IRIS case tidak dihapus otomatis — Anda masih dapat menyetujui, menolak, merevisi, atau menghapusnya manual via Hapus Case (3FA).
              </div>
            )}
            <input
              type="text"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="Catatan penolakan atau instruksi untuk Revisi AI Tahap 3..."
              className="w-full h-[38px] px-3 rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] text-xs"
            />
            <div className="flex flex-wrap items-center justify-end gap-2">
              <button
                type="button"
                disabled={decideMut.isPending}
                onClick={() => decideMut.mutate({ decision: 'reject', reviseWithAi: false })}
                className="h-[38px] inline-flex items-center gap-1.5 px-3.5 rounded-lg border border-[var(--rose-line)] bg-[var(--surface)] text-[var(--rose)] hover:bg-[var(--rose-bg)] text-xs font-semibold"
              >
                <XCircle className="w-3.5 h-3.5" />
                Tolak
              </button>
              <button
                type="button"
                disabled={decideMut.isPending}
                title="Ulangi Tahap 3 AI dengan instruksi di atas dan perbarui laporan ini"
                onClick={() => decideMut.mutate({ decision: 'revise', reviseWithAi: true })}
                className="h-[38px] inline-flex items-center gap-1.5 px-3.5 rounded-lg border border-[var(--amber-line)] bg-[var(--amber-bg)] text-[var(--amber)] text-xs font-semibold"
              >
                <Sparkles className="w-3.5 h-3.5" />
                Revisi AI
              </button>
              <button
                type="button"
                disabled={decideMut.isPending}
                onClick={() => decideMut.mutate({ decision: 'approve' })}
                className="h-[38px] inline-flex items-center gap-1.5 px-4 rounded-lg bg-[var(--green)] text-white text-xs font-semibold hover:opacity-90"
              >
                <CheckCircle2 className="w-3.5 h-3.5" />
                {decideMut.isPending ? 'Memproses...' : 'Setujui & Kirim'}
              </button>
            </div>
          </div>
        )}

        {(detail.deliveryChannels?.length ?? 0) > 0 && (
          <div className="p-4 border-t border-[var(--line)] bg-[var(--surface-2)] space-y-2">
            <div className="text-xs font-bold text-[var(--text-2)]">Delivery Channels</div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {detail.deliveryChannels!.map((ch) => (
                <div
                  key={ch.id}
                  className="rounded-lg border border-[var(--line)] bg-[var(--surface)] p-2.5 flex items-center justify-between gap-2 text-xs"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="font-mono-tabular font-semibold">{ch.channel}</span>
                      <StatusPill status={ch.status} />
                    </div>
                    <div className="text-xs font-mono-tabular text-[var(--muted)] truncate mt-0.5">
                      {ch.lastError || ch.externalRef || ch.idempotencyKey}
                    </div>
                  </div>
                  {ch.status === 'failed' && detail.jobId && (
                    <button
                      type="button"
                      disabled={retryChMut.isPending}
                      onClick={() => retryChMut.mutate({ runId: detail.jobId!, channel: ch.channel })}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-[var(--primary-bg)] text-[var(--primary-ink)] text-xs font-semibold shrink-0"
                    >
                      <RefreshCw className="w-3 h-3" />
                      Retry
                    </button>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}
      </>
    );
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-[25px] font-bold tracking-tight text-[var(--text)] font-display">Approval</h1>

        <div className="flex flex-wrap items-center gap-2">
          <search className="relative">
            <Search className="w-3.5 h-3.5 text-[var(--muted)] absolute left-3 top-2.5" />
            <input
              type="search"
              value={searchQ}
              onChange={(e) => setSearchQ(e.target.value)}
              placeholder="Cari case, IRIS, tenant, pembuat..."
              aria-label="Cari case atau IRIS"
              className="h-[36px] pl-8 pr-3 rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] text-xs w-56"
            />
          </search>

          <button
            type="button"
            onClick={() => setSortDir((d) => (d === 'desc' ? 'asc' : 'desc'))}
            title="Klik untuk membalik arah urutan ASC <-> DESC"
            className="h-[36px] inline-flex items-center gap-1.5 px-3 rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] hover:bg-[var(--surface-hover)] text-xs font-medium"
          >
            {sortDir === 'desc' ? <ArrowDownWideNarrow className="w-3.5 h-3.5" /> : <ArrowUpNarrowWide className="w-3.5 h-3.5" />}
            <span>{quickSortLabel}</span>
          </button>

          <div ref={filterPopRef} className="relative">
            <button
              type="button"
              onClick={() => setFilterOpen((v) => !v)}
              aria-expanded={filterOpen}
              className={`h-[36px] inline-flex items-center gap-1.5 px-3 rounded-lg border text-xs font-semibold transition-colors ${
                filterOpen || activeFilterCount > 0
                  ? 'border-[var(--ws-accent-line)] bg-[var(--ws-accent-soft)] text-[var(--ws-accent-text)]'
                  : 'border-[var(--line-strong)] bg-[var(--surface)] hover:bg-[var(--surface-hover)] text-[var(--text)]'
              }`}
            >
              <Filter className="w-3.5 h-3.5" />
              <span>Filter &amp; Urutkan</span>
              {activeFilterCount > 0 && (
                <span className="px-1.5 py-0.2 rounded-full bg-[var(--primary-bg)] text-[var(--primary-ink)] font-mono-tabular text-xs">
                  {activeFilterCount}
                </span>
              )}
            </button>

            {filterOpen && (
              <div className="absolute right-0 mt-2 z-50 w-[min(94vw,430px)] rounded-xl border border-[var(--line-strong)] bg-[var(--surface-solid)] backdrop-blur-2xl shadow-2xl p-4 space-y-3.5 text-xs">
                <div className="flex items-center justify-between border-b border-[var(--line)] pb-2">
                  <span className="font-bold text-[var(--text)]">Filter &amp; Pengurutan Approval</span>
                  <button
                    type="button"
                    onClick={() => setFilterOpen(false)}
                    aria-label="Tutup popover filter"
                    className="p-1 rounded hover:bg-[var(--surface-hover)] text-[var(--muted)]"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>

                <div className="space-y-1.5">
                  <div className="font-semibold text-[var(--text-2)]">Urutkan Berdasarkan</div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {(
                      [
                        ['time', 'Waktu'],
                        ['case', 'IRIS ID'],
                        ['severity', 'Severity'],
                      ] as const
                    ).map(([k, lbl]) => (
                      <button
                        key={k}
                        type="button"
                        onClick={() => setSortBy(k)}
                        className={`px-2.5 py-1.5 rounded-lg border font-medium ${
                          sortBy === k
                            ? 'border-[var(--ws-accent-line)] bg-[var(--ws-accent-soft)] text-[var(--ws-accent-text)] font-semibold'
                            : 'border-[var(--line)] bg-[var(--surface-2)] text-[var(--text-2)]'
                        }`}
                      >
                        {lbl}
                      </button>
                    ))}
                    <button
                      type="button"
                      onClick={() => setSortDir((d) => (d === 'desc' ? 'asc' : 'desc'))}
                      className="ml-auto px-2.5 py-1.5 rounded-lg border border-[var(--line-strong)] bg-[var(--surface-2)] font-mono-tabular font-semibold"
                    >
                      {sortDir === 'desc' ? 'DESC' : 'ASC'}
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2.5">
                  {tenants.length > 0 && (
                    <label className="space-y-1">
                      <span className="block font-semibold text-[var(--text-2)]">Tenant</span>
                      <select
                        value={tenantFilter}
                        onChange={(e) => setTenantFilter(e.target.value)}
                        className="w-full h-[36px] px-2.5 rounded-lg border border-[var(--line-strong)] bg-[var(--surface-2)]"
                      >
                        <option value="all">Semua Tenant</option>
                        {tenants.map((t) => (
                          <option key={t.key} value={t.key}>
                            {t.label}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}

                  <label className="space-y-1">
                    <span className="block font-semibold text-[var(--text-2)]">Severity</span>
                    <select
                      value={severityFilter}
                      onChange={(e) => setSeverityFilter(e.target.value)}
                      className="w-full h-[36px] px-2.5 rounded-lg border border-[var(--line-strong)] bg-[var(--surface-2)]"
                    >
                      <option value="all">Semua Severity</option>
                      <option value="Critical">Critical</option>
                      <option value="High">High</option>
                      <option value="Medium">Medium</option>
                      <option value="Low">Low</option>
                    </select>
                  </label>

                  <label className="space-y-1">
                    <span className="block font-semibold text-[var(--text-2)]">Klasifikasi</span>
                    <select
                      value={classificationFilter}
                      onChange={(e) => setClassificationFilter(e.target.value)}
                      className="w-full h-[36px] px-2.5 rounded-lg border border-[var(--line-strong)] bg-[var(--surface-2)]"
                    >
                      <option value="all">Semua Klasifikasi</option>
                      <option value="True Positive">True Positive</option>
                      <option value="False Positive">False Positive</option>
                    </select>
                  </label>

                  <label className="space-y-1">
                    <span className="block font-semibold text-[var(--text-2)]">Pembuat</span>
                    <select
                      value={creatorFilter}
                      onChange={(e) => setCreatorFilter(e.target.value)}
                      className="w-full h-[36px] px-2.5 rounded-lg border border-[var(--line-strong)] bg-[var(--surface-2)]"
                    >
                      <option value="all">Semua Pembuat</option>
                      {(usersQ.data?.users ?? []).map((u) => (
                        <option key={u.id} value={u.displayName || u.username}>
                          {u.displayName || u.username}
                        </option>
                      ))}
                      <option value="unknown">n8n / Otomatis</option>
                    </select>
                  </label>
                </div>

                <div className="space-y-1">
                  <span className="block font-semibold text-[var(--text-2)]">Rentang Waktu (WIB)</span>
                  <DateTimeRangePicker from={range.from} to={range.to} onChange={setRange} />
                </div>

                <div className="flex items-center justify-between pt-2 border-t border-[var(--line)]">
                  <button
                    type="button"
                    onClick={resetAllFilters}
                    className="px-3 py-1.5 rounded-lg border border-[var(--line)] hover:bg-[var(--surface-hover)] text-[var(--muted)] font-medium"
                  >
                    Reset Filter
                  </button>
                  <button
                    type="button"
                    onClick={() => setFilterOpen(false)}
                    className="px-3.5 py-1.5 rounded-lg bg-[var(--primary-bg)] text-[var(--primary-ink)] font-semibold"
                  >
                    Terapkan
                  </button>
                </div>
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={() => void listQ.refetch()}
            title="Segarkan daftar approval"
            aria-label="Segarkan"
            className="h-[36px] w-[36px] inline-flex items-center justify-center rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] hover:bg-[var(--surface-hover)]"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${listQ.isFetching ? 'animate-spin' : ''}`} />
          </button>

          <button
            type="button"
            disabled={deadlineMut.isPending}
            title="Periksa case pending yang melewati batas deadline WIB dan pindahkan ke tab Kedaluwarsa tanpa menghapus case di DFIR-IRIS."
            onClick={() => deadlineMut.mutate()}
            className="h-[36px] inline-flex items-center gap-1.5 px-3 rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] hover:bg-[var(--surface-hover)] text-xs font-medium disabled:opacity-60"
          >
            <Clock className={`w-3.5 h-3.5 ${deadlineMut.isPending ? 'animate-spin' : ''}`} />
            {deadlineMut.isPending ? 'Mengecek...' : 'Cek Deadline'}
          </button>

          <button
            type="button"
            onClick={() => setPurgeOpen(true)}
            className="h-[36px] inline-flex items-center gap-1.5 px-3 rounded-lg border border-[var(--rose-line)] bg-[var(--rose-bg)] text-[var(--rose)] text-xs font-semibold"
          >
            <Trash2 className="w-3.5 h-3.5" />
            Purge Semua
          </button>
        </div>
      </div>

      {/* Status Filter Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          {(
            [
              ['pending', `Pending (${counts.pending})`],
              ['approved', `Disetujui (${counts.approved})`],
              ['rejected', `Ditolak (${counts.rejected})`],
              ['expired', `Kedaluwarsa (${counts.expired})`],
              ['cancelled', `Dibatalkan (${counts.cancelled ?? 0})`],
              ['all', 'Semua'],
            ] as const
          ).map(([k, lbl]) => (
            <button
              key={k}
              type="button"
              onClick={() => setStatusFilter(k)}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors ${
                statusFilter === k
                  ? 'bg-[var(--ws-accent-soft)] text-[var(--ws-accent-text)] border-[var(--ws-accent-line)]'
                  : 'bg-[var(--surface)] text-[var(--text-2)] border-[var(--line)] hover:bg-[var(--surface-hover)]'
              }`}
            >
              {lbl}
            </button>
          ))}
        </div>
      </div>

      {/* Active Filter Summary Pills */}
      {activeFilterCount > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          {tenantFilter !== 'all' && (
            <button
              type="button"
              onClick={() => setTenantFilter('all')}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[var(--ws-accent-soft)] text-[var(--ws-accent-text)] border border-[var(--ws-accent-line)] font-medium"
            >
              <span>Tenant: {tenantFilter}</span>
              <X className="w-3 h-3" />
            </button>
          )}
          {severityFilter !== 'all' && (
            <button
              type="button"
              onClick={() => setSeverityFilter('all')}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[var(--ws-accent-soft)] text-[var(--ws-accent-text)] border border-[var(--ws-accent-line)] font-medium"
            >
              <span>Severity: {severityFilter}</span>
              <X className="w-3 h-3" />
            </button>
          )}
          {classificationFilter !== 'all' && (
            <button
              type="button"
              onClick={() => setClassificationFilter('all')}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[var(--ws-accent-soft)] text-[var(--ws-accent-text)] border border-[var(--ws-accent-line)] font-medium"
            >
              <span>{classificationFilter}</span>
              <X className="w-3 h-3" />
            </button>
          )}
          {creatorFilter !== 'all' && (
            <button
              type="button"
              onClick={() => setCreatorFilter('all')}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[var(--ws-accent-soft)] text-[var(--ws-accent-text)] border border-[var(--ws-accent-line)] font-medium"
            >
              <span>Pembuat: {creatorFilter === 'unknown' ? 'Otomatis' : creatorFilter}</span>
              <X className="w-3 h-3" />
            </button>
          )}
          {(range.from || range.to) && (
            <button
              type="button"
              onClick={() => setRange({ from: '', to: '' })}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[var(--ws-accent-soft)] text-[var(--ws-accent-text)] border border-[var(--ws-accent-line)] font-medium"
            >
              <span>Waktu: {range.from || '...'} s/d {range.to || '...'}</span>
              <X className="w-3 h-3" />
            </button>
          )}
          <button
            type="button"
            onClick={resetAllFilters}
            className="px-2 py-1 text-[var(--muted)] hover:text-[var(--text)] underline"
          >
            Reset semua
          </button>
        </div>
      )}

      <SectionCard noPadding>
        {items.length === 0 ? (
          <div className="p-6">
            <EmptyState
              icon={<CheckCircle2 className="w-5 h-5" />}
              title="Antrean approval kosong"
              description="Tidak ada case pada filter status ini."
            />
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-12">
            {/* Master List */}
            <div className="lg:col-span-4 border-b lg:border-b-0 lg:border-r border-[var(--line)] bg-[var(--surface-2)] flex flex-col justify-between max-h-[700px]">
              <div className="divide-y divide-[var(--line)] overflow-y-auto flex-1">
                {items.map((a) => {
                  const active = activeId === a.id;
                  const rowIrisHref = buildIrisCaseUrl(irisBaseUrl, a.irisCaseId);
                  return (
                    <button
                      key={a.id}
                      type="button"
                      onClick={() => {
                        setSelectedId(a.id);
                        onSelectApprovalId?.(a.id);
                      }}
                      className={`w-full text-left p-3.5 space-y-1.5 transition-colors ${
                        active ? 'bg-[var(--ws-accent-soft)]' : 'bg-[var(--surface)] hover:bg-[var(--surface-hover)]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        {rowIrisHref ? (
                          <a
                            href={rowIrisHref}
                            target="_blank"
                            rel="noopener noreferrer"
                            onClick={(e) => e.stopPropagation()}
                            title={`Buka DFIR-IRIS Case ${formatIrisID(a.irisCaseId)}`}
                            className="inline-flex items-center gap-1 font-mono-tabular text-xs font-bold text-[var(--ws-accent-text)] hover:underline"
                          >
                            IRIS {formatIrisID(a.irisCaseId)}
                            <ExternalLink className="w-3 h-3" />
                          </a>
                        ) : (
                          <span className="font-mono-tabular text-xs font-bold text-[var(--ws-accent-text)]">
                            IRIS {formatIrisID(a.irisCaseId)}
                          </span>
                        )}
                        <div className="flex items-center gap-1">
                          <SeverityBadge severity={a.severity} />
                          <StatusPill status={a.status} />
                        </div>
                      </div>
                      <div className="text-xs font-semibold text-[var(--text)] line-clamp-2">{a.caseName}</div>
                      <div className="flex items-center justify-between text-xs font-mono-tabular text-[var(--muted)]">
                        <span>
                          {a.tenant || '-'} · Oleh {a.createdByName || 'Otomatis'}
                          {a.decidedBy ? ` · Rev ${a.decidedBy}` : ''}
                        </span>
                        <span>
                          {a.deadlineAt ? `${new Date(a.deadlineAt).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })} WIB` : '-'}
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>
              {total > 0 && (
                <PaginationBar
                  compact
                  total={total}
                  page={page}
                  pageSize={pageSize}
                  onPageChange={setPage}
                  onPageSizeChange={(n) => setPageSize(n)}
                />
              )}
            </div>

            {/* Detail Pane */}
            <div className="lg:col-span-8 bg-[var(--surface)] flex flex-col min-h-0">{renderDetailContent()}</div>
          </div>
        )}
      </SectionCard>

      {/* Enlarge Reader Full-Viewport Overlay */}
      {enlarged && detail && (
        <div className="fixed inset-0 z-40 flex items-center justify-center p-4 sm:p-6" role="dialog" aria-modal="true" aria-label={detail.caseName}>
          <div className="fixed inset-0 bg-slate-950/60 backdrop-blur-[2px]" onClick={() => setEnlarged(false)} />
          <div className="relative z-10 w-full max-w-6xl h-[92vh] rounded-2xl border border-[var(--line-strong)] bg-[var(--surface-solid)] backdrop-blur-2xl shadow-2xl flex flex-col overflow-hidden">
            {renderDetailContent()}
          </div>
        </div>
      )}

      {/* Single Case Cancel 3FA Modal (No IRIS deletion, No Delivery) */}
      <PurgeConfirmModal
        open={Boolean(cancelTargetId)}
        onClose={() => setCancelTargetId(null)}
        tone="amber"
        title="Batalkan Case Approval (Cancel Case 3FA)"
        targetSummary={detail ? `${detail.caseName} (IRIS ${formatIrisID(detail.irisCaseId)})` : 'Case terpilih'}
        confirmPhrase="CANCEL CASE"
        confirmButtonLabel="Batalkan Case"
        step2Warning="Case DFIR-IRIS TIDAK akan dihapus maupun ditutup. Tidak ada Email, GDoc, Sheet MTTD, atau Telegram yang dikirim. Approval & run hanya ditandai Dibatalkan."
        ackLabel="Saya memahami case dibatalkan dari approval tanpa mengubah atau menghapus DFIR-IRIS."
        busy={cancelMut.isPending}
        consequences={[
          'Menghentikan pipeline worker jika proses masih berjalan dan menandai status Dibatalkan.',
          'Case di DFIR-IRIS tetap utuh apa adanya (tidak dihapus dan tidak di-close).',
          'Tidak menjalankan pengiriman Email SMTP, Google Docs, Google Sheets MTTD, maupun Telegram.',
        ]}
        onConfirm={(phrase) => {
          if (cancelTargetId) cancelMut.mutate({ id: cancelTargetId, phrase });
        }}
      />

      {/* Single Case Delete 3FA Modal */}
      <PurgeConfirmModal
        open={Boolean(deleteTargetId)}
        onClose={() => setDeleteTargetId(null)}
        title="Hapus Case Approval (3FA)"
        targetSummary={detail ? `${detail.caseName} (IRIS #${detail.irisCaseId || '-'})` : 'Case terpilih'}
        confirmPhrase="HAPUS CASE"
        busy={deleteMut.isPending}
        consequences={[
          'Menghentikan eksekusi pipeline worker jika job masih berjalan.',
          'Menghapus case DFIR-IRIS apabila masih berstatus Open (case Closed tetap dipertahankan).',
          'Menghapus entri approval dan rejection notice terkait secara permanen.',
        ]}
        onConfirm={(phrase) => {
          if (deleteTargetId) deleteMut.mutate({ id: deleteTargetId, phrase });
        }}
      />

      {/* Purge All Approvals 3FA Modal */}
      <PurgeConfirmModal
        open={purgeOpen}
        onClose={() => setPurgeOpen(false)}
        title="Purge Approval & DFIR-IRIS (3FA)"
        targetSummary={`Filter aktif: Workspace ${workspace.toUpperCase()} · Status ${statusFilter.toUpperCase()}`}
        confirmPhrase="PURGE APPROVAL"
        busy={purgeMut.isPending}
        consequences={[
          'Menghentikan seluruh proses pipeline aktif untuk approval pada filter ini.',
          'Menghapus seluruh case DFIR-IRIS terkait yang masih berstatus Open (case Closed dilindungi).',
          'Mengosongkan antrean approval & rejection notice yang cocok dengan filter.',
        ]}
        onConfirm={(phrase) => purgeMut.mutate(phrase)}
      />
    </div>
  );
}
