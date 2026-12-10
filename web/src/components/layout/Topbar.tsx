import { LogOut, Moon, PanelLeftClose, PanelLeftOpen, Search, ShieldCheck, Sun } from 'lucide-react';
import { avatarUrlForUser, type AuthUser } from '../../lib/api';
import { UserAvatar } from '../ui/Primitives';

export type ThemeMode = 'light' | 'dark';
export type WorkspaceKey = 'asoc' | 'soc';

interface TopbarProps {
  theme: ThemeMode;
  onToggleTheme: () => void;
  workspace: WorkspaceKey;
  onSwitchWorkspace: (ws: WorkspaceKey) => void;
  sandboxMode: boolean;
  sidebarOpen: boolean;
  onToggleSidebar: () => void;
  user: AuthUser;
  onOpenAccount: () => void;
  onOpenQuickSearch: () => void;
  onLogout: () => void;
}

export function Topbar({
  theme,
  onToggleTheme,
  workspace,
  onSwitchWorkspace,
  sandboxMode,
  sidebarOpen,
  onToggleSidebar,
  user,
  onOpenAccount,
  onOpenQuickSearch,
  onLogout,
}: TopbarProps) {
  return (
    <header className="sticky top-0 z-30 h-14 px-4 lg:px-5 border-b border-[var(--line)] bg-[var(--topbar-bg)] backdrop-blur-md flex items-center justify-between gap-3">
      <div className="flex items-center gap-3 min-w-0">
        <button
          type="button"
          onClick={onToggleSidebar}
          aria-label={sidebarOpen ? 'Tutup Sidebar' : 'Buka Sidebar'}
          title={sidebarOpen ? 'Tutup Sidebar' : 'Buka Sidebar'}
          className="inline-flex items-center gap-2.5 px-2 py-1.5 -ml-2 rounded-lg hover:bg-[var(--surface-hover)] transition-colors group"
        >
          <span className="w-8 h-8 rounded-lg bg-[var(--primary-bg)] text-[var(--primary-ink)] flex items-center justify-center shrink-0">
            <ShieldCheck className="w-4 h-4" />
          </span>
          <span className="text-base font-bold tracking-tight text-[var(--text)] font-display">Diptera</span>
          {sidebarOpen ? (
            <PanelLeftClose className="w-3.5 h-3.5 text-[var(--muted)] opacity-70 group-hover:opacity-100" />
          ) : (
            <PanelLeftOpen className="w-3.5 h-3.5 text-[var(--ws-accent-text)]" />
          )}
        </button>

        {sandboxMode && (
          <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-mono-tabular font-semibold bg-[var(--amber-bg)] text-[var(--amber)] border border-[var(--amber-line)]">
            SANDBOX
          </span>
        )}
      </div>

      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={onOpenQuickSearch}
          className="hidden md:inline-flex items-center gap-2 h-[36px] px-3 rounded-lg border border-[var(--line)] bg-[var(--surface)] hover:bg-[var(--surface-hover)] text-xs text-[var(--muted)] transition-colors"
        >
          <Search className="w-3.5 h-3.5" />
          <span>Cari IP / Menu...</span>
          <kbd className="font-mono-tabular text-xs px-1.5 py-0.5 rounded bg-[var(--control)] text-[var(--text-2)]">
            Ctrl+K
          </kbd>
        </button>

        <div
          role="group"
          aria-label="Pilih Workspace"
          className="inline-flex p-0.5 rounded-lg bg-[var(--control)] border border-[var(--line)]"
        >
          {(['asoc', 'soc'] as const).map((ws) => {
            const active = workspace === ws;
            return (
              <button
                key={ws}
                type="button"
                aria-pressed={active}
                onClick={() => onSwitchWorkspace(ws)}
                className={`px-3 py-1 rounded-md text-xs font-semibold transition-colors ${
                  active
                    ? 'bg-[var(--surface)] text-[var(--ws-accent-text)] shadow-xs'
                    : 'text-[var(--muted)] hover:text-[var(--text)]'
                }`}
              >
                {ws.toUpperCase()}
              </button>
            );
          })}
        </div>

        <button
          type="button"
          onClick={onToggleTheme}
          aria-label="Ganti tema tampilan"
          title={theme === 'light' ? 'Mode Gelap' : 'Mode Terang'}
          className="h-[36px] inline-flex items-center gap-1.5 px-2.5 rounded-lg border border-[var(--line)] bg-[var(--surface)] hover:bg-[var(--surface-hover)] text-xs font-medium text-[var(--text-2)] transition-colors"
        >
          {theme === 'light' ? <Moon className="w-3.5 h-3.5" /> : <Sun className="w-3.5 h-3.5" />}
        </button>

        <div className="flex items-center gap-1.5 pl-2 border-l border-[var(--line)]">
          <button
            type="button"
            onClick={onOpenAccount}
            title="Akun Saya (Foto Profil & Password)"
            className="inline-flex items-center gap-2 px-2 py-1 rounded-lg hover:bg-[var(--surface-hover)] transition-colors text-left"
          >
            <UserAvatar displayName={user.displayName} avatarUrl={avatarUrlForUser(user)} size="sm" />
            <div className="hidden lg:block leading-tight">
              <div className="text-xs font-semibold text-[var(--text)]">{user.displayName}</div>
              <div className="text-xs font-mono-tabular uppercase text-[var(--muted)]">{user.role}</div>
            </div>
          </button>
          <button
            type="button"
            onClick={onLogout}
            title="Logout"
            aria-label="Logout"
            className="p-2 rounded-lg border border-[var(--line)] bg-[var(--surface)] hover:bg-[var(--rose-bg)] hover:text-[var(--rose)] hover:border-[var(--rose-line)] text-[var(--text-2)] transition-colors"
          >
            <LogOut className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    </header>
  );
}
