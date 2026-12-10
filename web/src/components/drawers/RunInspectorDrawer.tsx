import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronDown, ChevronRight, Download, FileText, RefreshCw } from 'lucide-react';
import { useState } from 'react';
import { getRunDetail, reportDocxUrl, reportPdfUrl, retryDeliveryChannel, retryRunStep } from '../../lib/api';
import { formatIrisID } from '../../lib/numbering';
import { ReportPreviewModal } from '../ui/ReportPreviewModal';
import { SeverityBadge, SlideDrawer, StatusPill } from '../ui/Primitives';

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
  const [expandedStep, setExpandedStep] = useState<number | null>(null);
  const [pdfOpen, setPdfOpen] = useState(false);

  const detailQuery = useQuery({
    queryKey: ['run-detail', runId],
    queryFn: () => getRunDetail(runId!),
    enabled: Boolean(runId),
  });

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

  const data = detailQuery.data;

  return (
    <SlideDrawer
      open={Boolean(runId)}
      onClose={onClose}
      wide
      title={`Step Inspector · ${data?.run.ticketNumber || runId || ''}`}
      subtitle={runId ?? ''}
    >
      {detailQuery.isLoading && <div className="text-xs text-[var(--muted)]">Memuat detail eksekusi...</div>}
      {detailQuery.isError && (
        <div className="rounded-lg border border-[var(--rose-line)] bg-[var(--rose-bg)] p-3 text-xs text-[var(--rose)]">
          {detailQuery.error instanceof Error ? detailQuery.error.message : 'Gagal memuat run'}
        </div>
      )}

      {data && (
        <div className="space-y-5">
          <div className="rounded-xl border border-[var(--line)] bg-[var(--surface-2)] p-3.5 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs font-bold text-[var(--text)]">
                {data.run.caseName || data.run.ticketNumber || data.run.id}
              </div>
              <div className="flex items-center gap-1.5">
                {data.run.severity && <SeverityBadge severity={data.run.severity} />}
                <StatusPill status={data.run.status} />
              </div>
            </div>
            <div className="text-xs font-mono-tabular text-[var(--muted)] flex flex-wrap gap-x-4 gap-y-1">
              <span>Workspace: {data.run.workspace.toUpperCase()}</span>
              <span>Tenant: {data.run.tenant || '-'}</span>
              <span>GPU: {data.run.gpuHostId?.toUpperCase() || '-'}</span>
              <span>IRIS: {formatIrisID(data.run.irisCaseId)}</span>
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

          <div className="space-y-2">
            <div className="text-xs font-bold text-[var(--text-2)]">Timeline Step ({data.steps.length})</div>
            {data.steps.map((s) => {
              const isOpen = expandedStep === s.id;
              return (
                <div key={s.id} className="rounded-lg border border-[var(--line)] bg-[var(--surface)] overflow-hidden">
                  <div className="px-3 py-2 flex items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => setExpandedStep(isOpen ? null : s.id)}
                      className="flex items-center gap-2 text-left min-w-0 flex-1"
                    >
                      {isOpen ? <ChevronDown className="w-3.5 h-3.5 shrink-0" /> : <ChevronRight className="w-3.5 h-3.5 shrink-0" />}
                      <span className="font-mono-tabular text-xs font-semibold text-[var(--text)] truncate">
                        {s.stepKey}
                      </span>
                      <StatusPill status={s.status} />
                    </button>

                    <div className="flex items-center gap-2 text-xs font-mono-tabular text-[var(--muted)] shrink-0">
                      {s.gpuUsed && <span>{s.gpuUsed.toUpperCase()}</span>}
                      {s.tokensPerSec ? <span>{s.tokensPerSec.toFixed(1)} tok/s</span> : null}
                      <span>{s.durationMs} ms</span>
                      {s.status === 'failed' && (
                        <button
                          type="button"
                          onClick={() => retryStepMut.mutate({ id: data.run.id, stepKey: s.stepKey })}
                          className="px-2 py-0.5 rounded bg-[var(--primary-bg)] text-[var(--primary-ink)] font-sans font-semibold"
                        >
                          Retry
                        </button>
                      )}
                    </div>
                  </div>

                  {isOpen && (
                    <div className="px-3 py-2.5 border-t border-[var(--line)] bg-[var(--surface-2)] space-y-2 text-xs">
                      {s.modelUsed && (
                        <div className="font-mono-tabular text-xs text-[var(--text-2)]">Model: {s.modelUsed}</div>
                      )}
                      {s.errorMessage && (
                        <div className="text-[var(--rose)] font-mono-tabular text-xs">Error: {s.errorMessage}</div>
                      )}
                      {s.input && (
                        <div>
                          <div className="text-xs font-semibold text-[var(--muted)] mb-1">Input (Redacted)</div>
                          <pre className="p-2 rounded bg-[var(--surface)] border border-[var(--line)] font-mono-tabular text-xs overflow-x-auto">
                            {JSON.stringify(s.input, null, 2)}
                          </pre>
                        </div>
                      )}
                      {s.promptSent && (
                        <div>
                          <div className="text-xs font-semibold text-[var(--muted)] mb-1">Prompt Sent</div>
                          <pre className="p-2 rounded bg-[var(--surface)] border border-[var(--line)] font-mono-tabular text-xs max-h-40 overflow-auto whitespace-pre-wrap">
                            {s.promptSent}
                          </pre>
                        </div>
                      )}
                      {s.rawOutput && (
                        <div>
                          <div className="text-xs font-semibold text-[var(--muted)] mb-1">Output</div>
                          <pre className="p-2 rounded bg-[var(--surface)] border border-[var(--line)] font-mono-tabular text-xs max-h-40 overflow-auto whitespace-pre-wrap">
                            {s.rawOutput}
                          </pre>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {data.deliveryChannels.length > 0 && (
            <div className="space-y-2">
              <div className="text-xs font-bold text-[var(--text-2)]">Delivery Channels</div>
              <div className="divide-y divide-[var(--line)] rounded-lg border border-[var(--line)] bg-[var(--surface)]">
                {data.deliveryChannels.map((ch) => (
                  <div key={ch.id} className="px-3 py-2 flex items-center justify-between gap-2 text-xs">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="font-mono-tabular font-semibold">{ch.channel}</span>
                        <StatusPill status={ch.status} />
                      </div>
                      {(ch.externalRef || ch.lastError) && (
                        <div className="text-xs font-mono-tabular text-[var(--muted)] truncate">
                          {ch.lastError || ch.externalRef}
                        </div>
                      )}
                    </div>
                    {ch.status === 'failed' && (
                      <button
                        type="button"
                        disabled={retryChannelMut.isPending}
                        onClick={() => retryChannelMut.mutate({ id: data.run.id, channel: ch.channel })}
                        className="px-2.5 py-1 rounded bg-[var(--primary-bg)] text-[var(--primary-ink)] text-xs font-semibold shrink-0"
                      >
                        Retry
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}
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
