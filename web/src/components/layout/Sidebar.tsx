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
} from 'lucide-react';
import type { ComponentType, MouseEvent } from 'react';
import { navPath } from '../../lib/router';

export type NavKey =
  | 'queue'
  | 'history'
  | 'approvals'
  | 'stats'
  | 'wazuh'
  | 'actors'
  | 'studio'
  | 'console'
  | 'settings';

interface NavItem {
  key: NavKey;
  label: string;
  icon: ComponentType<{ className?: string }>;
  adminOnly?: boolean;
}

const OPS_ITEMS: NavItem[] = [
  { key: 'queue', label: 'Antrian', icon: Inbox },
  { key: 'history', label: 'Riwayat', icon: Clock },
  { key: 'approvals', label: 'Approval', icon: CheckCircle2 },
  { key: 'stats', label: 'Statistik', icon: BarChart3 },
  { key: 'wazuh', label: 'Wazuh Hit', icon: Activity },
];

const SYS_ITEMS: NavItem[] = [
  { key: 'actors', label: 'Cari Actor', icon: Search },
  { key: 'studio', label: 'Pipeline Studio', icon: SlidersHorizontal, adminOnly: true },
  { key: 'console', label: 'Konsol & Health', icon: Terminal },
  { key: 'settings', label: 'Pengaturan', icon: Settings2, adminOnly: true },
];

interface SidebarProps {
  open: boolean;
  onCloseMobile?: () => void;
  activeNav: NavKey;
  onSelectNav: (key: NavKey) => void;
  isAdmin: boolean;
  queueCount: number;
  pendingApprovalCount: number;
}

export function Sidebar({
  open,
  onCloseMobile,
  activeNav,
  onSelectNav,
  isAdmin,
  queueCount,
  pendingApprovalCount,
}: SidebarProps) {

  const getBadge = (key: NavKey): string | undefined => {
    if (key === 'queue') return String(queueCount);
    if (key === 'approvals') return String(pendingApprovalCount);
    return undefined;
  };

  const renderGroup = (title: string, items: NavItem[]) => {
    const visible = items.filter((item) => !item.adminOnly || isAdmin);
    if (visible.length === 0) return null;

    const handleLinkClick = (e: MouseEvent<HTMLAnchorElement>, key: NavKey) => {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) {
        return;
      }
      e.preventDefault();
      onSelectNav(key);
    };

    return (
      <div className="space-y-1">
        <div className="px-3 py-1 text-xs font-semibold uppercase tracking-wider text-[var(--muted)]">
          {title}
        </div>
        <ul className="space-y-1">
          {visible.map((item) => {
            const Icon = item.icon;
            const active = activeNav === item.key;
            const badge = getBadge(item.key);
            const href = navPath(item.key);
            return (
              <li key={item.key}>
                <a
                  href={href}
                  onClick={(e) => handleLinkClick(e, item.key)}
                  aria-current={active ? 'page' : undefined}
                  className={`w-full flex items-center justify-between px-3 py-2 rounded-lg text-sm transition-colors ${
                    active
                      ? 'bg-[var(--ws-accent-soft)] text-[var(--ws-accent-text)] font-semibold border border-[var(--ws-accent-line)]'
                      : 'text-[var(--text-2)] hover:bg-[var(--surface-hover)] hover:text-[var(--text)] border border-transparent'
                  }`}
                >
                  <span className="flex items-center gap-2.5">
                    <Icon className="w-4 h-4 shrink-0" aria-hidden="true" />
                    <span>{item.label}</span>
                  </span>
                  {badge !== undefined && (
                    <span
                      className={`font-mono-tabular text-xs px-2 py-0.5 rounded-full ${
                        item.key === 'approvals' && pendingApprovalCount > 0
                          ? 'bg-[var(--amber-bg)] text-[var(--amber)] border border-[var(--amber-line)]'
                          : 'bg-[var(--control)] text-[var(--text-2)]'
                      }`}
                    >
                      {badge}
                    </span>
                  )}
                </a>
              </li>
            );
          })}
        </ul>
      </div>
    );
  };

  return (
    <>
      <div
        onClick={onCloseMobile}
        aria-hidden="true"
        className={`fixed inset-x-0 top-14 bottom-0 z-20 bg-slate-950/35 backdrop-blur-[2px] lg:hidden transition-opacity duration-300 ${
          open ? 'opacity-100' : 'opacity-0 pointer-events-none'
        }`}
      />
      <aside
        aria-hidden={!open}
        className={`fixed top-14 bottom-0 left-0 z-30 lg:static lg:z-auto shrink-0 border-r border-[var(--line)] bg-[var(--shell)] backdrop-blur-2xl overflow-hidden transition-[width,opacity,transform,border-color] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${
          open
            ? 'w-[228px] opacity-100 translate-x-0'
            : 'w-[228px] -translate-x-full opacity-0 pointer-events-none lg:w-0 lg:translate-x-0 lg:border-r-transparent'
        }`}
      >
        <div className="w-[228px] h-full overflow-y-auto p-3">
          <nav aria-label="Navigasi utama" className="space-y-5">
            {renderGroup('Operasi', OPS_ITEMS)}
            <div className="border-t border-[var(--line)]" />
            {renderGroup('Intelijen & Sistem', SYS_ITEMS)}
          </nav>
        </div>
      </aside>
    </>
  );
}
