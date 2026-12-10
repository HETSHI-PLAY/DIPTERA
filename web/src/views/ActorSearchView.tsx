import { useMutation, useQuery } from '@tanstack/react-query';
import { Copy, Database, ExternalLink, Eye, Search, Shield } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { backfillActors, getHistory, searchActor, type HistoryEntry } from '../lib/api';
import { renderSafeMarkdownHTML } from '../lib/markdown';
import { EmptyState, SectionCard, SeverityBadge, SlideDrawer, StatusPill } from '../components/ui/Primitives';

export function ActorSearchView({
  initialQuery,
  isAdmin,
  onInspectRun,
  onToast,
}: {
  initialQuery?: string;
  isAdmin: boolean;
  onInspectRun: (runId: string) => void;
  onToast: (tone: 'success' | 'error' | 'info', text: string) => void;
}) {
  const [input, setInput] = useState(initialQuery || '');
  const [submitted, setSubmitted] = useState(initialQuery || '');
  const [wsFilter, setWsFilter] = useState('all');
  const [previewCase, setPreviewCase] = useState<HistoryEntry | null>(null);

  useEffect(() => {
    if (initialQuery) {
      setInput(initialQuery);
      setSubmitted(initialQuery);
    }
  }, [initialQuery]);

  const q = useQuery({
    queryKey: ['actor-search', submitted, wsFilter],
    queryFn: () => searchActor({ q: submitted, workspace: wsFilter }),
    enabled: Boolean(submitted.trim()),
  });

  const backfillMut = useMutation({
    mutationFn: backfillActors,
    onSuccess: (r) => {
      void q.refetch();
      onToast(
        'success',
        `Backfill selesai: ${r.result.scannedHistory} riwayat dipindai, ${r.result.insertedIndicators} indikator ditambahkan`,
      );
    },
    onError: (err) => onToast('error', err instanceof Error ? err.message : 'Backfill gagal'),
  });

  const openCaseReport = async (historyId?: string) => {
    if (!historyId) return;
    try {
      const entry = await getHistory(historyId);
      setPreviewCase(entry);
    } catch (e) {
      onToast('error', (e as Error).message);
    }
  };

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!input.trim()) return;
    setSubmitted(input.trim());
  };

  const data = q.data;
  const analytics = data?.analytics;
  const maxTimeline = Math.max(1, ...(analytics?.timeline ?? []).map((pt) => pt.count));
  const maxTactic = Math.max(1, ...(analytics?.attackTactics ?? []).map((t) => t.count));

  const previewMD = previewCase?.data?.reportMarkdown ?? previewCase?.data?.markdown ?? '';

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-[25px] font-bold tracking-tight text-[var(--text)] font-display">Cari Actor</h1>
        {isAdmin && (
          <button
            type="button"
            disabled={backfillMut.isPending}
            onClick={() => backfillMut.mutate()}
            className="h-[36px] inline-flex items-center gap-1.5 px-3 rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] hover:bg-[var(--surface-hover)] text-xs font-semibold text-[var(--text-2)]"
          >
            <Database className="w-3.5 h-3.5" />
            {backfillMut.isPending ? 'Memindai...' : 'Backfill Riwayat'}
          </button>
        )}
      </div>

      {/* Search Bar */}
      <SectionCard>
        <form onSubmit={onSubmit} className="flex flex-wrap gap-2.5">
          <div className="relative flex-1 min-w-[240px]">
            <Search className="w-4 h-4 text-[var(--muted)] absolute left-3 top-2.5" />
            <input
              type="text"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="Masukkan IPv4, IPv6, atau subnet CIDR (contoh: 185.220.101.44 atau 185.220.101.0/24)"
              className="w-full h-[38px] pl-9 pr-3 rounded-lg border border-[var(--line-strong)] bg-[var(--surface-2)] font-mono-tabular text-sm text-[var(--text)]"
            />
          </div>
          <select
            value={wsFilter}
            onChange={(e) => setWsFilter(e.target.value)}
            className="h-[38px] px-3 rounded-lg border border-[var(--line-strong)] bg-[var(--surface-2)] text-xs font-semibold"
          >
            <option value="all">Semua Workspace</option>
            <option value="asoc">ASOC</option>
            <option value="soc">SOC</option>
          </select>
          <button
            type="submit"
            className="h-[38px] px-4 rounded-lg bg-[var(--primary-bg)] hover:bg-[var(--primary-hover)] text-[var(--primary-ink)] text-xs font-semibold"
          >
            Cari Actor
          </button>
        </form>
      </SectionCard>

      {q.isError && (
        <div className="rounded-xl border border-[var(--rose-line)] bg-[var(--rose-bg)] p-4 text-xs text-[var(--rose)]">
          {q.error instanceof Error ? q.error.message : 'Query IP tidak valid'}
        </div>
      )}

      {data && (
        <>
          {/* Top 4 Reputation & Context Cards */}
          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
            <div className="rounded-xl bg-[var(--surface)] border border-[var(--line)] p-4 shadow-[var(--shadow)]">
              <div className="text-xs text-[var(--muted)]">Abuse Score</div>
              <div className="text-2xl font-bold font-mono-tabular text-[var(--text)] mt-1">
                {data.intel ? `${data.intel.score}%` : '-'}
              </div>
              <div className="text-xs font-mono-tabular text-[var(--muted)] mt-0.5">
                Sumber: {data.intel?.reputationSource ?? 'CIDR / N/A'}
              </div>
            </div>

            <div className="rounded-xl bg-[var(--surface)] border border-[var(--line)] p-4 shadow-[var(--shadow)]">
              <div className="text-xs text-[var(--muted)]">Negara &amp; ASN / ISP</div>
              <div className="text-lg font-bold text-[var(--text)] mt-1 truncate">{data.intel?.country ?? '-'}</div>
              <div className="text-xs font-mono-tabular text-[var(--muted)] truncate mt-0.5">
                {data.intel?.isp || data.intel?.asn || data.normalized}
              </div>
            </div>

            <div className="rounded-xl bg-[var(--surface)] border border-[var(--line)] p-4 shadow-[var(--shadow)]">
              <div className="text-xs text-[var(--muted)]">Kemunculan di Diptera</div>
              <div className="text-2xl font-bold font-mono-tabular text-[var(--text)] mt-1">
                {data.summary.uniqueCases} Case
              </div>
              <div className="text-xs text-[var(--muted)] mt-0.5">
                {data.summary.totalMatches} hit · {data.summary.tenantsSeen.length} tenant
              </div>
            </div>

            <div className="rounded-xl bg-[var(--surface)] border border-[var(--line)] p-4 shadow-[var(--shadow)] flex flex-col justify-between">
              <div className="text-xs text-[var(--muted)]">Profil Neuropetra</div>
              {data.neuropetraUrl ? (
                <a
                  href={data.neuropetraUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="mt-2 h-[36px] inline-flex items-center justify-center gap-1.5 px-3 rounded-lg bg-[var(--primary-bg)] hover:bg-[var(--primary-hover)] text-[var(--primary-ink)] text-xs font-semibold"
                >
                  Buka di Neuropetra
                  <ExternalLink className="w-3.5 h-3.5" />
                </a>
              ) : (
                <span className="text-xs text-[var(--muted)] mt-2">Tersedia untuk query IP spesifik</span>
              )}
            </div>
          </div>

          {/* Intent & Target Summary + Behavioral Chips */}
          {analytics && (
            <div className="rounded-xl border border-[var(--ws-accent-line)] bg-[var(--surface)] p-4 shadow-[var(--shadow)] space-y-2.5">
              <div className="text-xs font-bold uppercase tracking-wider text-[var(--ws-accent-text)]">
                Ringkasan Perilaku &amp; Target Aktor
              </div>
              <p className="text-sm text-[var(--text)]">{analytics.intentSummary}</p>
              {(analytics.targetHosts.length > 0 || analytics.endpointsTargeted.length > 0) && (
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  {analytics.targetHosts.slice(0, 5).map((h) => (
                    <span
                      key={h}
                      className="px-2.5 py-1 rounded-lg bg-[var(--surface-2)] border border-[var(--line)] font-mono-tabular text-xs text-[var(--text-2)]"
                    >
                      Host: {h}
                    </span>
                  ))}
                  {analytics.endpointsTargeted.slice(0, 5).map((ep) => (
                    <span
                      key={ep}
                      className="px-2.5 py-1 rounded-lg bg-[var(--amber-bg)] border border-[var(--amber-line)] font-mono-tabular text-xs text-[var(--amber)]"
                    >
                      {ep}
                    </span>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* 3-Card Attack Analytics Visual Diagrams */}
          {analytics && (
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
              {/* Target Tenant Breakdown */}
              <SectionCard title="Siapa yang Diserang (Tenant)">
                {analytics.targetTenants.length === 0 ? (
                  <div className="text-xs text-[var(--muted)] py-6 text-center">Belum ada distribusi tenant</div>
                ) : (
                  <div className="space-y-3">
                    {analytics.targetTenants.map((t) => (
                      <div key={t.tenant} className="space-y-1">
                        <div className="flex items-center justify-between text-xs">
                          <span className="font-semibold text-[var(--text)]">{t.tenant}</span>
                          <span className="font-mono-tabular text-[var(--muted)]">
                            {t.count} ({t.pct}%)
                          </span>
                        </div>
                        <div className="h-2.5 rounded-full bg-[var(--control)] overflow-hidden">
                          <div className="h-full bg-[var(--ws-accent)] rounded-full" style={{ width: `${Math.max(6, t.pct)}%` }} />
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </SectionCard>

              {/* Attack Tactics & Intent Breakdown */}
              <SectionCard title="Taktik & Pola Serangan">
                {analytics.attackTactics.length === 0 ? (
                  <div className="text-xs text-[var(--muted)] py-6 text-center">Belum ada taktik terklasifikasi</div>
                ) : (
                  <div className="space-y-3">
                    {analytics.attackTactics.map((tac) => (
                      <div key={tac.name} className="space-y-1">
                        <div className="flex items-center justify-between gap-2 text-xs">
                          <span className="font-medium text-[var(--text)] truncate">{tac.name}</span>
                          <span className="font-mono-tabular font-bold text-[var(--text)] shrink-0">{tac.count}</span>
                        </div>
                        <div className="h-2 rounded-full bg-[var(--control)] overflow-hidden">
                          <div
                            className="h-full bg-[var(--amber)] rounded-full"
                            style={{ width: `${Math.max(8, Math.round((tac.count / maxTactic) * 100))}%` }}
                          />
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </SectionCard>

              {/* Activity Timeline + Top Rules */}
              <SectionCard title="Timeline & Rule Dominan">
                <div className="space-y-4">
                  {analytics.timeline.length > 0 ? (
                    <div>
                      <div className="flex items-end gap-1.5 h-24 pt-2 border-b border-[var(--line)]">
                        {analytics.timeline.slice(-14).map((pt) => {
                          const hPct = Math.max(14, Math.round((pt.count / maxTimeline) * 100));
                          return (
                            <div
                              key={pt.date}
                              title={`${pt.date}: ${pt.count} hit`}
                              className="flex-1 flex flex-col items-center justify-end h-full"
                            >
                              <div
                                className="w-full rounded-t bg-[var(--primary-bg)] min-w-[8px]"
                                style={{ height: `${hPct}%` }}
                              />
                            </div>
                          );
                        })}
                      </div>
                      <div className="flex justify-between text-xs font-mono-tabular text-[var(--muted)] mt-1">
                        <span>{analytics.timeline[0]?.date}</span>
                        <span>{analytics.timeline[analytics.timeline.length - 1]?.date}</span>
                      </div>
                    </div>
                  ) : (
                    <div className="text-xs text-[var(--muted)] py-2 text-center">Belum ada grafik timeline</div>
                  )}

                  {analytics.topRules.length > 0 && (
                    <div className="space-y-1.5 pt-1 border-t border-[var(--line)]">
                      <div className="text-xs font-semibold text-[var(--text-2)]">Rule Paling Sering Terpicu</div>
                      {analytics.topRules.slice(0, 4).map((r) => (
                        <div key={r.name} className="flex items-center justify-between gap-2 text-xs">
                          <span className="text-[var(--text)] truncate">{r.name}</span>
                          <span className="font-mono-tabular font-bold text-[var(--ws-accent-text)] shrink-0">
                            {r.count}x
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </SectionCard>
            </div>
          )}

          {/* Case History Table */}
          <SectionCard
            noPadding
            title={`Case Terkait (${data.matches.length})`}
            subtitle="Klik baris untuk membaca isi laporan case secara penuh"
          >
            {data.matches.length === 0 ? (
              <div className="p-6">
                <EmptyState
                  icon={<Shield className="w-5 h-5" />}
                  title="Tidak ada kecocokan case"
                  description="IP/subnet ini belum tercatat pada kasus di Diptera."
                />
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs border-collapse">
                  <thead>
                    <tr className="border-b border-[var(--line)] bg-[var(--surface-2)] text-left text-[var(--muted)]">
                      <th className="py-3 px-4">Tiket / IRIS</th>
                      <th className="py-3 px-3">IP &amp; Subnet</th>
                      <th className="py-3 px-3">Tenant</th>
                      <th className="py-3 px-3">Nama Case / Rule</th>
                      <th className="py-3 px-3">Severity</th>
                      <th className="py-3 px-3">Klasifikasi</th>
                      <th className="py-3 px-4">Waktu (WIB)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--line)]">
                    {data.matches.map((m) => (
                      <tr
                        key={m.indicatorId}
                        onClick={() => void openCaseReport(m.historyEntryId || m.runId)}
                        className="hover:bg-[var(--surface-hover)] cursor-pointer"
                      >
                        <td className="py-2.5 px-4 font-mono-tabular whitespace-nowrap">
                          <div className="font-semibold text-[var(--ws-accent-text)]">{m.ticketNumber || '-'}</div>
                          <div className="text-xs text-[var(--muted)]">IRIS #{m.irisCaseId || '-'}</div>
                        </td>
                        <td className="py-2.5 px-3 font-mono-tabular whitespace-nowrap">
                          <div>{m.ipAddress}</div>
                          <div className="text-xs text-[var(--muted)]">{m.subnet24 || '-'}</div>
                        </td>
                        <td className="py-2.5 px-3 font-mono-tabular uppercase">
                          {m.workspace} · {m.tenant || '-'}
                        </td>
                        <td className="py-2.5 px-3 max-w-xs truncate">{m.caseName || m.ruleDescription || '-'}</td>
                        <td className="py-2.5 px-3">
                          <SeverityBadge severity={m.severity} />
                        </td>
                        <td className="py-2.5 px-3">
                          <StatusPill status={m.classification} label={m.classification || '-'} />
                        </td>
                        <td className="py-2.5 px-4 font-mono-tabular text-xs text-[var(--muted)] whitespace-nowrap">
                          {new Date(m.seenAt).toLocaleString('id-ID')}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </SectionCard>
        </>
      )}

      {/* Case Markdown Preview Drawer */}
      <SlideDrawer
        open={Boolean(previewCase)}
        onClose={() => setPreviewCase(null)}
        title={previewCase?.caseName || 'Detail Case'}
        subtitle={previewCase ? `${previewCase.ticketNumber || previewCase.id} · IRIS #${previewCase.irisCaseId || '-'}` : undefined}
        wide
      >
        {previewCase && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-[var(--line)]">
              <SeverityBadge severity={previewCase.severity} />
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard.writeText(previewMD);
                    onToast('success', 'Markdown disalin');
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[var(--line-strong)] bg-[var(--surface-2)] text-xs font-medium"
                >
                  <Copy className="w-3.5 h-3.5" />
                  Salin MD
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setPreviewCase(null);
                    onInspectRun(previewCase.id);
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[var(--line-strong)] bg-[var(--surface-2)] text-xs font-medium"
                >
                  <Eye className="w-3.5 h-3.5" />
                  Inspeksi Step
                </button>
              </div>
            </div>
            <div className="rounded-xl border border-[var(--line)] bg-[var(--surface-2)] p-4">
              <div dangerouslySetInnerHTML={{ __html: renderSafeMarkdownHTML(previewMD) }} />
            </div>
          </div>
        )}
      </SlideDrawer>
    </div>
  );
}
