import {
  AlertTriangle,
  Bot,
  CheckCircle2,
  Clock,
  Cpu,
  Database,
  FileCheck2,
  FileSpreadsheet,
  FileText,
  GitBranch,
  HardDrive,
  Loader2,
  Mail,
  Send,
  ShieldAlert,
  ShieldCheck,
  SkipForward,
  XCircle,
} from 'lucide-react';
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { DeliveryChannelState, RunDetailResponse, StepLogItem } from '../../lib/api';

export type FlowchartNodeKind = 'step' | 'approval' | 'channel';

export interface FlowchartNodeData {
  id: string;
  kind: FlowchartNodeKind;
  title: string;
  subtitle: string;
  status: string; // ok | completed | running | failed | skipped | waiting_approval | pending | approved | rejected | cancelled | sent
  step?: StepLogItem;
  channel?: DeliveryChannelState;
  durationMs?: number;
  errorText?: string;
}

interface EdgeSpec {
  from: string;
  to: string;
  status: string;
  kind: 'seq' | 'fanout';
}

interface ComputedPath {
  key: string;
  d: string;
  status: string;
}

const STEP_META: Array<{ key: string; title: string; subtitle: string; icon: typeof Database }> = [
  { key: 'parse_alert', title: '1. Parse & Dedup', subtitle: 'Ekstrak alert & IP', icon: Database },
  { key: 'enrich_intel', title: '2. Enrich Intel', subtitle: 'AbuseIPDB / VT / CVE', icon: ShieldAlert },
  { key: 'classify_context', title: '3. Classify', subtitle: 'TP/FP & severity Wazuh', icon: Cpu },
  { key: 'iris_create', title: '4. Create IRIS', subtitle: 'Buat case DFIR-IRIS', icon: ShieldCheck },
  { key: 'ai_stage_1', title: '5. AI Stage 1', subtitle: 'Threat intent / Triage', icon: Bot },
  { key: 'ai_stage_2', title: '6. AI Stage 2', subtitle: 'Report synthesis JSON', icon: Bot },
  { key: 'ai_stage_3', title: '7. AI Stage 3', subtitle: 'Auditor & guardrails', icon: Bot },
  { key: 'guardrail_markdown', title: '8. Compose MD', subtitle: 'Format 8 seksi CSIRT', icon: FileCheck2 },
  { key: 'iris_update_summary', title: '9. Update IRIS', subtitle: 'Sinkron summary & status', icon: ShieldCheck },
];

const CHANNEL_META: Array<{ key: string; title: string; subtitle: string; icon: typeof Mail }> = [
  { key: 'email_smtp', title: 'Email SMTP', subtitle: 'Kirim PDF laporan', icon: Mail },
  { key: 'gdoc_drive', title: 'Google Doc', subtitle: 'Upload Drive GDoc', icon: FileText },
  { key: 'raw_alert_drive', title: 'Raw Alert', subtitle: 'Arsip JSON mentah', icon: HardDrive },
  { key: 'sheets_mttd', title: 'Google Sheets', subtitle: 'Log MTTD / MTTR', icon: FileSpreadsheet },
  { key: 'telegram_notif', title: 'Telegram', subtitle: 'Notifikasi grup SOC', icon: Send },
];

function normalizeVisualStatus(raw: string): 'ok' | 'running' | 'failed' | 'skipped' | 'waiting' | 'pending' {
  const s = (raw || '').toLowerCase().trim();
  if (['ok', 'completed', 'approved', 'sent', 'sandbox_simulated', 'delivered'].includes(s)) return 'ok';
  if (['running', 'revising', 'delivering', 'queued'].includes(s)) return 'running';
  if (['failed', 'error', 'rejected', 'denied'].includes(s)) return 'failed';
  if (['skipped', 'cancelled', 'disabled', 'unconfigured'].includes(s)) return 'skipped';
  if (['waiting_approval', 'waiting', 'expired_preserved'].includes(s)) return 'waiting';
  return 'pending';
}

function formatDuration(ms?: number): string {
  if (!ms || ms <= 0) return '-';
  if (ms < 1000) return `${ms} ms`;
  return `${(ms / 1000).toFixed(1)} s`;
}

