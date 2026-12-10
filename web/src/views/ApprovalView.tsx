import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  CheckCircle2,
  Clock,
  Download,
  Edit3,
  FileText,
  Maximize2,
  Minimize2,
  RefreshCw,
  Save,
  Search,
  Sparkles,
  Trash2,
  XCircle,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import {
  checkApprovalDeadlines,
  decideApproval,
  deleteApproval,
  getApproval,
  listApprovals,
  purgeApprovals,
  reportDocxUrl,
  reportPdfUrl,
  retryDeliveryChannel,
  updateApprovalInline,
} from '../lib/api';
import { extractIPsFromText, renderSafeMarkdownHTML } from '../lib/markdown';
import { formatIrisID } from '../lib/numbering';
import { PurgeConfirmModal } from '../components/ui/PurgeConfirmModal';
import { ReportPreviewModal } from '../components/ui/ReportPreviewModal';
import { EmptyState, PaginationBar, SectionCard, SeverityBadge, StatusPill } from '../components/ui/Primitives';

export function ApprovalView({
  workspace,
  initialApprovalId,
  onSelectApprovalId,
  onInspectIP,
  onToast,
}: {
  workspace: 'asoc' | 'soc';
  initialApprovalId?: string;
  onSelectApprovalId?: (id: string | null) => void;
  onInspectIP: (ip: string) => void;
  onToast: (tone: 'success' | 'error' | 'info', text: string) => void;
}) {
  const qc = useQueryClient();
  const [statusFilter, setStatusFilter] = useState<'pending' | 'all' | 'approved' | 'rejected' | 'expired'>('pending');
  const [searchQ, setSearchQ] = useState('');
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
  const [purgeOpen, setPurgeOpen] = useState(false);

  useEffect(() => {
    if (initialApprovalId) {
      setSelectedId(initialApprovalId);
    }
  }, [initialApprovalId]);

  useEffect(() => {
    setPage(1);
  }, [workspace, statusFilter, searchQ, pageSize]);

  const listQ = useQuery({
    queryKey: ['approvals', workspace, statusFilter, searchQ, page, pageSize],
    queryFn: () =>
      listApprovals({
        workspace,
        status: statusFilter,
        q: searchQ,
        limit: pageSize,
        offset: (page - 1) * pageSize,
      }),
    refetchInterval: 10000,
  });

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

  const counts = listQ.data?.counts ?? { pending: 0, approved: 0, rejected: 0, expired: 0 };
  const mdText = editing ? draftMD : detail?.data?.reportMarkdown ?? (detail?.data?.markdown as string) ?? '';
  const ips = extractIPsFromText(mdText);

  const renderDetailContent = () => {
    if (detailQ.isLoading && !detail) {
      return <div className="p-8 text-center text-xs font-mono-tabular text-[var(--muted)]">Memuat detail laporan...</div>;
    }
    if (!detail) return null;
    const isActionable = detail.status === 'pending' || detail.status === 'expired' || detail.status === 'expired_preserved';
    const isExpiredStatus = detail.status === 'expired' || detail.status === 'expired_preserved';
    const pdfPreviewLink = reportPdfUrl('approval', detail.id, false);
    const docxDownloadLink = reportDocxUrl('approval', detail.id);

    return (
      <>
        {detailQ.isError && (
          <div className="px-4 py-2 bg-[var(--amber-bg)] border-b border-[var(--amber-line)] text-xs text-[var(--amber)]">
            {detailQ.error instanceof Error ? detailQ.error.message : 'Gagal sinkron detail terbaru — menampilkan cache daftar.'}
          </div>
        )}
        <div className="p-4 border-b border-[var(--line)] bg-[var(--surface-2)] space-y-3">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0">
              <h2 className="text-base font-bold text-[var(--text)] font-display">{detail.caseName}</h2>
              <div className="text-xs font-mono-tabular text-[var(--muted)] mt-0.5">
                {detail.tenant} · IRIS {formatIrisID(detail.irisCaseId)} · Analis: {detail.createdByName || '-'}
                {detail.deadlineAt && ` · Deadline: ${new Date(detail.deadlineAt).toLocaleString('id-ID')}`}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => setPdfPreviewOpen(true)}
                title="Pratinjau PDF via Gotenberg"
                className="h-[34px] inline-flex items-center gap-1.5 px-3 rounded-lg border border-[var(--ws-accent-line)] bg-[var(--ws-accent-soft)] text-xs font-semibold text-[var(--ws-accent-text)]"
              >
                <FileText className="w-3.5 h-3.5" />
                Lihat PDF
              </button>

              <a
                href={docxDownloadLink}
                download
                title="Unduh laporan format Microsoft Word (.docx)"
                className="h-[34px] inline-flex items-center gap-1.5 px-3 rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] hover:bg-[var(--surface-hover)] text-xs font-semibold text-[var(--text-2)]"
              >
                <Download className="w-3.5 h-3.5" />
                DOCX
              </a>

              <button
                type="button"
                onClick={() => setEnlarged((v) => !v)}
                className="h-[34px] inline-flex items-center gap-1.5 px-3 rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] hover:bg-[var(--surface-hover)] text-xs font-semibold text-[var(--text-2)]"
              >
                {enlarged ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
                {enlarged ? 'Kecilkan' : 'Perbesar'}
              </button>

              {isActionable && (
                <button
                  type="button"
                  onClick={() => setEditing((v) => !v)}
                  className="h-[34px] inline-flex items-center gap-1.5 px-3 rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] hover:bg-[var(--surface-hover)] text-xs font-semibold"
                >
                  <Edit3 className="w-3.5 h-3.5" />
                  {editing ? 'Batal Edit' : 'Edit Inline'}
                </button>
              )}

              <button
                type="button"
                onClick={() => setDeleteTargetId(detail.id)}
                title="Hentikan eksekusi & hapus case dari DFIR-IRIS (3FA)"
                className="h-[34px] inline-flex items-center gap-1.5 px-3 rounded-lg border border-[var(--rose-line)] bg-[var(--surface)] text-[var(--rose)] hover:bg-[var(--rose-bg)] text-xs font-semibold"
              >
                <Trash2 className="w-3.5 h-3.5" />
                Hapus Case
              </button>
            </div>
          </div>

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

        {ips.length > 0 && (
          <div className="px-4 py-2 border-b border-[var(--line)] flex flex-wrap items-center gap-1.5">
            <span className="text-xs text-[var(--muted)] mr-1">Indikator IP:</span>
            {ips.map((ip) => (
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

        {editing ? (
          <div className="p-4 flex-1">
            <textarea
              rows={enlarged ? 24 : 16}
              value={draftMD}
              onChange={(e) => setDraftMD(e.target.value)}
              className="w-full p-3 rounded-lg border border-[var(--line-strong)] bg-[var(--bg)] font-mono-tabular text-xs"
            />
          </div>
        ) : (
          <div
            className={`p-5 overflow-y-auto ${enlarged ? 'flex-1' : 'max-h-[460px]'}`}
            dangerouslySetInnerHTML={{ __html: renderSafeMarkdownHTML(mdText) }}
          />
        )}

        {isActionable && (
          <div className="p-4 border-t border-[var(--line)] bg-[var(--surface-2)] space-y-2.5">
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
              placeholder="Cari case atau IRIS..."
              aria-label="Cari case atau IRIS"
              className="h-[36px] pl-8 pr-3 rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] text-xs w-48"
            />
          </search>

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
      <div className="flex flex-wrap items-center gap-2">
        {(
          [
            ['pending', `Pending (${counts.pending})`],
            ['approved', `Disetujui (${counts.approved})`],
            ['rejected', `Ditolak (${counts.rejected})`],
            ['expired', `Kedaluwarsa (${counts.expired})`],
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
                        <span className="font-mono-tabular text-xs font-bold text-[var(--ws-accent-text)]">
                          IRIS {formatIrisID(a.irisCaseId)}
                        </span>
                        <div className="flex items-center gap-1">
                          <SeverityBadge severity={a.severity} />
                          <StatusPill status={a.status} />
                        </div>
                      </div>
                      <div className="text-xs font-semibold text-[var(--text)] line-clamp-2">{a.caseName}</div>
                      <div className="flex items-center justify-between text-xs font-mono-tabular text-[var(--muted)]">
                        <span>
                          {a.tenant || '-'} · Rev {a.revisionCount}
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
            <div className="lg:col-span-8 bg-[var(--surface)] flex flex-col">{renderDetailContent()}</div>
          </div>
        )}
      </SectionCard>

      {/* Enlarge Reader Full-Viewport Overlay */}
      {enlarged && detail && (
        <div className="fixed inset-0 z-40 flex items-center justify-center p-4 sm:p-6" role="dialog" aria-modal="true" aria-label={detail.caseName}>
          <div className="fixed inset-0 bg-slate-950/60 backdrop-blur-[2px]" onClick={() => setEnlarged(false)} />
          <div className="relative z-10 w-full max-w-6xl h-[92vh] rounded-2xl border border-[var(--line-strong)] bg-[var(--surface)] shadow-2xl flex flex-col overflow-hidden">
            {renderDetailContent()}
          </div>
        </div>
      )}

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
