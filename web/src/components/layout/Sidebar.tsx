import {
  Activity,
  BarChart3,
  CheckCircle2,
  Clock,
  Inbox,
  Search,
  Settings2,
  SlidersHorizontal,
  Terminal,
  Users,
} from 'lucide-react';
import type { ComponentType } from 'react';

export type NavKey =
  | 'queue'
  | 'history'
  | 'approvals'
  | 'actors'
  | 'stats'
  | 'wazuh'
  | 'studio'
  | 'console'
  | 'settings'
  | 'users';

interface NavItem {
  key: NavKey;
  label: string;
  icon: ComponentType<{ className?: string }>;
  badge?: string;
}

const OPS_ITEMS: NavItem[] = [
  { key: 'queue', label: 'Antrian', icon: Inbox, badge: '0' },
  { key: 'history', label: 'Riwayat', icon: Clock },
  { key: 'approvals', label: 'Approval', icon: CheckCircle2, badge: '0' },
  { key: 'actors', label: 'Cari Actor', icon: Search },
  { key: 'stats', label: 'Statistik', icon: BarChart3 },
  { key: 'wazuh', label: 'Wazuh Hit', icon: Activity },
];

const SYS_ITEMS: NavItem[] = [
  { key: 'studio', label: 'Pipeline Studio', icon: SlidersHorizontal },
  { key: 'console', label: 'Troubleshooting', icon: Terminal },
  { key: 'settings', label: 'Pengaturan', icon: Settings2 },
  { key: 'users', label: 'Manajemen User', icon: Users },
];

interface SidebarProps {
  activeNav: NavKey;
  onSelectNav: (key: NavKey) => void;
}

export function Sidebar({ activeNav, onSelectNav }: SidebarProps) {
  const renderGroup = (title: string, items: NavItem[]) => (
    <div className="space-y-1">
      <div className="px-3 py-1 text-[11px] font-semibold uppercase tracking-wider text-[var(--muted)]">
        {title}
      </div>
      {items.map((item) => {
        const Icon = item.icon;
        const active = activeNav === item.key;
        return (
          <button
            key={item.key}
            type="button"
            onClick={() => onSelectNav(item.key)}
            aria-current={active ? 'page' : undefined}
            className={`w-full flex items-center justify-between px-3 py-2 rounded-lg text-sm transition-colors ${
              active
                ? 'bg-[var(--ws-accent-soft)] text-[var(--ws-accent-text)] font-semibold border border-[var(--ws-accent-line)]'
                : 'text-[var(--text-2)] hover:bg-[var(--surface-hover)] hover:text-[var(--text)] border border-transparent'
            }`}
          >
            <span className="flex items-center gap-2.5">
              <Icon className="w-4 h-4 shrink-0" />
              <span>{item.label}</span>
            </span>
            {item.badge !== undefined && (
              <span className="font-mono-tabular text-xs px-1.5 py-0.5 rounded-full bg-[var(--control)] text-[var(--text-2)]">
                {item.badge}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );

  return (
    <aside className="w-full lg:w-56 shrink-0 border-b lg:border-b-0 lg:border-r border-[var(--line)] bg-[var(--shell)] p-3 space-y-5">
      {renderGroup('Operasi', OPS_ITEMS)}
      <div className="border-t border-[var(--line)]" />
      {renderGroup('Sistem', SYS_ITEMS)}
    </aside>
  );
}
