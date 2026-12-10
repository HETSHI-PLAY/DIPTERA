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
  const [tab, setTab] = useState<'health' | 'steps' | 'console' | 'audit'>(isAdmin ? 'health' : 'steps');
  const [actionFilter, setActionFilter] = useState('');
  const [actorFilter, setActorFilter] = useState('');
  const [logLevel, setLogLevel] = useState<'all' | 'error' | 'warn' | 'info'>('all');
  const [pruneDays, setPruneDays] = useState(30);
  const [expandedAuditId, setExpandedAuditId] = useState<number | null>(null);

  const runsQ = useQuery({ queryKey: ['queue', 'all'], queryFn: () => listQueue('all') });
  const auditQ = useQuery({
    queryKey: ['audit-logs', actionFilter, actorFilter],
    queryFn: () => getAuditLogs({ action: actionFilter, actor: actorFilter }),
    enabled: tab === 'audit',
  });
  const healthQ = useQuery({
    queryKey: ['health-matrix'],
    queryFn: getHealthMatrix,
    enabled: tab === 'health',
  });
  const recentQ = useQuery({
    queryKey: ['console-recent', logLevel],
    queryFn: () => getConsoleRecent(logLevel === 'all' ? '' : logLevel),
    enabled: tab === 'console' && isAdmin,
    refetchInterval: 8000,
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

  const mergedLogs = [...liveConsoleEntries, ...(recentQ.data?.items ?? [])]
    .filter((l, idx, arr) => arr.findIndex((x) => x.id === l.id && x.message === l.message) === idx)
    .filter((l) => logLevel === 'all' || (l.level || 'info').toLowerCase() === logLevel)
    .slice(0, 150);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-[25px] font-bold tracking-tight text-[var(--text)] font-display">Konsol &amp; Health</h1>

        <div className="inline-flex p-0.5 rounded-lg bg-[var(--control)] border border-[var(--line)]">
          {(
            [
              ['health', 'Health Matrix'],
              ['steps', 'Inspeksi Step'],
              ...(isAdmin ? ([['console', 'Konsol Live SSE']] as const) : []),
              ['audit', 'Audit Trail'],
            ] as const
          ).map(([k, lbl]) => (
            <button
              key={k}
              type="button"
              onClick={() => setTab(k)}
              className={`h-[34px] px-3 rounded-md text-xs font-semibold transition-colors ${
                tab === k ? 'bg-[var(--surface)] text-[var(--ws-accent-text)] shadow-xs' : 'text-[var(--muted)] hover:text-[var(--text)]'
              }`}
            >
              {lbl}
            </button>
          ))}
        </div>
      </div>

      {/* TAB 1: HEALTH MATRIX */}
      {tab === 'health' && (
        <SectionCard
          title="Status Dependensi Infrastruktur"
          action={
            isAdmin && (
              <div className="flex flex-wrap items-center gap-2">
                <div className="inline-flex items-center gap-1.5 text-xs">
                  <span className="text-[var(--muted)]">Retensi (hari):</span>
                  <input
                    type="number"
                    min={1}
                    max={365}
                    value={pruneDays}
                    onChange={(e) => setPruneDays(Number(e.target.value) || 30)}
                    className="h-[34px] w-16 px-2 rounded-lg border border-[var(--line-strong)] bg-[var(--surface-2)] font-mono-tabular text-xs"
                  />
                  <button
                    type="button"
                    disabled={pruneMut.isPending}
                    onClick={() => pruneMut.mutate()}
                    className="h-[34px] inline-flex items-center gap-1 px-2.5 rounded-lg border border-[var(--line-strong)] bg-[var(--surface-2)] hover:bg-[var(--surface-hover)] text-xs font-semibold"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    Prune
                  </button>
                </div>
                <button
                  type="button"
                  disabled={testMut.isPending}
                  onClick={() => testMut.mutate()}
                  className="h-[34px] inline-flex items-center gap-1.5 px-3 rounded-lg bg-[var(--primary-bg)] text-[var(--primary-ink)] text-xs font-semibold"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${testMut.isPending ? 'animate-spin' : ''}`} />
                  Test Semua Koneksi
                </button>
              </div>
            )
          }
        >
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {(healthQ.data?.services ?? []).map((svc) => (
              <div key={svc.service} className="rounded-xl border border-[var(--line)] bg-[var(--surface-2)] p-3.5 space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold text-[var(--text)] flex items-center gap-1.5">
                    <Activity className="w-3.5 h-3.5 text-[var(--ws-accent-text)]" />
                    {svc.label}
                  </span>
                  <StatusPill status={svc.status} />
                </div>
                <div className="flex items-center justify-between text-xs font-mono-tabular text-[var(--muted)]">
                  <span className="truncate">{svc.target || svc.category}</span>
                  <span className="shrink-0">{svc.latencyMs} ms</span>
                </div>
                {svc.details && <div className="text-xs text-[var(--text-2)] line-clamp-2">{svc.details}</div>}
              </div>
            ))}
          </div>
        </SectionCard>
      )}

      {/* TAB 2: STEP INSPECTOR */}
      {tab === 'steps' && (
        <SectionCard noPadding title="Inspeksi Step Eksekusi Pipeline">
          <div className="overflow-x-auto">
            <table className="w-full text-xs border-collapse">
              <thead>
                <tr className="border-b border-[var(--line)] bg-[var(--surface-2)] text-left text-[var(--muted)]">
                  <th className="py-3 px-4">Tiket / Run ID</th>
                  <th className="py-3 px-3">Workspace / GPU</th>
                  <th className="py-3 px-3">Analis</th>
                  <th className="py-3 px-3">Status</th>
                  <th className="py-3 px-3">Step Terakhir</th>
                  <th className="py-3 px-3">Penyebab / Error</th>
                  <th className="py-3 px-4 text-right">Aksi</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--line)]">
                {(runsQ.data?.items ?? []).map((r) => (
                  <tr key={r.id} className="hover:bg-[var(--surface-hover)]">
                    <td className="py-2.5 px-4 font-mono-tabular">
                      <div className="font-semibold text-[var(--ws-accent-text)]">{r.ticketNumber || '-'}</div>
                      <div className="text-xs text-[var(--muted)]">{r.id}</div>
                    </td>
                    <td className="py-2.5 px-3 font-mono-tabular uppercase">
                      {r.workspace} · {r.gpuHostId}
                    </td>
                    <td className="py-2.5 px-3 text-[var(--text-2)]">{r.createdByName || '-'}</td>
                    <td className="py-2.5 px-3">
                      <StatusPill status={r.status} />
                    </td>
                    <td className="py-2.5 px-3 font-mono-tabular">{r.currentStep || '-'}</td>
                    <td className="py-2.5 px-3 text-[var(--rose)] max-w-xs truncate">{r.errorSummary || '-'}</td>
                    <td className="py-2.5 px-4 text-right">
                      <button
                        type="button"
                        onClick={() => onInspectRun(r.id)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[var(--line-strong)] bg-[var(--surface-2)] hover:bg-[var(--surface-hover)] font-semibold"
                      >
                        <Eye className="w-3.5 h-3.5" />
                        Buka Step
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </SectionCard>
      )}

      {/* TAB 3: LIVE CONSOLE SSE (ERROR / ACTOR / CAUSE HIGHLIGHTING) */}
      {tab === 'console' && isAdmin && (
        <SectionCard
          title="Live Redacted Console Stream (SSE)"
          action={
            <div className="flex flex-wrap items-center gap-2">
              <div className="inline-flex p-0.5 rounded-lg bg-[var(--control)] border border-[var(--line)] text-xs">
                {(['all', 'error', 'warn', 'info'] as const).map((lvl) => (
                  <button
                    key={lvl}
                    type="button"
                    onClick={() => setLogLevel(lvl)}
                    className={`px-2.5 py-1 rounded-md font-semibold uppercase ${
                      logLevel === lvl ? 'bg-[var(--surface)] text-[var(--ws-accent-text)] shadow-xs' : 'text-[var(--muted)]'
                    }`}
                  >
                    {lvl}
                  </button>
                ))}
              </div>
              <span className="inline-flex items-center gap-1 text-xs text-[var(--muted)]">
                <ShieldCheck className="w-3.5 h-3.5 text-[var(--green)]" />
                Redacted
              </span>
            </div>
          }
        >
          <div className="rounded-xl border border-[var(--line-strong)] bg-slate-950 text-sky-100 p-3.5 font-mono-tabular text-xs max-h-[520px] overflow-y-auto space-y-1.5">
            {mergedLogs.map((l, i) => {
              const lvl = (l?.level || 'info').toLowerCase();
              const comp = l?.component || 'system';
              const ts = l?.timestamp ? new Date(l.timestamp).toLocaleTimeString('id-ID') : '--:--:--';
              return (
                <div
                  key={`${l?.id ?? i}-${i}`}
                  className={`leading-relaxed px-2 py-1 rounded ${lvl === 'error' ? 'bg-rose-950/50 border border-rose-900/50' : ''}`}
                >
                  <span className="text-slate-400">[{ts}]</span>{' '}
                  <span className={lvl === 'error' ? 'text-rose-400 font-bold' : lvl === 'warn' ? 'text-amber-300 font-semibold' : 'text-emerald-300'}>
                    {lvl.toUpperCase()}
                  </span>{' '}
                  <span className="text-sky-300">[{comp}]</span> <span>{l?.message || ''}</span>{' '}
                  {l?.fields && <span className="text-slate-400 break-all">{JSON.stringify(l.fields)}</span>}
                </div>
              );
            })}
            {mergedLogs.length === 0 && (
              <div className="text-slate-400 flex items-center gap-2 py-4 justify-center">
                <Terminal className="w-4 h-4" />
                Belum ada log untuk level ini.
              </div>
            )}
          </div>
        </SectionCard>
      )}

      {/* TAB 4: AUDIT TRAIL */}
      {tab === 'audit' && (
        <SectionCard
          noPadding
          title="Audit Trail Aktivitas User"
          action={
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                value={actorFilter}
                onChange={(e) => setActorFilter(e.target.value)}
                placeholder="Filter nama user..."
                className="h-[34px] px-3 rounded-lg border border-[var(--line-strong)] bg-[var(--surface-2)] text-xs w-44"
              />
              <input
                type="text"
                value={actionFilter}
                onChange={(e) => setActionFilter(e.target.value)}
                placeholder="Filter action (approval.approved, ...)..."
                className="h-[34px] px-3 rounded-lg border border-[var(--line-strong)] bg-[var(--surface-2)] font-mono-tabular text-xs w-64"
              />
            </div>
          }
        >
          <div className="overflow-x-auto">
            <table className="w-full text-xs border-collapse">
              <thead>
                <tr className="border-b border-[var(--line)] bg-[var(--surface-2)] text-left text-[var(--muted)]">
                  <th className="py-3 px-4">Waktu</th>
                  <th className="py-3 px-3">User / Aktor</th>
                  <th className="py-3 px-3">IP Address</th>
                  <th className="py-3 px-3">Action</th>
                  <th className="py-3 px-3">Resource</th>
                  <th className="py-3 px-4">Alasan / Ringkasan</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--line)]">
                {(auditQ.data?.items ?? []).map((a) => {
                  const expanded = expandedAuditId === a.id;
                  return (
                    <tr
                      key={a.id}
                      onClick={() => setExpandedAuditId(expanded ? null : a.id)}
                      className="hover:bg-[var(--surface-hover)] cursor-pointer align-top"
                    >
                      <td className="py-2.5 px-4 font-mono-tabular text-[var(--muted)] whitespace-nowrap">
                        {new Date(a.createdAt).toLocaleString('id-ID')}
                      </td>
                      <td className="py-2.5 px-3 font-semibold">{a.actorName || a.actorId || a.actorType}</td>
                      <td className="py-2.5 px-3 font-mono-tabular text-[var(--muted)]">{a.ipAddress || '-'}</td>
                      <td className="py-2.5 px-3 font-mono-tabular text-[var(--ws-accent-text)]">{a.action}</td>
                      <td className="py-2.5 px-3 font-mono-tabular">
                        {a.resourceType}:{a.resourceId || '-'}
                      </td>
                      <td className="py-2.5 px-4 font-mono-tabular text-[var(--text-2)] max-w-md">
                        <div className={expanded ? 'whitespace-pre-wrap break-all' : 'truncate'}>
                          {a.reason || JSON.stringify(a.after || a.before || {})}
                        </div>
                        {expanded && (a.before || a.after) && (
                          <pre className="mt-2 p-2 rounded bg-[var(--surface-2)] border border-[var(--line)] text-xs overflow-x-auto">
                            {JSON.stringify({ before: a.before, after: a.after }, null, 2)}
                          </pre>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </SectionCard>
      )}
    </div>
  );
}