function buildFlowchartModel(data: RunDetailResponse): {
  phase1: FlowchartNodeData[];
  phase2: FlowchartNodeData[];
  approvalNode: FlowchartNodeData;
  channels: FlowchartNodeData[];
  allNodes: Map<string, FlowchartNodeData>;
} {
  const run = data.run;
  const runStatus = (run.status || '').toLowerCase();
  const currentStep = (run.currentStep || '').toLowerCase();

  // Keep latest attempt per stepKey
  const latestStepByKey = new Map<string, StepLogItem>();
  for (const st of data.steps) {
    const prev = latestStepByKey.get(st.stepKey);
    if (!prev || st.id >= prev.id) {
      latestStepByKey.set(st.stepKey, st);
    }
  }

  const allNodes = new Map<string, FlowchartNodeData>();

  const makeStepNode = (meta: (typeof STEP_META)[number]): FlowchartNodeData => {
    const step = latestStepByKey.get(meta.key);
    let status = step?.status || 'pending';
    if (runStatus === 'running' && currentStep === meta.key) {
      status = 'running';
    } else if (!step && (runStatus === 'cancelled' || runStatus === 'deleted')) {
      status = 'skipped';
    }
    const node: FlowchartNodeData = {
      id: `step:${meta.key}`,
      kind: 'step',
      title: meta.title,
      subtitle: step?.modelUsed ? step.modelUsed.split('/').pop()?.split(':')[0] || meta.subtitle : meta.subtitle,
      status,
      step,
      durationMs: step?.durationMs,
      errorText: step?.errorMessage,
    };
    allNodes.set(node.id, node);
    return node;
  };

  const phase1 = STEP_META.slice(0, 4).map(makeStepNode);
  const phase2 = STEP_META.slice(4, 9).map(makeStepNode);

  // Approval Gate node
  let apStatus = data.approval?.status || '';
  if (!apStatus) {
    if (runStatus === 'waiting_approval') apStatus = 'waiting_approval';
    else if (runStatus === 'completed' || runStatus === 'delivering' || runStatus === 'approved') apStatus = 'approved';
    else if (runStatus === 'cancelled' || runStatus === 'deleted') apStatus = 'cancelled';
    else if (runStatus === 'failed') apStatus = 'pending';
    else apStatus = 'pending';
  }
  const approvalNode: FlowchartNodeData = {
    id: 'approval:gate',
    kind: 'approval',
    title: '10. Approval Gate',
    subtitle: data.approval
      ? `${data.approval.decidedBy || data.approval.status.toUpperCase()}`
      : runStatus === 'waiting_approval'
        ? 'Menunggu reviewer'
        : 'Review & Konfirmasi',
    status: apStatus,
    errorText: data.approval?.reason,
  };
  allNodes.set(approvalNode.id, approvalNode);

  // Delivery Channels
  const channelByKey = new Map<string, DeliveryChannelState>();
  for (const ch of data.deliveryChannels) {
    channelByKey.set(ch.channel, ch);
  }
  const channels: FlowchartNodeData[] = CHANNEL_META.map((cm) => {
    const ch = channelByKey.get(cm.key);
    let status = ch?.status || 'pending';
    if (!ch && (runStatus === 'cancelled' || runStatus === 'deleted' || apStatus === 'cancelled')) {
      status = 'skipped';
    } else if (!ch && runStatus === 'delivering') {
      status = 'running';
    }
    const node: FlowchartNodeData = {
      id: `channel:${cm.key}`,
      kind: 'channel',
      title: cm.title,
      subtitle: ch?.externalRef || (ch ? cm.subtitle : 'Belum dijalankan'),
      status,
      channel: ch,
      errorText: ch?.lastError,
    };
    allNodes.set(node.id, node);
    return node;
  });

  return { phase1, phase2, approvalNode, channels, allNodes };
}

