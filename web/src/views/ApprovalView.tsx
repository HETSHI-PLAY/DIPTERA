import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, Clock, Edit3, RefreshCw, Save, Sparkles, XCircle } from 'lucide-react';
import { useEffect, useState } from 'react';
import {
  checkApprovalDeadlines,
  decideApproval,
  getApproval,
  listApprovals,
  retryDeliveryChannel,
  updateApprovalInline,
} from '../lib/api';
import { extractIPsFromText, renderSafeMarkdownHTML } from '../lib/markdown';
import { EmptyState, SectionCard, SeverityBadge, StatusPill } from '../components/ui/Primitives';

export function ApprovalView({
  workspace,
  onInspectIP,
  onToast,
}: {
  workspace: 'asoc' | 'soc';
  onInspectIP: (ip: string) => void;
  onToast: (tone: 'success' | 'error' | 'info', text: string) => void;
}) {
  const qc = useQueryClient();
  const [statusFilter, setStatusFilter] = useState<'pending' | 'all' | 'approved' | 'rejected' | 'expired'>('pending');
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const [editing, setEditing] = useState(false);
  const [draftMD, setDraftMD] = useState('');
  const [draftCls, setDraftCls] = useState('True Positive');
  const [draftSev, setDraftSev] = useState('Medium');
  const [reason, setReason] = useState('');

  const listQ = useQuery({
    queryKey: ['approvals', workspace, statusFilter],
    queryFn: () => listApprovals({ workspace, status: statusFilter }),
    refetchInterval: 10000,
  });

  const items = listQ.data?.items ?? [];
  const activeId = selectedId && items.some((x) => x.id === selectedId) ? selectedId : items[0]?.id ?? null;

  const detailQ = useQuery({
    queryKey: ['approvals', 'detail', activeId],
    queryFn: () => getApproval(activeId!),
    enabled: Boolean(activeId),
  });

  const detail = detailQ.data?.approval;

  useEffect(() => {
    if (detail) {
      setDraftMD(detail.data?.reportMarkdown ?? '');
      setDraftCls((detail.data?.classification as string) || 'True Positive');
      setDraftSev(detail.severity || 'Medium');
      setEditing(false);
      setReason('');
    }
  }, [detail?.id, detail?.revisionCount]);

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
      onToast('info', `Sweep deadline: ${r.result.checked} dicek, ${r.result.expiredDeleted} expired dihapus, ${r.result.expiredPreserved} closed dipertahankan`);
    },
  });

  const counts = listQ.data?.counts ?? { pending: 0, approved: 0, rejected: 0, expired: 0 };
  const mdText = editing ? draftMD : detail?.data?.reportMarkdown ?? '';
  const ips = extractIPsFromText(mdText);

  return (
    <div className="space-y-4">
      <SectionCard
        title="Approval Center & Delivery Control"
        subtitle="Tinjau Markdown, sinkron klasifikasi DFIR-IRIS inline, revisi AI Tahap 3, dan kontrol pengiriman pasca-approval"
        action={
          <div className="flex flex-wrap items-center gap-2">
            {(
              [
                ['pending', `Pending (${counts.pending})`],
                ['approved', `Approved (${counts.approved})`],
                ['rejected', `Rejected (${counts.rejected})`],
                ['expired', `Expired (${counts.expired})`],
                ['all', 'Semua'],
              ] as const
            ).map(([k, lbl]) => (
              <button
                key={k}
                type="button"
                onClick={() => setStatusFilter(k)}
                className={`px-2.5 py-1 rounded-lg text-xs font-semibold border transition-colors ${
                  statusFilter === k
                    ? 'bg-[var(--ws-accent-soft)] text-[var(--ws-accent-text)] border-[var(--ws-accent-line)]'
                    : 'bg-[var(--surface-2)] text-[var(--text-2)] border-[var(--line)]'
                }`}
              >
                {lbl}
              </button>
            ))}
            <button
              type="button"
              onClick={() => deadlineMut.mutate()}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] text-xs hover:bg-[var(--surface-hover)]"
            >
              <Clock className="w-3.5 h-3.5" />
              Cek Deadline
            </button>
          </div>
        }
      >
        {items.length === 0 ? (
          <EmptyState
            icon={<CheckCircle2 className="w-5 h-5" />}
            title="Antrean approval kosong"
            description="Tidak ada case pada filter status ini."
          />
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            {/* Master List */}
            <div className="lg:col-span-4 border border-[var(--line)] rounded-xl divide-y divide-[var(--line)] max-h-[680px] overflow-y-auto bg-[var(--surface-2)]">
              {items.map((a) => {
                const active = activeId === a.id;
                return (
                  <button
                    key={a.id}
                    type="button"
                    onClick={() => setSelectedId(a.id)}
                    className={`w-full text-left p-3 space-y-1.5 transition-colors ${
                      active ? 'bg-[var(--ws-accent-soft)]' : 'bg-[var(--surface)] hover:bg-[var(--surface-hover)]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono-tabular text-xs font-bold text-[var(--ws-accent-text)]">
                        IRIS #{a.irisCaseId || '-'}
                      </span>
                      <div className="flex items-center gap-1">
                        <SeverityBadge severity={a.severity} />
                        <StatusPill status={a.status} />
                      </div>
                    </div>
                    <div className="text-xs font-semibold text-[var(--text)] line-clamp-2">{a.caseName}</div>
                    <div className="flex items-center justify-between text-[11px] font-mono-tabular text-[var(--muted)]">
                      <span>{a.tenant || '-'} · Rev {a.revisionCount}</span>
                      <span>
                        {a.deadlineAt ? `DL ${new Date(a.deadlineAt).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })} WIB` : '-'}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>

            {/* Detail Panel */}
            <div className="lg:col-span-8 border border-[var(--line)] rounded-xl bg-[var(--surface)] flex flex-col">
              {detail && (
                <>
                  <div className="p-4 border-b border-[var(--line)] bg-[var(--surface-2)] space-y-3">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <h3 className="text-sm font-bold text-[var(--text)]">{detail.caseName}</h3>
                        <div className="text-[11px] font-mono-tabular text-[var(--muted)] mt-0.5">
                          {detail.tenant} · IRIS #{detail.irisCaseId || '-'} · Analis: {detail.createdByName || '-'}
                          {detail.deadlineAt && ` · Deadline: ${new Date(detail.deadlineAt).toLocaleString('id-ID')}`}
                        </div>
                      </div>
                      {detail.status === 'pending' && (
                        <button
                          type="button"
                          onClick={() => setEditing((v) => !v)}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] hover:bg-[var(--surface-hover)] text-xs font-semibold"
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                          {editing ? 'Batal Edit' : 'Edit Inline'}
                        </button>
                      )}
                    </div>

                    {editing && (
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 pt-1">
                        <select
                          value={draftCls}
                          onChange={(e) => setDraftCls(e.target.value)}
                          className="px-2.5 py-1.5 rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] text-xs font-semibold"
                        >
                          <option value="True Positive">True Positive</option>
                          <option value="False Positive">False Positive</option>
                        </select>
                        <select
                          value={draftSev}
                          onChange={(e) => setDraftSev(e.target.value)}
                          className="px-2.5 py-1.5 rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] text-xs font-semibold"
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
                          className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg bg-[var(--primary-bg)] text-[var(--primary-ink)] text-xs font-semibold"
                        >
                          <Save className="w-3.5 h-3.5" />
                          {inlineMut.isPending ? 'Menyimpan...' : 'Simpan & Sinkron IRIS'}
                        </button>
                      </div>
                    )}
                  </div>

                  {ips.length > 0 && (
                    <div className="px-4 py-2 border-b border-[var(--line)] flex flex-wrap items-center gap-1.5">
                      <span className="text-[11px] text-[var(--muted)] mr-1">Indikator IP:</span>
                      {ips.map((ip) => (
                        <button
                          key={ip}
                          type="button"
                          onClick={() => onInspectIP(ip)}
                          className="font-mono-tabular text-[11px] px-2 py-0.5 rounded-full bg-[var(--ws-accent-soft)] text-[var(--ws-accent-text)] border border-[var(--ws-accent-line)]"
                        >
                          {ip}
                        </button>
                      ))}
                    </div>
                  )}

                  {editing ? (
                    <div className="p-4">
                      <textarea
                        rows={16}
                        value={draftMD}
                        onChange={(e) => setDraftMD(e.target.value)}
                        className="w-full p-3 rounded-lg border border-[var(--line-strong)] bg-[var(--bg)] font-mono-tabular text-xs"
                      />
                    </div>
                  ) : (
                    <div
                      className="p-4 overflow-y-auto max-h-[420px]"
                      dangerouslySetInnerHTML={{ __html: renderSafeMarkdownHTML(mdText) }}
                    />
                  )}

                  {/* Pending Action Bar */}
                  {detail.status === 'pending' && (
                    <div className="p-4 border-t border-[var(--line)] bg-[var(--surface-2)] space-y-2.5">
                      <input
                        type="text"
                        value={reason}
                        onChange={(e) => setReason(e.target.value)}
                        placeholder="Catatan review (wajib bila Reject atau Revisi AI)..."
                        className="w-full px-3 py-2 rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] text-xs"
                      />
                      <div className="flex flex-wrap items-center justify-end gap-2">
                        <button
                          type="button"
                          disabled={decideMut.isPending}
                          onClick={() => decideMut.mutate({ decision: 'reject', reviseWithAi: false })}
                          className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-[var(--rose-line)] bg-[var(--surface)] text-[var(--rose)] hover:bg-[var(--rose-bg)] text-xs font-semibold"
                        >
                          <XCircle className="w-3.5 h-3.5" />
                          Tolak &amp; Tandai Banner
                        </button>
                        <button
                          type="button"
                          disabled={decideMut.isPending}
                          onClick={() => decideMut.mutate({ decision: 'reject', reviseWithAi: true })}
                          className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-[var(--amber-line)] bg-[var(--amber-bg)] text-[var(--amber)] text-xs font-semibold"
                        >
                          <Sparkles className="w-3.5 h-3.5" />
                          Revisi AI Tahap 3
                        </button>
                        <button
                          type="button"
                          disabled={decideMut.isPending}
                          onClick={() => decideMut.mutate({ decision: 'approve' })}
                          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[var(--green)] text-white text-xs font-semibold hover:opacity-90"
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          {decideMut.isPending ? 'Memproses...' : 'Approve & Kirim Delivery'}
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Per-Channel Delivery Panel (Post-Approval) */}
                  {(detail.deliveryChannels?.length ?? 0) > 0 && (
                    <div className="p-4 border-t border-[var(--line)] bg-[var(--surface-2)] space-y-2">
                      <div className="text-xs font-bold text-[var(--text-2)]">
                        Status Per-Channel Delivery (Idempotent)
                      </div>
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
                              <div className="text-[11px] font-mono-tabular text-[var(--muted)] truncate mt-0.5">
                                {ch.lastError || ch.externalRef || ch.idempotencyKey}
                              </div>
                            </div>
                            {ch.status === 'failed' && detail.jobId && (
                              <button
                                type="button"
                                disabled={retryChMut.isPending}
                                onClick={() => retryChMut.mutate({ runId: detail.jobId!, channel: ch.channel })}
                                className="inline-flex items-center gap-1 px-2 py-1 rounded bg-[var(--primary-bg)] text-[var(--primary-ink)] text-[11px] font-semibold shrink-0"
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
              )}
            </div>
          </div>
        )}
      </SectionCard>
    </div>
  );
}
