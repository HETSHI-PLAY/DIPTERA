import { useMutation, useQuery } from '@tanstack/react-query';
import { Database, ExternalLink, Search, Shield } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { backfillActors, searchActor } from '../lib/api';
import { EmptyState, SectionCard, SeverityBadge, StatusPill } from '../components/ui/Primitives';

export function ActorSearchView({
  initialQuery,
  isAdmin,
  onToast,
}: {
  initialQuery?: string;
  isAdmin: boolean;
  onToast: (tone: 'success' | 'error' | 'info', text: string) => void;
}) {
  const [input, setInput] = useState(initialQuery || '');
  const [submitted, setSubmitted] = useState(initialQuery || '');
  const [wsFilter, setWsFilter] = useState('all');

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
        `Backfill selesai: ${r.result.scannedHistory} riwayat dipindai, ${r.result.insertedIndicators} indikator baru ditambahkan`,
      );
    },
    onError: (err) => onToast('error', err instanceof Error ? err.message : 'Backfill gagal'),
  });

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!input.trim()) return;
    setSubmitted(input.trim());
  };

  const data = q.data;

  return (
    <div className="space-y-4">
      <SectionCard
        title="Cari Actor / Source IP & Subnet"
        subtitle="Cari histori IPv4, IPv6, atau subnet CIDR (/24) lintas tenant dengan reputasi IP-Intel & tautan langsung Neuropetra"
        action={
          isAdmin && (
            <button
              type="button"
              disabled={backfillMut.isPending}
              onClick={() => backfillMut.mutate()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[var(--line-strong)] bg-[var(--surface-2)] hover:bg-[var(--surface-hover)] text-xs font-semibold text-[var(--text-2)]"
            >
              <Database className="w-3.5 h-3.5" />
              {backfillMut.isPending ? 'Memindai...' : 'Backfill Riwayat v2'}
            </button>
          )
        }
      >
        <form onSubmit={onSubmit} className="flex flex-wrap gap-2">
          <div className="relative flex-1 min-w-[240px]">
            <Search className="w-4 h-4 text-[var(--muted)] absolute left-3 top-2.5" />
            <input
              type="text"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="Contoh: 185.220.101.44 atau 185.220.101.0/24"
              className="w-full pl-9 pr-3 py-2 rounded-lg border border-[var(--line-strong)] bg-[var(--bg)] font-mono-tabular text-sm text-[var(--text)]"
            />
          </div>
          <select
            value={wsFilter}
            onChange={(e) => setWsFilter(e.target.value)}
            className="px-3 py-2 rounded-lg border border-[var(--line-strong)] bg-[var(--bg)] text-xs font-semibold"
          >
            <option value="all">Semua Workspace</option>
            <option value="asoc">ASOC</option>
            <option value="soc">SOC</option>
          </select>
          <button
            type="submit"
            className="px-4 py-2 rounded-lg bg-[var(--primary-bg)] hover:bg-[var(--primary-hover)] text-[var(--primary-ink)] text-xs font-semibold"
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
          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
            <div className="rounded-xl bg-[var(--surface)] border border-[var(--line)] p-4">
              <div className="text-xs text-[var(--muted)]">AbuseIPDB Score</div>
              <div className="text-xl font-bold font-mono-tabular text-[var(--text)] mt-1">
                {data.intel ? `${data.intel.score}%` : '-'}
              </div>
              <div className="text-[11px] font-mono-tabular text-[var(--muted)]">
                Sumber: {data.intel?.reputationSource ?? 'CIDR / N/A'}
              </div>
            </div>
            <div className="rounded-xl bg-[var(--surface)] border border-[var(--line)] p-4">
              <div className="text-xs text-[var(--muted)]">Negara &amp; ASN</div>
              <div className="text-base font-bold text-[var(--text)] mt-1 truncate">
                {data.intel?.country ?? '-'}
              </div>
              <div className="text-[11px] font-mono-tabular text-[var(--muted)] truncate">
                {data.intel?.asn ?? data.normalized}
              </div>
            </div>
            <div className="rounded-xl bg-[var(--surface)] border border-[var(--line)] p-4">
              <div className="text-xs text-[var(--muted)]">Total Kasus Diptera</div>
              <div className="text-xl font-bold font-mono-tabular text-[var(--text)] mt-1">
                {data.summary.uniqueCases} Case
              </div>
              <div className="text-[11px] text-[var(--muted)]">
                {data.summary.totalMatches} hit indikator · {data.summary.tenantsSeen.length} tenant
              </div>
            </div>
            <div className="rounded-xl bg-[var(--surface)] border border-[var(--line)] p-4 flex flex-col justify-between">
              <div className="text-xs text-[var(--muted)]">Integrasi Threat Intel</div>
              {data.neuropetraUrl ? (
                <a
                  href={data.neuropetraUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="mt-2 inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-[var(--primary-bg)] hover:bg-[var(--primary-hover)] text-[var(--primary-ink)] text-xs font-semibold"
                >
                  Buka di Neuropetra
                  <ExternalLink className="w-3.5 h-3.5" />
                </a>
              ) : (
                <span className="text-xs text-[var(--muted)] mt-2">Masukkan IP spesifik untuk tautan Neuropetra</span>
              )}
            </div>
          </div>

          <SectionCard title={`Riwayat Kecocokan (${data.matches.length})`} subtitle={`Normalized query: ${data.normalized} (${data.queryType})`}>
            {data.matches.length === 0 ? (
              <EmptyState
                icon={<Shield className="w-5 h-5" />}
                title="Tidak ada kecocokan case"
                description="IP/subnet ini belum tercatat pada kasus di Diptera."
              />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs border-collapse">
                  <thead>
                    <tr className="border-b border-[var(--line)] text-left text-[var(--muted)]">
                      <th className="py-2 pr-3">Tiket / IRIS</th>
                      <th className="py-2 pr-3">IP &amp; Subnet</th>
                      <th className="py-2 pr-3">Tenant</th>
                      <th className="py-2 pr-3">Nama Case / Rule</th>
                      <th className="py-2 pr-3">Severity</th>
                      <th className="py-2 pr-3">Klasifikasi</th>
                      <th className="py-2">Waktu</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--line)]">
                    {data.matches.map((m) => (
                      <tr key={m.indicatorId} className="hover:bg-[var(--surface-hover)]">
                        <td className="py-2.5 pr-3 font-mono-tabular whitespace-nowrap">
                          <div className="font-semibold text-[var(--ws-accent-text)]">{m.ticketNumber || '-'}</div>
                          <div className="text-[11px] text-[var(--muted)]">IRIS #{m.irisCaseId || '-'}</div>
                        </td>
                        <td className="py-2.5 pr-3 font-mono-tabular whitespace-nowrap">
                          <div>{m.ipAddress}</div>
                          <div className="text-[11px] text-[var(--muted)]">{m.subnet24 || '-'}</div>
                        </td>
                        <td className="py-2.5 pr-3 font-mono-tabular uppercase">
                          {m.workspace} · {m.tenant || '-'}
                        </td>
                        <td className="py-2.5 pr-3 max-w-xs truncate">{m.caseName || m.ruleDescription || '-'}</td>
                        <td className="py-2.5 pr-3">
                          <SeverityBadge severity={m.severity} />
                        </td>
                        <td className="py-2.5 pr-3">
                          <StatusPill status={m.classification} label={m.classification || '-'} />
                        </td>
                        <td className="py-2.5 font-mono-tabular text-[11px] text-[var(--muted)] whitespace-nowrap">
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
    </div>
  );
}