function NodeCard({
  node,
  selected,
  onClick,
  icon: Icon,
}: {
  node: FlowchartNodeData;
  selected: boolean;
  onClick: () => void;
  icon: typeof Database;
}) {
  const vis = normalizeVisualStatus(node.status);

  const cardTone =
    vis === 'running'
      ? 'border-[var(--ws-accent)] bg-[var(--ws-accent-soft)] shadow-[0_0_0_2px_rgba(56,189,248,0.22)] animate-pulse'
      : vis === 'ok'
        ? 'border-[var(--green-line)] bg-[var(--surface)] hover:bg-[var(--surface-hover)]'
        : vis === 'failed'
          ? 'border-[var(--rose-line)] bg-[var(--rose-bg)] hover:opacity-95'
          : vis === 'waiting'
            ? 'border-[var(--amber-line)] bg-[var(--amber-bg)] hover:opacity-95'
            : vis === 'skipped'
              ? 'border-dashed border-[var(--line-strong)] bg-[var(--surface-2)] opacity-70 hover:opacity-95'
              : 'border-[var(--line)] bg-[var(--surface)] opacity-80 hover:opacity-100';

  const badgeIcon =
    vis === 'running' ? (
      <Loader2 className="w-3.5 h-3.5 text-[var(--ws-accent-text)] animate-spin shrink-0" />
    ) : vis === 'ok' ? (
      <CheckCircle2 className="w-3.5 h-3.5 text-[var(--green)] shrink-0" />
    ) : vis === 'failed' ? (
      <XCircle className="w-3.5 h-3.5 text-[var(--rose)] shrink-0" />
    ) : vis === 'skipped' ? (
      <SkipForward className="w-3.5 h-3.5 text-[var(--muted)] shrink-0" />
    ) : vis === 'waiting' ? (
      <AlertTriangle className="w-3.5 h-3.5 text-[var(--amber)] shrink-0" />
    ) : (
      <Clock className="w-3.5 h-3.5 text-[var(--muted)] shrink-0" />
    );

  return (
    <button
      type="button"
      data-flow-id={node.id}
      onClick={onClick}
      className={`relative z-10 w-full text-left rounded-xl border p-2.5 transition-all cursor-pointer select-none ${cardTone} ${
        selected ? 'ring-2 ring-[var(--ws-accent)] ring-offset-1 ring-offset-[var(--surface-solid)] shadow-md' : 'shadow-xs'
      }`}
    >
      <div className="flex items-center justify-between gap-1.5">
        <span className="inline-flex items-center gap-1.5 min-w-0">
          <Icon className="w-3.5 h-3.5 text-[var(--text-2)] shrink-0" />
          <span className="text-[11px] font-bold text-[var(--text)] truncate">{node.title}</span>
        </span>
        {badgeIcon}
      </div>

      <div className="mt-1.5 rounded-md border border-[var(--line)] bg-[var(--surface-2)] px-2 py-1 flex items-center justify-between gap-1.5">
        <span className="text-[10px] font-mono-tabular text-[var(--text-2)] truncate" title={node.subtitle}>
          {node.subtitle}
        </span>
        {node.durationMs ? (
          <span className="text-[10px] font-mono-tabular text-[var(--muted)] shrink-0">
            {formatDuration(node.durationMs)}
          </span>
        ) : null}
      </div>

      {node.errorText && vis === 'failed' && (
        <div className="mt-1 text-[10px] font-mono-tabular text-[var(--rose)] truncate" title={node.errorText}>
          {node.errorText}
        </div>
      )}
    </button>
  );
}

