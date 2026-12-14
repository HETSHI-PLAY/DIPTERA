import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  CheckCircle2,
  Copy,
  Download,
  FileText,
  Loader2,
  Play,
  RefreshCw,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { copyToClipboard } from '../../lib/clipboard';
import {
  discoverGPUModels,
  getRunDetail,
  listGPUs,
  reportDocxUrl,
  reportPdfUrl,
  resumeQueue,
  retryDeliveryChannel,
  retryRunStep,
  type RetryStepPayload,
} from '../../lib/api';
import { formatIrisID } from '../../lib/numbering';
import { ReportPreviewModal } from '../ui/ReportPreviewModal';
import { SeverityBadge, SlideDrawer, StatusPill } from '../ui/Primitives';
import { PipelineFlowchart, type FlowchartNodeData } from './PipelineFlowchart';

interface RetryWatchState {
  stepKey: string;
  baselineStepId: number;
  baselineAttempt: number;
  phase: 'running' | 'succeeded' | 'failed';
  message: string;
  attempt?: number;
}

function stageSnapshotKeyForStep(stepKey: string): 'stage1' | 'stage2' | 'stage3' | '' {
  if (stepKey === 'ai_stage_1') return 'stage1';
  if (stepKey === 'ai_stage_2') return 'stage2';
  if (stepKey === 'ai_stage_3') return 'stage3';
  return '';
}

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
  const [retryWatch, setRetryWatch] = useState<RetryWatchState | null>(null);

  // Edit & Retry inline state
  const [editOpen, setEditOpen] = useState(false);
  const [editGpuHostId, setEditGpuHostId] = useState('a30');
  const [editModel, setEditModel] = useState('');
  const [editNumCtx, setEditNumCtx] = useState<number>(16384);
  const [editNumPredict, setEditNumPredict] = useState<number>(8192);
  const [editTemperature, setEditTemperature] = useState<string>('0.3');
  const [editPrompt, setEditPrompt] = useState('');
  const [editRawAlert, setEditRawAlert] = useState('');
  const [editResumeQueue, setEditResumeQueue] = useState(true);

  const detailQuery = useQuery({
    queryKey: ['run-detail', runId],
    queryFn: () => getRunDetail(runId!),
    enabled: Boolean(runId),
    refetchInterval: (q) => {
      const st = q.state.data?.run?.status ?? '';
      return ['queued', 'running', 'delivering'].includes(st) || retryWatch?.phase === 'running' ? 2000 : false;
    },
  });

  // Reset user selection & retry watcher whenever switching to a different run
  useEffect(() => {
    setSelectedNodeId(null);
    setUserPickedNode(false);
    setDetailTab('output');
    setRetryWatch(null);
    setEditOpen(false);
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

  // Live retry watcher: update banner & fire truthful final toast only after execution finishes
  useEffect(() => {
    if (!data || !retryWatch || retryWatch.phase !== 'running') return;

    const newTargetStep = [...data.steps]
      .reverse()
      .find(
        (s) =>
          s.stepKey === retryWatch.stepKey &&
          (s.id > retryWatch.baselineStepId || s.attempt > retryWatch.baselineAttempt),
      );
    const anyNewFailed = [...data.steps]
      .reverse()
      .find((s) => s.id > retryWatch.baselineStepId && s.status === 'failed');

    if (newTargetStep) {
      if (newTargetStep.status === 'ok' || newTargetStep.status === 'sandbox_simulated') {
        const msg = `Retry ${retryWatch.stepKey} berhasil (Attempt #${newTargetStep.attempt})`;
        setRetryWatch((prev) => (prev ? { ...prev, phase: 'succeeded', attempt: newTargetStep.attempt, message: msg } : prev));
        onToast('success', msg);
        void qc.invalidateQueries({ queryKey: ['queue'] });
        void qc.invalidateQueries({ queryKey: ['approvals'] });
        return;
      }
      if (newTargetStep.status === 'failed') {
        const errDetail = newTargetStep.errorMessage || data.run.errorSummary || 'Eksekusi gagal';
        const msg = `Retry ${retryWatch.stepKey} gagal di Attempt #${newTargetStep.attempt}: ${errDetail}`;
        setRetryWatch((prev) => (prev ? { ...prev, phase: 'failed', attempt: newTargetStep.attempt, message: msg } : prev));
        onToast('error', msg);
        void qc.invalidateQueries({ queryKey: ['queue'] });
        return;
      }
    }

    if (anyNewFailed) {
      const errDetail = anyNewFailed.errorMessage || data.run.errorSummary || 'Eksekusi gagal';
      const msg = `Retry gagal di tahap ${anyNewFailed.stepKey} (Attempt #${anyNewFailed.attempt}): ${errDetail}`;
      setRetryWatch((prev) => (prev ? { ...prev, phase: 'failed', attempt: anyNewFailed.attempt, message: msg } : prev));
      onToast('error', msg);
      void qc.invalidateQueries({ queryKey: ['queue'] });
      return;
    }

    if (['waiting_approval', 'completed', 'delivering'].includes(data.run.status)) {
      const msg = `Retry ${retryWatch.stepKey} selesai · pipeline status: ${data.run.status}`;
      setRetryWatch((prev) => (prev ? { ...prev, phase: 'succeeded', message: msg } : prev));
      onToast('success', msg);
      void qc.invalidateQueries({ queryKey: ['queue'] });
      void qc.invalidateQueries({ queryKey: ['approvals'] });
      return;
    }

    const sawRetryScheduled = data.steps.some(
      (s) => s.id > retryWatch.baselineStepId && s.stepKey === 'retry_scheduled',
    );
    if (data.run.status === 'failed' && sawRetryScheduled && data.run.currentStep !== 'retry_queued') {
      const msg = `Retry gagal: ${data.run.errorSummary || 'Pipeline kembali berhenti karena error'}`;
      setRetryWatch((prev) => (prev ? { ...prev, phase: 'failed', message: msg } : prev));
      onToast('error', msg);
      void qc.invalidateQueries({ queryKey: ['queue'] });
    }
  }, [data, retryWatch, onToast, qc]);

  const resumeQueueMut = useMutation({
    mutationFn: resumeQueue,
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['run-detail', runId] });
      void qc.invalidateQueries({ queryKey: ['queue'] });
      onToast('success', 'Antrean dilanjutkan kembali');
    },
    onError: (err) => onToast('error', err instanceof Error ? err.message : 'Gagal melanjutkan antrean'),
  });

  const retryStepMut = useMutation({
    mutationFn: async ({
      id,
      payload,
    }: {
      id: string;
      payload: RetryStepPayload;
      baselineStepId: number;
      baselineAttempt: number;
    }) => retryRunStep(id, payload),
    onSuccess: (res, vars) => {
      const stepKey = res.result?.retriedStep || vars.payload.stepKey || 'pipeline';
      setEditOpen(false);
      void qc.invalidateQueries({ queryKey: ['run-detail', runId] });
      void qc.invalidateQueries({ queryKey: ['queue'] });

      if (res.result?.resumedDirectly) {
        const msg = `Retry ${stepKey} langsung berhasil (${res.result.status})`;
        setRetryWatch({
          stepKey,
          baselineStepId: vars.baselineStepId,
          baselineAttempt: vars.baselineAttempt,
          phase: 'succeeded',
          message: msg,
        });
        onToast('success', msg);
      } else {
        setRetryWatch({
          stepKey,
          baselineStepId: vars.baselineStepId,
          baselineAttempt: vars.baselineAttempt,
          phase: 'running',
          message: `Menjalankan ulang ${stepKey}... menunggu hasil Attempt #${vars.baselineAttempt + 1}`,
        });
        onToast(
          'info',
          `Retry ${stepKey} dijadwalkan ke worker${res.result?.queueResumed ? ' · Failsafe otomatis dilanjutkan' : ''}`,
        );
      }
    },
    onError: (err) => {
      onToast('error', err instanceof Error ? err.message : 'Retry step gagal');
    },
  });

  const triggerRetry = (payload: RetryStepPayload) => {
    if (!data) return;
    const steps = data.steps || [];
    const baselineStepId = steps.reduce((mx, s) => (s.id > mx ? s.id : mx), 0);
    const effectiveStep =
      (payload.overrideRawAlert?.trim() ? 'parse_alert' : payload.stepKey) ||
      [...steps].reverse().find((s) => s.status === 'failed')?.stepKey ||
      data.run.currentStep ||
      '';
    const matchingSteps = steps.filter((s) => s.stepKey === effectiveStep);
    const baselineAttempt = matchingSteps.length > 0 ? matchingSteps[matchingSteps.length - 1].attempt : 0;
    retryStepMut.mutate({ id: data.run.id, payload, baselineStepId, baselineAttempt });
  };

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
    setEditOpen(false);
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

  const selectedStageSnapKey = selectedStep ? stageSnapshotKeyForStep(selectedStep.stepKey) : '';
  const isSelectedAIStage = Boolean(selectedStageSnapKey);

  const gpusQ = useQuery({
    queryKey: ['gpus-inspector'],
    queryFn: listGPUs,
    enabled: Boolean(runId) && editOpen,
    staleTime: 60_000,
  });

  const modelsQ = useQuery({
    queryKey: ['gpu-models-inspector', editGpuHostId],
    queryFn: () => discoverGPUModels(editGpuHostId),
    enabled: Boolean(runId) && editOpen && isSelectedAIStage && Boolean(editGpuHostId),
    staleTime: 60_000,
  });

  const initEditForm = () => {
    if (!data || !selectedStep) return;
    const snapKey = stageSnapshotKeyForStep(selectedStep.stepKey);
    const snapMap = (data.run.stageModelsSnapshot?.[snapKey] as Record<string, unknown> | undefined) || {};
    setEditGpuHostId((selectedStep.gpuUsed || data.run.gpuHostId || 'a30').toLowerCase());
    setEditModel(String(snapMap.model || selectedStep.modelUsed || ''));
    setEditNumCtx(
      typeof snapMap.numCtx === 'number' && snapMap.numCtx > 0
        ? snapMap.numCtx
        : selectedStep.stepKey === 'ai_stage_1'
          ? 8192
          : 16384,
    );
    setEditNumPredict(
      typeof snapMap.numPredict === 'number' && snapMap.numPredict > 0
        ? snapMap.numPredict
        : selectedStep.stepKey === 'ai_stage_1'
          ? 2048
          : 8192,
    );
    setEditTemperature(
      typeof snapMap.temperature === 'number'
        ? String(snapMap.temperature)
        : selectedStep.stepKey === 'ai_stage_1'
          ? '0.15'
          : selectedStep.stepKey === 'ai_stage_2'
            ? '0.3'
            : '0.2',
    );
    setEditPrompt(selectedStep.promptSent || '');
    setEditRawAlert(data.run.rawAlert || '');
    setEditResumeQueue(true);
    setEditOpen(true);
  };

  const rawAlertJsonStatus = useMemo(() => {
    const trimmed = editRawAlert.trim();
    if (!trimmed) return { valid: false, label: 'Raw alert kosong' };
    try {
      JSON.parse(trimmed);
      return { valid: true, label: 'JSON valid' };
    } catch (e) {
      return {
        valid: false,
        label: `Bukan JSON tunggal (${e instanceof Error ? e.message : 'parse error'}) — tetap bisa dikirim sebagai NDJSON/log`,
      };
    }
  }, [editRawAlert]);

  const estPromptTokens = Math.ceil(editPrompt.length / 4);
  const promptRatio = editNumCtx > 0 ? estPromptTokens / editNumCtx : 0;

  const copyPayload = async (label: string, text: string) => {
    const ok = await copyToClipboard(text);
    onToast(ok ? 'info' : 'error', ok ? `${label} disalin ke clipboard` : 'Gagal menyalin ke clipboard');
  };

  const activeRunLive = Boolean(data && ['queued', 'running', 'delivering'].includes(data.run.status));
  const retryBusy = retryStepMut.isPending || retryWatch?.phase === 'running';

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
                disabled={retryBusy}
                onClick={() => triggerRetry({ resumeQueue: true })}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[var(--primary-bg)] text-[var(--primary-ink)] text-xs font-semibold disabled:opacity-60"
              >
                {retryBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
                {retryBusy ? 'Sedang Retry...' : 'Retry from Failed Step'}
              </button>
            )}
          </div>

          {/* Failsafe Warning inside Inspector */}
          {data.failsafe?.halted && (
            <div className="rounded-xl border border-[var(--amber-line)] bg-[var(--amber-bg)] px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--amber)]">
              <div className="space-y-0.5 min-w-0">
                <div className="font-semibold flex items-center gap-1.5">
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                  Antrean Dihentikan ({data.failsafe.pausedBy === 'failsafe' ? 'Failsafe' : 'Dijeda Manual'})
                </div>
                {data.failsafe.haltedReason && (
                  <div className="text-[11px] opacity-85 font-mono-tabular truncate">
                    {data.failsafe.haltedReason}
                  </div>
                )}
              </div>
              <button
                type="button"
                disabled={resumeQueueMut.isPending}
                onClick={() => resumeQueueMut.mutate()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[var(--surface)] hover:bg-[var(--surface-hover)] border border-[var(--amber-line)] text-[var(--amber)] font-semibold shrink-0 disabled:opacity-60"
              >
                {resumeQueueMut.isPending ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}
                Lanjutkan Antrean
              </button>
            </div>
          )}

          {/* Live Retry Outcome Banner */}
          {retryWatch && (
            <div
              className={`rounded-xl border px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs ${
                retryWatch.phase === 'running'
                  ? 'border-[var(--ws-accent-line)] bg-[var(--ws-accent-soft)] text-[var(--ws-accent-text)]'
                  : retryWatch.phase === 'succeeded'
                    ? 'border-[var(--green-line)] bg-[var(--green-bg)] text-[var(--green)]'
                    : 'border-[var(--rose-line)] bg-[var(--rose-bg)] text-[var(--rose)]'
              }`}
            >
              <div className="flex items-center gap-2 min-w-0">
                {retryWatch.phase === 'running' ? (
                  <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                ) : retryWatch.phase === 'succeeded' ? (
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                ) : (
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                )}
                <span className="font-mono-tabular break-words">{retryWatch.message}</span>
              </div>
              {retryWatch.phase !== 'running' && (
                <button
                  type="button"
                  onClick={() => setRetryWatch(null)}
                  className="p-1 rounded hover:bg-white/10 shrink-0"
                  aria-label="Tutup status retry"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          )}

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
                  <div className="flex flex-wrap items-center gap-2">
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
                    {!activeRunLive &&
                      (isSelectedAIStage ||
                        selectedStep.stepKey === 'parse_alert' ||
                        selectedStep.status === 'failed' ||
                        data.run.status === 'failed') && (
                        <button
                          type="button"
                          onClick={() => (editOpen ? setEditOpen(false) : initEditForm())}
                          className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border text-xs font-semibold transition-colors ${
                            editOpen
                              ? 'border-[var(--ws-accent-line)] bg-[var(--ws-accent-soft)] text-[var(--ws-accent-text)]'
                              : 'border-[var(--line)] bg-[var(--surface-2)] hover:bg-[var(--surface-hover)] text-[var(--text-2)]'
                          }`}
                        >
                          <SlidersHorizontal className="w-3 h-3" />
                          {editOpen ? 'Tutup Editor' : 'Edit & Retry'}
                        </button>
                      )}
                    {(selectedStep.status === 'failed' || data.run.status === 'failed') && (
                      <button
                        type="button"
                        disabled={retryBusy}
                        onClick={() => triggerRetry({ stepKey: selectedStep.stepKey, resumeQueue: true })}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[var(--primary-bg)] text-[var(--primary-ink)] text-xs font-semibold disabled:opacity-60"
                      >
                        {retryBusy ? (
                          <Loader2 className="w-3 h-3 animate-spin" />
                        ) : (
                          <RefreshCw className="w-3 h-3" />
                        )}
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

                {/* Edit Input / Prompt / Model Override & Retry Form */}
                {editOpen && (
                  <div className="rounded-xl border border-[var(--ws-accent-line)] bg-[var(--surface-2)] p-3.5 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="text-xs font-bold text-[var(--text)]">
                        {isSelectedAIStage
                          ? `Edit Prompt & Parameter AI (${selectedStep.stepKey})`
                          : `Edit Input Raw Alert & Ulangi Pipeline`}
                      </div>
                      {(selectedStep.stepKey === 'ai_stage_2' || selectedStep.stepKey === 'ai_stage_3') && (
                        <span className="text-[11px] font-mono-tabular px-2 py-0.5 rounded bg-[var(--green-bg)] border border-[var(--green-line)] text-[var(--green)]">
                          Checkpoint: Stage OK sebelumnya dipakai ulang
                        </span>
                      )}
                    </div>

                    {isSelectedAIStage ? (
                      <>
                        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5 text-xs">
                          <label className="space-y-1">
                            <span className="text-[11px] font-semibold text-[var(--muted)] block">GPU Host</span>
                            <select
                              value={editGpuHostId}
                              onChange={(e) => setEditGpuHostId(e.target.value)}
                              className="w-full rounded-lg border border-[var(--line)] bg-[var(--surface)] px-2.5 py-1.5 text-xs font-mono-tabular text-[var(--text)]"
                            >
                              {(gpusQ.data?.items?.length
                                ? gpusQ.data.items
                                : [
                                    { id: 'a30', name: 'GPU A30 (Primary)' },
                                    { id: 'gtx', name: 'GPU GTX (Secondary)' },
                                  ]
                              ).map((g) => (
                                <option key={g.id} value={g.id}>
                                  {g.id.toUpperCase()} · {g.name}
                                </option>
                              ))}
                            </select>
                          </label>

                          <label className="space-y-1 sm:col-span-2 lg:col-span-3">
                            <span className="text-[11px] font-semibold text-[var(--muted)] flex items-center justify-between">
                              <span>Model Ollama</span>
                              {modelsQ.isFetching ? (
                                <span className="font-mono-tabular text-[10px]">memuat daftar model...</span>
                              ) : modelsQ.data?.models?.length ? (
                                <span className="font-mono-tabular text-[10px]">
                                  {modelsQ.data.models.length} model tersedia di {editGpuHostId.toUpperCase()}
                                </span>
                              ) : null}
                            </span>
                            <input
                              type="text"
                              list="inspector-gpu-models"
                              value={editModel}
                              onChange={(e) => setEditModel(e.target.value)}
                              placeholder="Nama model Ollama..."
                              className="w-full rounded-lg border border-[var(--line)] bg-[var(--surface)] px-2.5 py-1.5 text-xs font-mono-tabular text-[var(--text)]"
                            />
                            <datalist id="inspector-gpu-models">
                              {(modelsQ.data?.models || []).map((m) => (
                                <option key={m} value={m} />
                              ))}
                            </datalist>
                          </label>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
                          <div className="space-y-1">
                            <span className="text-[11px] font-semibold text-[var(--muted)] block">num_ctx (Context)</span>
                            <input
                              type="number"
                              min={1024}
                              step={1024}
                              value={editNumCtx}
                              onChange={(e) => setEditNumCtx(Number(e.target.value) || 8192)}
                              className="w-full rounded-lg border border-[var(--line)] bg-[var(--surface)] px-2.5 py-1.5 text-xs font-mono-tabular text-[var(--text)]"
                            />
                            <div className="flex flex-wrap gap-1 pt-0.5">
                              {[8192, 16384, 24576, 32768, 65536].map((ctxVal) => (
                                <button
                                  key={ctxVal}
                                  type="button"
                                  onClick={() => setEditNumCtx(ctxVal)}
                                  className={`px-1.5 py-0.5 rounded text-[10px] font-mono-tabular border ${
                                    editNumCtx === ctxVal
                                      ? 'border-[var(--ws-accent-line)] bg-[var(--ws-accent-soft)] text-[var(--ws-accent-text)]'
                                      : 'border-[var(--line)] bg-[var(--surface)] text-[var(--muted)] hover:text-[var(--text)]'
                                  }`}
                                >
                                  {ctxVal >= 1024 ? `${ctxVal / 1024}k` : ctxVal}
                                </button>
                              ))}
                            </div>
                          </div>

                          <label className="space-y-1">
                            <span className="text-[11px] font-semibold text-[var(--muted)] block">
                              num_predict (Max Output)
                            </span>
                            <input
                              type="number"
                              min={256}
                              step={512}
                              value={editNumPredict}
                              onChange={(e) => setEditNumPredict(Number(e.target.value) || 4096)}
                              className="w-full rounded-lg border border-[var(--line)] bg-[var(--surface)] px-2.5 py-1.5 text-xs font-mono-tabular text-[var(--text)]"
                            />
                          </label>

                          <label className="space-y-1">
                            <span className="text-[11px] font-semibold text-[var(--muted)] block">Temperature</span>
                            <input
                              type="number"
                              min={0}
                              max={2}
                              step={0.05}
                              value={editTemperature}
                              onChange={(e) => setEditTemperature(e.target.value)}
                              className="w-full rounded-lg border border-[var(--line)] bg-[var(--surface)] px-2.5 py-1.5 text-xs font-mono-tabular text-[var(--text)]"
                            />
                          </label>
                        </div>

                        <div className="space-y-1.5">
                          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                            <span className="text-[11px] font-semibold text-[var(--muted)]">
                              Prompt Sent (ubah jika ingin memendekkan / memperbaiki instruksi ke AI)
                            </span>
                            <div className="flex items-center gap-2">
                              <span className="text-[11px] font-mono-tabular text-[var(--muted)]">
                                {editPrompt.length.toLocaleString()} kar · ~{estPromptTokens.toLocaleString()} tok /{' '}
                                {editNumCtx.toLocaleString()} ctx
                              </span>
                              <button
                                type="button"
                                onClick={() => setEditPrompt(selectedStep.promptSent || '')}
                                className="px-2 py-0.5 rounded border border-[var(--line)] text-[11px] text-[var(--text-2)] hover:bg-[var(--surface-hover)]"
                              >
                                Reset
                              </button>
                            </div>
                          </div>
                          <textarea
                            rows={7}
                            value={editPrompt}
                            onChange={(e) => setEditPrompt(e.target.value)}
                            placeholder="(Kosong — biarkan kosong jika hanya mengubah Model / num_ctx)"
                            className="w-full rounded-lg border border-[var(--line)] bg-[var(--surface)] p-2.5 text-xs font-mono-tabular text-[var(--text)] focus:outline-none focus:border-[var(--ws-accent-line)]"
                          />
                          {editPrompt.trim().length > 0 && editNumCtx > 0 && promptRatio >= 1 && (
                            <div className="rounded-lg border border-[var(--rose-line)] bg-[var(--rose-bg)] px-2.5 py-1.5 text-[11px] text-[var(--rose)]">
                              Perkiraan token prompt (~{estPromptTokens.toLocaleString()}) melebihi{' '}
                              <code>num_ctx</code> ({editNumCtx.toLocaleString()}). Naikkan <code>num_ctx</code>,
                              potong prompt di atas, atau ganti ke model dengan context window lebih besar.
                            </div>
                          )}
                          {editPrompt.trim().length > 0 && editNumCtx > 0 && promptRatio > 0.85 && promptRatio < 1 && (
                            <div className="rounded-lg border border-[var(--amber-line)] bg-[var(--amber-bg)] px-2.5 py-1.5 text-[11px] text-[var(--amber)]">
                              Prompt memakai {Math.round(promptRatio * 100)}% dari <code>num_ctx</code>. Disarankan
                              naikkan <code>num_ctx</code> agar masih cukup ruang untuk sistem prompt &amp; jawaban JSON.
                            </div>
                          )}
                        </div>
                      </>
                    ) : (
                      <div className="space-y-1.5">
                        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                          <span className="text-[11px] font-semibold text-[var(--muted)]">
                            Raw Alert Payload (ubah jika ada field JSON rusak / log terlalu panjang)
                          </span>
                          <div className="flex items-center gap-2">
                            <span
                              className={`text-[11px] font-mono-tabular ${
                                rawAlertJsonStatus.valid ? 'text-[var(--green)]' : 'text-[var(--amber)]'
                              }`}
                            >
                              {rawAlertJsonStatus.label}
                            </span>
                            <button
                              type="button"
                              onClick={() => {
                                try {
                                  setEditRawAlert(JSON.stringify(JSON.parse(editRawAlert), null, 2));
                                } catch {
                                  onToast('error', 'Format JSON tidak berlaku untuk payload bukan JSON tunggal');
                                }
                              }}
                              className="px-2 py-0.5 rounded border border-[var(--line)] text-[11px] text-[var(--text-2)] hover:bg-[var(--surface-hover)]"
                            >
                              Format JSON
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditRawAlert(data.run.rawAlert || '')}
                              className="px-2 py-0.5 rounded border border-[var(--line)] text-[11px] text-[var(--text-2)] hover:bg-[var(--surface-hover)]"
                            >
                              Reset
                            </button>
                          </div>
                        </div>
                        <textarea
                          rows={8}
                          value={editRawAlert}
                          onChange={(e) => setEditRawAlert(e.target.value)}
                          placeholder="Tempel Raw Alert JSON / log di sini..."
                          className="w-full rounded-lg border border-[var(--line)] bg-[var(--surface)] p-2.5 text-xs font-mono-tabular text-[var(--text)] focus:outline-none focus:border-[var(--ws-accent-line)]"
                        />
                        <div className="text-[11px] text-[var(--muted)]">
                          Mengubah Raw Alert akan menjalankan ulang pipeline dari <code>parse_alert</code>.
                        </div>
                      </div>
                    )}

                    <div className="flex flex-wrap items-center justify-between gap-3 pt-1 border-t border-[var(--line)]">
                      <label className="inline-flex items-center gap-2 text-xs text-[var(--text-2)] cursor-pointer select-none">
                        <input
                          type="checkbox"
                          checked={editResumeQueue}
                          onChange={(e) => setEditResumeQueue(e.target.checked)}
                          className="rounded border-[var(--line)]"
                        />
                        Otomatis lanjutkan antrean jika Failsafe aktif
                      </label>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setEditOpen(false)}
                          className="px-3 py-1.5 rounded-lg border border-[var(--line)] text-xs font-semibold text-[var(--text-2)] hover:bg-[var(--surface-hover)]"
                        >
                          Batal
                        </button>
                        <button
                          type="button"
                          disabled={retryBusy}
                          onClick={() => {
                            if (isSelectedAIStage) {
                              const parsedTemp = Number.parseFloat(editTemperature);
                              const promptChanged =
                                editPrompt.trim() !== '' && editPrompt.trim() !== (selectedStep.promptSent || '').trim();
                              triggerRetry({
                                stepKey: selectedStep.stepKey,
                                resumeQueue: editResumeQueue,
                                overridePrompt: promptChanged ? editPrompt : undefined,
                                overrideStageConfig: {
                                  model: editModel.trim() || undefined,
                                  numCtx: editNumCtx > 0 ? editNumCtx : undefined,
                                  numPredict: editNumPredict > 0 ? editNumPredict : undefined,
                                  temperature: Number.isFinite(parsedTemp) ? parsedTemp : undefined,
                                  gpuHostId: editGpuHostId || undefined,
                                },
                              });
                            } else {
                              const rawChanged =
                                editRawAlert.trim() !== '' && editRawAlert.trim() !== (data.run.rawAlert || '').trim();
                              triggerRetry({
                                stepKey: selectedStep.stepKey,
                                resumeQueue: editResumeQueue,
                                overrideRawAlert: rawChanged ? editRawAlert : undefined,
                              });
                            }
                          }}
                          className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-[var(--primary-bg)] text-[var(--primary-ink)] text-xs font-semibold disabled:opacity-60"
                        >
                          {retryBusy ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <RefreshCw className="w-3.5 h-3.5" />
                          )}
                          Simpan Override &amp; Retry
                        </button>
                      </div>
                    </div>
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
