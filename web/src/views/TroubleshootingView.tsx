import { useMutation, useQuery } from '@tanstack/react-query';
import { Activity, Eye, RefreshCw, ShieldCheck, Terminal, Trash2 } from 'lucide-react';
import { useState } from 'react';
import {
  getAuditLogs,
  getConsoleRecent,
  getHealthMatrix,
  listQueue,
  runRetentionPrune,
  testHealthMatrix,
} from '../lib/api';
import { type SSEConsoleLogEvent } from '../lib/sse';
import { SectionCard, StatusPill } from '../components/ui/Primitives';

export function TroubleshootingView({
  isAdmin,
  liveConsoleEntries,
  onInspectRun,
  onToast,
}: {
  isAdmin: boolean;
  liveConsoleEntries: SSEConsoleLogEvent[];
  onInspectRun: (runId: string) => void;
  onToast: (tone: 'success' | 'error' | 'info', text: string) => void;
}) {
  const [tab, setTab] = useState<'steps' | 'audit' | 'console'>('steps');
  const [actionFilter, setActionFilter] = useState('');
  const [pruneDays, setPruneDays] = useState(30);

  const runsQ = useQuery({ queryKey: ['queue', 'all'], queryFn: () => listQueue('all') });
  const auditQ = useQuery({
    queryKey: ['audit-logs', actionFilter],
    queryFn: () => getAuditLogs({ action: actionFilter }),
    enabled: tab === 'audit',
  });
  const healthQ = useQuery({
    queryKey: ['health-matrix'],
    queryFn: getHealthMatrix,
    enabled: tab === 'console',
  });
  const recentQ = useQuery({
    queryKey: ['console-recent'],
    queryFn: () => getConsoleRecent(),
    enabled: tab === 'console' && isAdmin,
  });

  const testMut = useMutation({
    mutationFn: testHealthMatrix,
    onSuccess: () => {
      void healthQ.refetch();
      onToast('success', 'Probe konektivitas selesai');
    },
  });

  const pruneMut = useMutation({
    mutationFn: () => runRetentionPrune(pruneDays),
    onSuccess: (r) => {
      onToast(
        'success',
        `Retention Prune (${r.result.retentionDays}h): ${r.result.stepPayloadsPruned} step payload & ${r.result.expiredRawLogsCleaned} raw log dibersihkan`,
      );
    },
    onError: (err) => onToast('error', err instanceof Error ? err.message : 'Prune gagal'),
  });

  const combinedLogs = [...liveConsoleEntries, ...(recentQ.data?.items ?? [])].slice(0, 120);

  return (
    <div className="space-y-4">
      <SectionCard
        title="Troubleshooting Console & Audit Trail"
        subtitle="Inspeksi step eksekusi & payload ter-redact, jejak audit permanen, dan status koneksi infrastruktur"
        action={
          <div className="flex flex-wrap gap-1.5">
            {(
              [
                ['steps', 'Step Inspector'],
                ['audit', 'Audit Trail'],
                ...(isAdmin ? [['console', 'Live Console & Health Matrix']] : []),
              ] as Array<[typeof tab, string]>
            ).map(([k, lbl]) => (
              <button
                key={k}
                type="button"
                onClick={() => setTab(k)}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold border ${
                  tab === k
                    ? 'bg-[var(--ws-accent-soft)] text-[var(--ws-accent-text)] border-[var(--ws-accent-line)]'
                    : 'bg-[var(--surface-2)] text-[var(--text-2)] border-[var(--line)]'
                }`}
              >
                {lbl}
              </button>
            ))}
          </div>
        }
      >
        {tab === 'steps' && (
          <div className="overflow-x-auto">
            <table className="w-full text-xs border-collapse">
              <thead>
                <tr className="border-b border-[var(--line)] text-left text-[var(--muted)]">
                  <th className="py-2 pr-3">Tiket / Run ID</th>
                  <th className="py-2 pr-3">Workspace / GPU</th>
                  <th className="py-2 pr-3">Status</th>
                  <th className="py-2 pr-3">Step Terakhir</th>
                  <th className="py-2 pr-3">Error Summary</th>
                  <th className="py-2 text-right">Aksi</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--line)]">
                {(runsQ.data?.items ?? []).map((r) => (
                  <tr key={r.id} className="hover:bg-[var(--surface-hover)]">
                    <td className="py-2.5 pr-3 font-mono-tabular">
                      <div className="font-semibold text-[var(--ws-accent-text)]">{r.ticketNumber || '-'}</div>
                      <div className="text-[11px] text-[var(--muted)]">{r.id}</div>
                    </td>
                    <td className="py-2.5 pr-3 font-mono-tabular uppercase">
                      {r.workspace} · {r.gpuHostId}
                    </td>
                    <td className="py-2.5 pr-3">
                      <StatusPill status={r.status} />
                    </td>
                    <td className="py-2.5 pr-3 font-mono-tabular">{r.currentStep || '-'}</td>
                    <td className="py-2.5 pr-3 text-[var(--rose)] max-w-xs truncate">{r.errorSummary || '-'}</td>
                    <td className="py-2.5 text-right">
                      <button
                        type="button"
                        onClick={() => onInspectRun(r.id)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-[var(--line-strong)] bg-[var(--surface-2)] hover:bg-[var(--surface-hover)] font-semibold"
                      >
                        <Eye className="w-3.5 h-3.5" />
                        Buka Inspector
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {tab === 'audit' && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                value={actionFilter}
                onChange={(e) => setActionFilter(e.target.value)}
                placeholder="Filter action (misal: approval.approved, studio.prompt_updated)..."
                className="px-3 py-1.5 rounded-lg border border-[var(--line-strong)] bg-[var(--bg)] font-mono-tabular text-xs w-80"
              />
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs border-collapse">
                <thead>
                  <tr className="border-b border-[var(--line)] text-left text-[var(--muted)]">
                    <th className="py-2 pr-3">Waktu</th>
                    <th className="py-2 pr-3">Aktor</th>
                    <th className="py-2 pr-3">Action</th>
                    <th className="py-2 pr-3">Resource</th>
                    <th className="py-2">Detail / Alasan</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--line)]">
                  {(auditQ.data?.items ?? []).map((a) => (
                    <tr key={a.id} className="hover:bg-[var(--surface-hover)]">
                      <td className="py-2 pr-3 font-mono-tabular text-[11px] text-[var(--muted)] whitespace-nowrap">
                        {new Date(a.createdAt).toLocaleString('id-ID')}
                      </td>
                      <td className="py-2 pr-3">
                        <span className="font-semibold">{a.actorName || a.actorId || a.actorType}</span>
                      </td>
                      <td className="py-2 pr-3 font-mono-tabular text-[var(--ws-accent-text)]">{a.action}</td>
                      <td className="py-2 pr-3 font-mono-tabular text-[11px]">
                        {a.resourceType}:{a.resourceId || '-'}
                      </td>
                      <td className="py-2 text-[11px] font-mono-tabular text-[var(--text-2)] max-w-md truncate">
                        {a.reason || JSON.stringify(a.after || a.before || {})}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {tab === 'console' && isAdmin && (
          <div className="space-y-5">
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs font-bold text-[var(--text-2)]">
                  <Activity className="w-4 h-4 text-[var(--ws-accent-text)]" />
                  Health Matrix Infrastruktur
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <div className="inline-flex items-center gap-1.5 text-xs">
                    <span className="text-[var(--muted)]">Retensi (hari):</span>
                    <input
                      type="number"
                      min={1}
                      max={365}
                      value={pruneDays}
                      onChange={(e) => setPruneDays(Number(e.target.value) || 30)}
                      className="w-16 px-2 py-1 rounded border border-[var(--line-strong)] bg-[var(--bg)] font-mono-tabular text-xs"
                    />
                    <button
                      type="button"
                      disabled={pruneMut.isPending}
                      onClick={() => pruneMut.mutate()}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-[var(--line-strong)] bg-[var(--surface-2)] hover:bg-[var(--surface-hover)] text-xs font-semibold"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      Prune Sekarang
                    </button>
                  </div>
                  <button
                    type="button"
                    disabled={testMut.isPending}
                    onClick={() => testMut.mutate()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[var(--primary-bg)] text-[var(--primary-ink)] text-xs font-semibold"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    Test Connection Semua
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                {(healthQ.data?.services ?? []).map((svc) => (
                  <div key={svc.service} className="rounded-xl border border-[var(--line)] bg-[var(--surface-2)] p-3 space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-bold text-[var(--text)]">{svc.label}</span>
                      <StatusPill status={svc.status} />
                    </div>
                    <div className="flex items-center justify-between text-[11px] font-mono-tabular text-[var(--muted)]">
                      <span>{svc.target || svc.category}</span>
                      <span>{svc.latencyMs} ms</span>
                    </div>
                    {svc.details && <div className="text-[11px] text-[var(--text-2)] truncate">{svc.details}</div>}
                  </div>
                ))}
              </div>
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs font-bold text-[var(--text-2)]">
                <span className="flex items-center gap-1.5">
                  <Terminal className="w-4 h-4 text-[var(--ws-accent-text)]" />
                  Live Redacted Console Stream (SSE)
                </span>
                <span className="flex items-center gap-1 text-[11px] font-normal text-[var(--muted)]">
                  <ShieldCheck className="w-3.5 h-3.5 text-[var(--green)]" />
                  Secret Redaction Aktif
                </span>
              </div>
              <div className="rounded-xl border border-[var(--line-strong)] bg-slate-950 text-sky-100 p-3 font-mono-tabular text-[11px] max-h-72 overflow-y-auto space-y-1">
                {combinedLogs.map((l, i) => {
                  const lvl = (l?.level || 'info').toLowerCase();
                  const comp = l?.component || 'system';
                  const ts = l?.timestamp ? new Date(l.timestamp).toLocaleTimeString('id-ID') : '--:--:--';
                  return (
                    <div key={`${l?.id ?? i}-${i}`} className="leading-relaxed">
                      <span className="text-slate-400">[{ts}]</span>{' '}
                      <span className={lvl === 'error' ? 'text-rose-400' : lvl === 'warn' ? 'text-amber-300' : 'text-emerald-300'}>
                        {lvl.toUpperCase()}
                      </span>{' '}
                      <span className="text-sky-300">[{comp}]</span> {l?.message || ''}{' '}
                      {l?.fields ? <span className="text-slate-400">{JSON.stringify(l.fields)}</span> : null}
                    </div>
                  );
                })}
                {combinedLogs.length === 0 && (
                  <div className="text-slate-400">Belum ada log konsol yang tercatat.</div>
                )}
              </div>
            </div>
          </div>
        )}
      </SectionCard>
    </div>
  );
}
