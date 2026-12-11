import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy, Download, FileText, RefreshCw } from 'lucide-react';
import { useEffect, useState } from 'react';
import { copyToClipboard } from '../../lib/clipboard';
import { getRunDetail, reportDocxUrl, reportPdfUrl, retryDeliveryChannel, retryRunStep } from '../../lib/api';
import { formatIrisID } from '../../lib/numbering';
import { ReportPreviewModal } from '../ui/ReportPreviewModal';
import { SeverityBadge, SlideDrawer, StatusPill } from '../ui/Primitives';
import { PipelineFlowchart, type FlowchartNodeData } from './PipelineFlowchart';

export function RunInspectorDrawer({
  runId,
  onClose,
  onToast,
}: {
  runId: string | null;
  onClose: () => void;
  onToast: (tone: 'success' | 'error' | 'info', text: string) => void;
}) {
  const qc = useQueryClient();
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [userPickedNode, setUserPickedNode] = useState(false);
  const [detailTab, setDetailTab] = useState<'output' | 'prompt' | 'input'>('output');
  const [pdfOpen, setPdfOpen] = useState(false);

  const detailQuery = useQuery({
    queryKey: ['run-detail', runId],
    queryFn: () => getRunDetail(runId!),
    enabled: Boolean(runId),
    refetchInterval: (q) => {
      const st = q.state.data?.run?.status ?? '';
      return ['queued', 'running', 'delivering'].includes(st) ? 2500 : false;
    },
  });

  // Reset user selection whenever switching to a different run
  useEffect(() => {
    setSelectedNodeId(null);
    setUserPickedNode(false);
    setDetailTab('output');
  }, [runId]);

  const data = detailQuery.data;

  // Auto-focus active or failed step when opening a run
  useEffect(() => {
    if (!data || userPickedNode) return;
    const failedStep = [...data.steps].reverse().find((s) => s.status === 'failed');
    if (failedStep) {
      setSelectedNodeId(`step:${failedStep.stepKey}`);
      return;
    }
    const failedCh = data.deliveryChannels.find((c) => c.status === 'failed');
    if (failedCh) {
      setSelectedNodeId(`channel:${failedCh.channel}`);
      return;
    }
    if (data.run.status === 'running' && data.run.currentStep) {
      setSelectedNodeId(`step:${data.run.currentStep}`);
      return;
    }
    if (data.run.status === 'waiting_approval') {
      setSelectedNodeId('approval:gate');
      return;
    }
    const lastStep = data.steps[data.steps.length - 1];
    if (lastStep) {
      setSelectedNodeId(`step:${lastStep.stepKey}`);
    }
  }, [data, userPickedNode]);

  const retryStepMut = useMutation({
    mutationFn: ({ id, stepKey }: { id: string; stepKey?: string }) => retryRunStep(id, stepKey ?? ''),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['run-detail', runId] });
      void qc.invalidateQueries({ queryKey: ['queue'] });
      onToast('success', 'Retry step berhasil dijadwalkan / dijalankan');
    },
    onError: (err) => {
      onToast('error', err instanceof Error ? err.message : 'Retry step gagal');
    },
  });

  const retryChannelMut = useMutation({
    mutationFn: ({ id, channel }: { id: string; channel: string }) => retryDeliveryChannel(id, channel),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['run-detail', runId] });
      onToast('success', 'Channel delivery berhasil di-retry');
    },
    onError: (err) => {
      onToast('error', err instanceof Error ? err.message : 'Retry channel gagal');
    },
  });

  const handleSelectNode = (node: FlowchartNodeData) => {
    setSelectedNodeId(node.id);
    setUserPickedNode(true);
    setDetailTab('output');
  };

  // Resolve currently inspected node data from latest fetched payload
  const selectedStep =
    selectedNodeId?.startsWith('step:') && data
      ? [...data.steps].reverse().find((s) => s.stepKey === selectedNodeId.slice(5))
      : undefined;
  const selectedChannel =
    selectedNodeId?.startsWith('channel:') && data
      ? data.deliveryChannels.find((c) => c.channel === selectedNodeId.slice(8))
      : undefined;
  const isApprovalSelected = selectedNodeId === 'approval:gate';

  const copyPayload = async (label: string, text: string) => {
    const ok = await copyToClipboard(text);
    onToast(ok ? 'info' : 'error', ok ? `${label} disalin ke clipboard` : 'Gagal menyalin ke clipboard');
  };

  const activeRunLive = Boolean(data && ['queued', 'running', 'delivering'].includes(data.run.status));

  return (
    <SlideDrawer
      open={Boolean(runId)}
      onClose={onClose}
      size="xl"
      title={`Flowchart Inspector · ${data?.run.ticketNumber || runId || ''}`}
      subtitle={runId ?? ''}
    >
      {detailQuery.isLoading && <div className="text-xs text-[var(--muted)]">Memuat detail eksekusi...</div>}
      {detailQuery.isError && (
        <div className="rounded-lg border border-[var(--rose-line)] bg-[var(--rose-bg)] p-3 text-xs text-[var(--rose)]">
          {detailQuery.error instanceof Error ? detailQuery.error.message : 'Gagal memuat run'}
        </div>
      )}

      {data && (
        <div className="space-y-4">
          {/* Summary Bar */}
          <div className="rounded-xl border border-[var(--line)] bg-[var(--surface-2)] p-3.5 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs font-bold text-[var(--text)]">
                {data.run.caseName || data.run.ticketNumber || data.run.id}
              </div>
              <div className="flex items-center gap-1.5">
                {activeRunLive && (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full border border-[var(--ws-accent-line)] bg-[var(--ws-accent-soft)] text-[10px] font-semibold text-[var(--ws-accent-text)]">
                    <span className="w-1.5 h-1.5 rounded-full bg-[var(--ws-accent)] animate-ping" />
                    LIVE
                  </span>
                )}
                {data.run.severity && <SeverityBadge severity={data.run.severity} />}
                <StatusPill status={data.run.status} />
              </div>
            </div>
            <div className="text-xs font-mono-tabular text-[var(--muted)] flex flex-wrap gap-x-4 gap-y-1">
              <span>Workspace: {data.run.workspace.toUpperCase()}</span>
              <span>Tenant: {data.run.tenant || '-'}</span>
              <span>GPU: {data.run.gpuHostId?.toUpperCase() || '-'}</span>
              <span>IRIS: {formatIrisID(data.run.irisCaseId)}</span>
              <span>Stage Aktif: {data.run.currentStep || data.run.status}</span>
            </div>
            {data.run.reportMarkdown && (
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setPdfOpen(true)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[var(--ws-accent-line)] bg-[var(--ws-accent-soft)] text-xs font-semibold text-[var(--ws-accent-text)]"
                >
                  <FileText className="w-3.5 h-3.5" />
                  Lihat PDF
                </button>
                <a
                  href={reportDocxUrl('run', data.run.id)}
                  download
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[var(--line)] bg-[var(--surface)] hover:bg-[var(--surface-hover)] text-xs font-semibold text-[var(--text-2)]"
                >
                  <Download className="w-3.5 h-3.5" />
                  Unduh DOCX
                </a>
              </div>
            )}
            {data.run.errorSummary && (
              <div className="rounded-lg border border-[var(--rose-line)] bg-[var(--rose-bg)] px-2.5 py-1.5 text-xs text-[var(--rose)]">
                {data.run.errorSummary}
              </div>
            )}
            {data.run.status === 'failed' && (
              <button
                type="button"
                disabled={retryStepMut.isPending}
                onClick={() => retryStepMut.mutate({ id: data.run.id })}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[var(--primary-bg)] text-[var(--primary-ink)] text-xs font-semibold"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Retry from Failed Step
              </button>
            )}
          </div>

          {/* Interactive Flowchart Canvas */}
          <PipelineFlowchart data={data} selectedNodeId={selectedNodeId} onSelectNode={handleSelectNode} />

          {/* Node Detail Panel */}
          <div className="rounded-xl border border-[var(--line-strong)] bg-[var(--surface)] p-4 space-y-3">
            {selectedStep ? (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="font-mono-tabular text-xs font-bold text-[var(--text)]">
                      {selectedStep.stepKey}
                    </span>
                    <StatusPill status={selectedStep.status} />
                    <span className="text-xs font-mono-tabular text-[var(--muted)]">
                      Attempt #{selectedStep.attempt} · {selectedStep.durationMs} ms
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    {selectedStep.gpuUsed && (
                      <span className="text-xs font-mono-tabular px-2 py-0.5 rounded bg-[var(--control)] text-[var(--text-2)]">
                        GPU {selectedStep.gpuUsed.toUpperCase()}
                      </span>
                    )}
                    {selectedStep.tokensPerSec ? (
                      <span className="text-xs font-mono-tabular text-[var(--muted)]">
                        {selectedStep.tokensPerSec.toFixed(1)} tok/s
                      </span>
                    ) : null}
                    {(selectedStep.status === 'failed' || data.run.status === 'failed') && (
                      <button
                        type="button"
                        disabled={retryStepMut.isPending}
                        onClick={() => retryStepMut.mutate({ id: data.run.id, stepKey: selectedStep.stepKey })}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[var(--primary-bg)] text-[var(--primary-ink)] text-xs font-semibold"
                      >
                        <RefreshCw className="w-3 h-3" />
                        Retry Stage
                      </button>
                    )}
                  </div>
                </div>

                {selectedStep.modelUsed && (
                  <div className="text-xs font-mono-tabular text-[var(--text-2)]">Model: {selectedStep.modelUsed}</div>
                )}

                {selectedStep.errorMessage && (
                  <div className="rounded-lg border border-[var(--rose-line)] bg-[var(--rose-bg)] px-3 py-2 text-xs font-mono-tabular text-[var(--rose)]">
                    Error: {selectedStep.errorMessage}
                  </div>
                )}

                {/* Payload Tabs */}
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--line)] pb-2">
                  <div className="inline-flex gap-1">
                    {(
                      [
                        { k: 'output', label: 'Output / Response', has: Boolean(selectedStep.rawOutput) },
                        { k: 'prompt', label: 'Prompt Sent', has: Boolean(selectedStep.promptSent) },
                        { k: 'input', label: 'Input JSON', has: Boolean(selectedStep.input) },
                      ] as const
                    ).map((t) => (
                      <button
                        key={t.k}
                        type="button"
                        onClick={() => setDetailTab(t.k)}
                        className={`px-2.5 py-1 rounded-md text-xs font-semibold transition-colors ${
                          detailTab === t.k
                            ? 'bg-[var(--ws-accent-soft)] text-[var(--ws-accent-text)] border border-[var(--ws-accent-line)]'
                            : 'text-[var(--muted)] hover:text-[var(--text)]'
                        }`}
                      >
                        {t.label}
                        {!t.has ? ' (kosong)' : ''}
                      </button>
                    ))}
                  </div>
                  {(() => {
                    const copyContent =
                      detailTab === 'output'
                        ? selectedStep.rawOutput || ''
                        : detailTab === 'prompt'
                          ? selectedStep.promptSent || ''
                          : selectedStep.input
                            ? JSON.stringify(selectedStep.input, null, 2)
                            : '';
                    return copyContent ? (
                      <button
                        type="button"
                        onClick={() => void copyPayload(detailTab, copyContent)}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded border border-[var(--line)] text-xs text-[var(--text-2)] hover:bg-[var(--surface-hover)]"
                      >
                        <Copy className="w-3 h-3" />
                        Salin
                      </button>
                    ) : null;
                  })()}
                </div>

                {detailTab === 'output' && (
                  <pre className="p-3 rounded-lg bg-[var(--surface-2)] border border-[var(--line)] font-mono-tabular text-xs max-h-64 overflow-auto whitespace-pre-wrap break-words">
                    {selectedStep.rawOutput || '(Belum ada output untuk tahap ini)'}
                  </pre>
                )}
                {detailTab === 'prompt' && (
                  <pre className="p-3 rounded-lg bg-[var(--surface-2)] border border-[var(--line)] font-mono-tabular text-xs max-h-64 overflow-auto whitespace-pre-wrap break-words">
                    {selectedStep.promptSent || '(Tahap ini tidak mengirim prompt AI)'}
                  </pre>
                )}
                {detailTab === 'input' && (
                  <pre className="p-3 rounded-lg bg-[var(--surface-2)] border border-[var(--line)] font-mono-tabular text-xs max-h-64 overflow-auto whitespace-pre-wrap break-words">
                    {selectedStep.input ? JSON.stringify(selectedStep.input, null, 2) : '(Tidak ada data input)'}
                  </pre>
                )}
              </>
            ) : selectedChannel ? (
              <div className="space-y-2.5 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="font-mono-tabular font-bold text-[var(--text)]">{selectedChannel.channel}</span>
                    <StatusPill status={selectedChannel.status} />
                    <span className="font-mono-tabular text-[var(--muted)]">
                      Attempt #{selectedChannel.attemptCount}
                    </span>
                  </div>
                  {selectedChannel.status === 'failed' && (
                    <button
                      type="button"
                      disabled={retryChannelMut.isPending}
                      onClick={() => retryChannelMut.mutate({ id: data.run.id, channel: selectedChannel.channel })}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[var(--primary-bg)] text-[var(--primary-ink)] font-semibold"
                    >
                      <RefreshCw className="w-3 h-3" />
                      Retry Channel
                    </button>
                  )}
                </div>
                {selectedChannel.externalRef && (
                  <div className="rounded-lg bg-[var(--surface-2)] border border-[var(--line)] px-3 py-2 font-mono-tabular text-[var(--text-2)] break-all">
                    Referensi / URL: {selectedChannel.externalRef}
                  </div>
                )}
                {selectedChannel.lastError && (
                  <div className="rounded-lg bg-[var(--rose-bg)] border border-[var(--rose-line)] px-3 py-2 font-mono-tabular text-[var(--rose)]">
                    Error: {selectedChannel.lastError}
                  </div>
                )}
              </div>
            ) : isApprovalSelected ? (
              <div className="space-y-2 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-bold text-[var(--text)]">Approval Gate</span>
                  <StatusPill status={data.approval?.status || data.run.status} />
                </div>
                {data.approval ? (
                  <div className="text-[var(--text-2)] space-y-1 font-mono-tabular">
                    <div>Approval ID: {data.approval.id}</div>
                    <div>Pembuat: {data.approval.createdByName || '-'}</div>
                    <div>Reviewer: {data.approval.decidedBy || 'Menunggu reviewer'}</div>
                    {data.approval.reason && <div>Catatan: {data.approval.reason}</div>}
                  </div>
                ) : (
                  <div className="text-[var(--muted)]">Menunggu pipeline mencapai tahap Approval atau pengiriman otomatis.</div>
                )}
              </div>
            ) : (
              <div className="text-xs text-[var(--muted)] text-center py-3">
                Klik salah satu node pada flowchart di atas untuk melihat detail, error log, prompt, dan output tahap tersebut.
              </div>
            )}
          </div>
        </div>
      )}
      {data?.run.reportMarkdown && (
        <ReportPreviewModal
          open={pdfOpen}
          onClose={() => setPdfOpen(false)}
          title={data.run.caseName || data.run.ticketNumber || data.run.id}
          pdfUrl={reportPdfUrl('run', data.run.id, false)}
          docxUrl={reportDocxUrl('run', data.run.id)}
        />
      )}
    </SlideDrawer>
  );
}