export function PipelineFlowchart({
  data,
  selectedNodeId,
  onSelectNode,
}: {
  data: RunDetailResponse;
  selectedNodeId: string | null;
  onSelectNode: (node: FlowchartNodeData) => void;
}) {
  const model = useMemo(() => buildFlowchartModel(data), [data]);
  const containerRef = useRef<HTMLDivElement>(null);
  const [svgSize, setSvgSize] = useState<{ w: number; h: number }>({ w: 800, h: 420 });
  const [paths, setPaths] = useState<ComputedPath[]>([]);

  const edges = useMemo<EdgeSpec[]>(() => {
    const out: EdgeSpec[] = [];
    for (let i = 0; i < model.phase1.length - 1; i++) {
      out.push({ from: model.phase1[i].id, to: model.phase1[i + 1].id, status: model.phase1[i + 1].status, kind: 'seq' });
    }
    // Phase 1 last -> Phase 2 first
    out.push({
      from: model.phase1[model.phase1.length - 1].id,
      to: model.phase2[0].id,
      status: model.phase2[0].status,
      kind: 'fanout',
    });
    for (let i = 0; i < model.phase2.length - 1; i++) {
      out.push({ from: model.phase2[i].id, to: model.phase2[i + 1].id, status: model.phase2[i + 1].status, kind: 'seq' });
    }
    // Phase 2 last -> Approval gate
    out.push({
      from: model.phase2[model.phase2.length - 1].id,
      to: model.approvalNode.id,
      status: model.approvalNode.status,
      kind: 'fanout',
    });
    // Approval gate -> Delivery Hub -> Channels
    const anyDeliveryActive = model.channels.some((c) => {
      const v = normalizeVisualStatus(c.status);
      return v === 'ok' || v === 'running' || v === 'failed';
    });
    out.push({
      from: model.approvalNode.id,
      to: 'hub:delivery',
      status: anyDeliveryActive ? 'running' : model.approvalNode.status,
      kind: 'fanout',
    });
    for (const ch of model.channels) {
      out.push({ from: 'hub:delivery', to: ch.id, status: ch.status, kind: 'fanout' });
    }
    return out;
  }, [model]);

  const computePaths = useCallback(() => {
    const root = containerRef.current;
    if (!root) return;
    const rootRect = root.getBoundingClientRect();
    if (rootRect.width === 0 || rootRect.height === 0) return;

    const getBox = (id: string) => {
      const el = root.querySelector<HTMLElement>(`[data-flow-id="${id}"]`);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return {
        left: r.left - rootRect.left,
        right: r.right - rootRect.left,
        top: r.top - rootRect.top,
        bottom: r.bottom - rootRect.top,
        cx: r.left - rootRect.left + r.width / 2,
        cy: r.top - rootRect.top + r.height / 2,
      };
    };

    const nextPaths: ComputedPath[] = [];
    for (const e of edges) {
      const a = getBox(e.from);
      const b = getBox(e.to);
      if (!a || !b) continue;

      let d = '';
      if (e.kind === 'seq' && Math.abs(a.cy - b.cy) < 40) {
        // Horizontal card-to-card connector
        const x1 = a.right;
        const y1 = a.cy;
        const x2 = b.left;
        const y2 = b.cy;
        const dx = Math.max(12, (x2 - x1) * 0.5);
        d = `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
      } else {
        // Vertical S-curve / fan-out Bézier curve (Gambar 3 hub aesthetic)
        const x1 = a.cx;
        const y1 = a.bottom;
        const x2 = b.cx;
        const y2 = b.top;
        const dy = Math.max(18, (y2 - y1) * 0.55);
        d = `M ${x1} ${y1} C ${x1} ${y1 + dy}, ${x2} ${y2 - dy}, ${x2} ${y2}`;
      }
      nextPaths.push({ key: `${e.from}->${e.to}`, d, status: e.status });
    }

    setSvgSize({ w: Math.ceil(rootRect.width), h: Math.ceil(rootRect.height) });
    setPaths(nextPaths);
  }, [edges]);

  useLayoutEffect(() => {
    computePaths();
    const root = containerRef.current;
    if (!root || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => computePaths());
    ro.observe(root);
    return () => ro.disconnect();
  }, [computePaths]);

  const iconById = useMemo(() => {
    const map = new Map<string, typeof Database>();
    STEP_META.forEach((m) => map.set(`step:${m.key}`, m.icon));
    CHANNEL_META.forEach((m) => map.set(`channel:${m.key}`, m.icon));
    map.set('approval:gate', GitBranch);
    return map;
  }, []);

  const strokeColorFor = (status: string) => {
    const vis = normalizeVisualStatus(status);
    if (vis === 'ok') return 'var(--green)';
    if (vis === 'running') return 'var(--ws-accent)';
    if (vis === 'failed') return 'var(--rose)';
    if (vis === 'waiting') return 'var(--amber)';
    return 'var(--line-strong)';
  };

  return (
    <div className="rounded-xl border border-[var(--line)] bg-[var(--surface-2)] p-3.5 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="font-bold text-[var(--text)]">Alur Eksekusi Pipeline (Klik node untuk detail)</div>
        <div className="flex flex-wrap items-center gap-3 text-[11px] font-mono-tabular text-[var(--muted)]">
          <span className="inline-flex items-center gap-1">
            <span className="w-2 h-2 rounded-full bg-[var(--green)]" /> Selesai
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="w-2 h-2 rounded-full bg-[var(--ws-accent)]" /> Berjalan
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="w-2 h-2 rounded-full bg-[var(--amber)]" /> Menunggu
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="w-2 h-2 rounded-full bg-[var(--rose)]" /> Error
          </span>
        </div>
      </div>

      <div className="overflow-x-auto pb-1">
        <div
          ref={containerRef}
          className="relative min-w-[740px] rounded-xl border border-[var(--line)] bg-[var(--surface)] p-4 space-y-7"
          style={{
            backgroundImage: 'radial-gradient(var(--line) 1px, transparent 1px)',
            backgroundSize: '18px 18px',
          }}
        >
          <svg
            width={svgSize.w}
            height={svgSize.h}
            viewBox={`0 0 ${svgSize.w} ${svgSize.h}`}
            className="absolute inset-0 pointer-events-none z-0"
          >
            {paths.map((p) => {
              const vis = normalizeVisualStatus(p.status);
              const stroke = strokeColorFor(p.status);
              return (
                <path
                  key={p.key}
                  d={p.d}
                  fill="none"
                  stroke={stroke}
                  strokeWidth={vis === 'running' ? 2.4 : 1.75}
                  strokeDasharray={vis === 'running' ? '6 4' : vis === 'skipped' ? '4 4' : undefined}
                  strokeOpacity={vis === 'pending' ? 0.55 : 0.9}
                >
                  {vis === 'running' && (
                    <animate attributeName="stroke-dashoffset" from="20" to="0" dur="0.9s" repeatCount="indefinite" />
                  )}
                </path>
              );
            })}
          </svg>

          {/* Row 1: Ingest, Enrich, Classify, Create IRIS */}
          <div className="grid grid-cols-4 gap-3.5">
            {model.phase1.map((n) => (
              <NodeCard
                key={n.id}
                node={n}
                selected={selectedNodeId === n.id}
                onClick={() => onSelectNode(n)}
                icon={iconById.get(n.id) || Database}
              />
            ))}
          </div>

          {/* Row 2: AI Stage 1..3, Guardrail, Update IRIS */}
          <div className="grid grid-cols-5 gap-3">
            {model.phase2.map((n) => (
              <NodeCard
                key={n.id}
                node={n}
                selected={selectedNodeId === n.id}
                onClick={() => onSelectNode(n)}
                icon={iconById.get(n.id) || Bot}
              />
            ))}
          </div>

          {/* Row 3: Approval Gate -> DELIVERY Fan-Out Hub */}
          <div className="flex flex-col items-center gap-4">
            <div className="w-[240px]">
              <NodeCard
                node={model.approvalNode}
                selected={selectedNodeId === model.approvalNode.id}
                onClick={() => onSelectNode(model.approvalNode)}
                icon={GitBranch}
              />
            </div>

            <div
              data-flow-id="hub:delivery"
              className="relative z-10 px-3.5 py-1 rounded-full border border-[var(--ws-accent-line)] bg-[var(--surface)] text-[10px] font-bold tracking-wider uppercase text-[var(--ws-accent-text)] shadow-xs"
            >
              DELIVERY FAN-OUT
            </div>
          </div>

          {/* Row 4: 5 Parallel Delivery Channels */}
          <div className="grid grid-cols-5 gap-3">
            {model.channels.map((ch) => (
              <NodeCard
                key={ch.id}
                node={ch}
                selected={selectedNodeId === ch.id}
                onClick={() => onSelectNode(ch)}
                icon={iconById.get(ch.id) || Send}
              />
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
