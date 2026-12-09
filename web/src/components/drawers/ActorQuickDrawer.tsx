import { useQuery } from '@tanstack/react-query';
import { ExternalLink, Globe2, ShieldAlert } from 'lucide-react';
import { searchActor } from '../../lib/api';
import { EmptyState, SeverityBadge, SlideDrawer, StatusPill } from '../ui/Primitives';

export function ActorQuickDrawer({
  ipQuery,
  onClose,
}: {
  ipQuery: string | null;
  onClose: () => void;
}) {
  const q = useQuery({
    queryKey: ['actor-quick', ipQuery],
    queryFn: () => searchActor({ q: ipQuery! }),
    enabled: Boolean(ipQuery),
  });

  const data = q.data;

  return (
    <SlideDrawer
      open={Boolean(ipQuery)}
      onClose={onClose}
      title={`Actor Intelligence: ${ipQuery ?? ''}`}
      subtitle="Riwayat kasus Diptera + IP-Intel sidecar (:8899)"
    >
      {q.isLoading && <div className="text-xs text-[var(--muted)]">Memuat intelijen IP...</div>}
      {q.isError && (
        <div className="rounded-lg border border-[var(--rose-line)] bg-[var(--rose-bg)] p-3 text-xs text-[var(--rose)]">
          {q.error instanceof Error ? q.error.message : 'Gagal memuat profil IP'}
        </div>
      )}

      {data && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <div className="rounded-lg border border-[var(--line)] bg-[var(--surface-2)] p-3">
              <div className="text-[11px] text-[var(--muted)]">AbuseIP Score</div>
              <div className="text-lg font-bold font-mono-tabular text-[var(--text)]">
                {data.intel ? `${data.intel.score}%` : '-'}
              </div>
              <div className="text-[11px] font-mono-tabular text-[var(--muted)]">
                {data.intel?.reputationSource ?? 'N/A'}
              </div>
            </div>
            <div className="rounded-lg border border-[var(--line)] bg-[var(--surface-2)] p-3">
              <div className="text-[11px] text-[var(--muted)]">Negara / ASN</div>
              <div className="text-sm font-bold text-[var(--text)] truncate">
                {data.intel?.country ?? 'Unknown'}
              </div>
              <div className="text-[11px] font-mono-tabular text-[var(--muted)] truncate">
                {data.intel?.asn ?? '-'}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--line)] bg-[var(--surface-2)] p-3">
            <div className="flex items-center gap-2 text-xs">
              <Globe2 className="w-4 h-4 text-[var(--ws-accent-text)]" />
              <span>
                <strong>{data.summary.uniqueCases}</strong> case unik ·{' '}
                <strong>{data.summary.totalMatches}</strong> kecocokan
              </span>
            </div>
            {data.neuropetraUrl && (
              <a
                href={data.neuropetraUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[var(--primary-bg)] hover:bg-[var(--primary-hover)] text-[var(--primary-ink)] text-xs font-semibold"
              >
                Buka di Neuropetra
                <ExternalLink className="w-3.5 h-3.5" />
              </a>
            )}
          </div>

          {data.matches.length === 0 ? (
            <EmptyState
              icon={<ShieldAlert className="w-5 h-5" />}
              title="Belum ada riwayat di Diptera"
              description="IP ini belum tercatat di case_indicators."
            />
          ) : (
            <div className="space-y-2">
              <div className="text-xs font-bold text-[var(--text-2)]">Case Terkait</div>
              {data.matches.map((m) => (
                <div
                  key={m.indicatorId}
                  className="rounded-lg border border-[var(--line)] p-3 bg-[var(--surface)] space-y-1.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono-tabular text-xs font-semibold text-[var(--ws-accent-text)]">
                      {m.ticketNumber || m.historyEntryId || `#${m.indicatorId}`}
                    </span>
                    <div className="flex items-center gap-1.5">
                      <SeverityBadge severity={m.severity} />
                      <StatusPill status={m.classification} label={m.classification || '-'} />
                    </div>
                  </div>
                  <div className="text-xs font-medium text-[var(--text)]">
                    {m.caseName || m.ruleDescription || '-'}
                  </div>
                  <div className="flex items-center justify-between text-[11px] font-mono-tabular text-[var(--muted)]">
                    <span>
                      {m.workspace.toUpperCase()} · {m.tenant || '-'} · IRIS #{m.irisCaseId || '-'}
                    </span>
                    <span>{new Date(m.seenAt).toLocaleString('id-ID')}</span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </SlideDrawer>
  );
}
