import { Moon, Search, ShieldCheck, Sun } from 'lucide-react';

export type ThemeMode = 'light' | 'dark';
export type WorkspaceKey = 'asoc' | 'soc';

interface TopbarProps {
  theme: ThemeMode;
  onToggleTheme: () => void;
  workspace: WorkspaceKey;
  onSwitchWorkspace: (ws: WorkspaceKey) => void;
  sandboxMode: boolean;
  backendHealthy: boolean;
}

export function Topbar({
  theme,
  onToggleTheme,
  workspace,
  onSwitchWorkspace,
  sandboxMode,
  backendHealthy,
}: TopbarProps) {
  return (
    <header className="sticky top-0 z-30 h-14 px-4 lg:px-6 border-b border-[var(--line)] bg-[var(--topbar-bg)] backdrop-blur-md flex items-center justify-between gap-3">
      <div className="flex items-center gap-3">
        <div className="w-8 h-8 rounded-lg bg-[var(--ws-accent-soft)] border border-[var(--ws-accent-line)] flex items-center justify-center text-[var(--ws-accent-text)]">
          <ShieldCheck className="w-4 h-4" />
        </div>
        <div className="flex items-baseline gap-2">
          <span className="text-base font-bold tracking-tight text-[var(--text)]">Diptera</span>
          <span className="text-xs font-mono-tabular px-2 py-0.5 rounded-full bg-[var(--ws-accent-soft)] text-[var(--ws-accent-text)] border border-[var(--ws-accent-line)]">
            v3 Go
          </span>
        </div>
        {sandboxMode && (
          <span className="hidden sm:inline-flex items-center gap-1.5 text-xs font-semibold px-2.5 py-0.5 rounded-full bg-[var(--amber-bg)] text-[var(--amber)] border border-[var(--amber-line)]">
            Sandbox Dry-Run
          </span>
        )}
      </div>

      <div className="flex items-center gap-2.5">
        <button
          type="button"
          title="Pencarian cepat (Ctrl+K — hadir di Fase 5)"
          className="hidden md:inline-flex items-center gap-2 px-3 py-1.5 rounded-lg border border-[var(--line)] bg-[var(--surface)] hover:bg-[var(--surface-hover)] text-xs text-[var(--muted)] transition-colors"
        >
          <Search className="w-3.5 h-3.5" />
          <span>Cari IP / Case...</span>
          <kbd className="font-mono-tabular text-[10px] px-1.5 py-0.5 rounded bg-[var(--control)] text-[var(--text-2)]">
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
          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-[var(--line)] bg-[var(--surface)] hover:bg-[var(--surface-hover)] text-xs font-medium text-[var(--text-2)] transition-colors"
        >
          {theme === 'light' ? <Moon className="w-3.5 h-3.5" /> : <Sun className="w-3.5 h-3.5" />}
          <span className="hidden sm:inline">{theme === 'light' ? 'Dark' : 'Light'}</span>
        </button>

        <span
          className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-mono-tabular border ${
            backendHealthy
              ? 'bg-[var(--green-bg)] text-[var(--green)] border-[var(--green-line)]'
              : 'bg-[var(--rose-bg)] text-[var(--rose)] border-[var(--rose-line)]'
          }`}
        >
          <span
            className={`w-1.5 h-1.5 rounded-full ${
              backendHealthy ? 'bg-[var(--green)]' : 'bg-[var(--rose)]'
            }`}
          />
          {backendHealthy ? 'Go API OK' : 'Offline'}
        </span>
      </div>
    </header>
  );
}
