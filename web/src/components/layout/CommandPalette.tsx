import { ArrowRight, Search, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { NavKey } from './Sidebar';

const MENU_OPTIONS: Array<{ key: NavKey; label: string; hint: string; adminOnly?: boolean }> = [
  { key: 'queue', label: 'Antrian', hint: 'Submit batch alert, pilih GPU & pantau eksekusi antrean' },
  { key: 'history', label: 'Riwayat Case', hint: 'Pencarian isi laporan Markdown & filter waktu WIB' },
  { key: 'approvals', label: 'Approval', hint: 'Review laporan, Enlarge reader, Revisi AI & Delivery Channels' },
  { key: 'stats', label: 'Statistik & Streak', hint: 'KPI personal, Burning Shield streak WIB & Leaderboard PP' },
  { key: 'wazuh', label: 'Wazuh Hit Counter', hint: 'Agregasi alert per tenant/grup, severity & Top Agent/Rule' },
  { key: 'actors', label: 'Cari Actor / IP', hint: 'Analitik serangan IPv4/IPv6/CIDR, riwayat kasus & Neuropetra' },
  { key: 'studio', label: 'Pipeline Studio', hint: 'Alur stage/channel, 9 prompt modular, versi & preset GPU', adminOnly: true },
  { key: 'console', label: 'Konsol & Health', hint: 'Health Matrix, Inspeksi Step, Konsol SSE & Audit Trail' },
  { key: 'settings', label: 'Pengaturan', hint: 'Tenant, Wazuh, Google OAuth2 Vault, GPU Node & User', adminOnly: true },
];

const IP_OR_CIDR_HINT = /^[0-9a-fA-F.:/]+$/;

export function CommandPalette({
  open,
  onClose,
  isAdmin,
  onNavigate,
  onLookupActor,
}: {
  open: boolean;
  onClose: () => void;
  isAdmin: boolean;
  onNavigate: (key: NavKey) => void;
  onLookupActor: (query: string) => void;
}) {
  const [query, setQuery] = useState('');

  useEffect(() => {
    if (open) setQuery('');
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const q = query.trim().toLowerCase();
  const looksLikeIP = q.length >= 3 && IP_OR_CIDR_HINT.test(q) && (q.includes('.') || q.includes(':'));
  const filteredMenus = MENU_OPTIONS.filter(
    (m) => (!m.adminOnly || isAdmin) && (!q || m.label.toLowerCase().includes(q) || m.hint.toLowerCase().includes(q)),
  );

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center pt-20 px-4" role="dialog" aria-modal="true" aria-label="Pencarian cepat">
      <div className="fixed inset-0 bg-slate-950/45 backdrop-blur-[2px]" onClick={onClose} />
      <div className="relative z-10 w-full max-w-lg rounded-xl bg-[var(--surface)] border border-[var(--line-strong)] shadow-2xl overflow-hidden">
        <div className="px-3.5 py-2.5 border-b border-[var(--line)] flex items-center gap-2.5 bg-[var(--surface-2)]">
          <Search className="w-4 h-4 text-[var(--muted)]" />
          <input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && looksLikeIP) {
                onLookupActor(query.trim());
                onClose();
              } else if (e.key === 'Enter' && filteredMenus.length > 0) {
                onNavigate(filteredMenus[0].key);
                onClose();
              }
            }}
            placeholder="Ketik IP (185.220.101.44 / /24) atau nama halaman..."
            className="flex-1 bg-transparent text-sm text-[var(--text)] focus:outline-none"
          />
          <button type="button" onClick={onClose} aria-label="Tutup">
            <X className="w-4 h-4 text-[var(--muted)]" />
          </button>
        </div>

        <div className="max-h-80 overflow-y-auto p-2 space-y-1">
          {looksLikeIP && (
            <button
              type="button"
              onClick={() => {
                onLookupActor(query.trim());
                onClose();
              }}
              className="w-full px-3 py-2 rounded-lg bg-[var(--ws-accent-soft)] border border-[var(--ws-accent-line)] text-left flex items-center justify-between text-xs"
            >
              <span>
                Cari Actor IP / CIDR <strong className="font-mono-tabular">{query.trim()}</strong>
              </span>
              <ArrowRight className="w-3.5 h-3.5 text-[var(--ws-accent-text)]" />
            </button>
          )}

          {filteredMenus.map((m) => (
            <button
              key={m.key}
              type="button"
              onClick={() => {
                onNavigate(m.key);
                onClose();
              }}
              className="w-full px-3 py-2 rounded-lg hover:bg-[var(--surface-hover)] text-left flex items-center justify-between gap-3 transition-colors"
            >
              <div>
                <div className="text-xs font-semibold text-[var(--text)]">{m.label}</div>
                <div className="text-xs text-[var(--muted)]">{m.hint}</div>
              </div>
              <ArrowRight className="w-3.5 h-3.5 text-[var(--muted)] shrink-0" />
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
