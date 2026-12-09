import { useQuery } from '@tanstack/react-query';
import { Cpu, Database, Layers, Server } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Sidebar, type NavKey } from './components/layout/Sidebar';
import { Topbar, type ThemeMode, type WorkspaceKey } from './components/layout/Topbar';
import { fetchHealthz, fetchMeta } from './lib/api';

const THEME_STORAGE_KEY = 'diptera.theme.v1';

function readInitialTheme(): ThemeMode {
  try {
    return localStorage.getItem(THEME_STORAGE_KEY) === 'dark' ? 'dark' : 'light';
  } catch {
    return 'light';
  }
}

export function App() {
  const [theme, setTheme] = useState<ThemeMode>(readInitialTheme);
  const [workspace, setWorkspace] = useState<WorkspaceKey>('asoc');
  const [activeNav, setActiveNav] = useState<NavKey>('queue');

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // ignore storage errors
    }
  }, [theme]);

  useEffect(() => {
    document.documentElement.dataset.workspace = workspace;
  }, [workspace]);

  const healthQuery = useQuery({
    queryKey: ['healthz'],
    queryFn: fetchHealthz,
    refetchInterval: 15000,
  });

  const metaQuery = useQuery({
    queryKey: ['v3-meta'],
    queryFn: fetchMeta,
  });

  const health = healthQuery.data;
  const meta = metaQuery.data;

  return (
    <div className="min-h-screen flex flex-col bg-[var(--bg)] text-[var(--text)]">
      <Topbar
        theme={theme}
        onToggleTheme={() => setTheme((prev) => (prev === 'light' ? 'dark' : 'light'))}
        workspace={workspace}
        onSwitchWorkspace={setWorkspace}
        sandboxMode={meta?.sandboxMode ?? health?.sandboxMode ?? true}
        backendHealthy={Boolean(health?.ok)}
      />

      <div className="flex-1 flex flex-col lg:flex-row">
        <Sidebar activeNav={activeNav} onSelectNav={setActiveNav} />

        <main className="flex-1 p-5 lg:p-6">
          <div className="max-w-6xl mx-auto space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h1 className="text-xl font-bold tracking-tight text-[var(--text)]">
                  Diptera v3 Standalone — Fondasi Fase 0
                </h1>
                <p className="text-sm text-[var(--muted)] mt-0.5">
                  Glacier Sky Craft v3 · Unified Go Engine · Branch{' '}
                  <code className="font-mono-tabular text-[var(--ws-accent-text)]">v3-go-standalone</code>
                </p>
              </div>
              <span className="font-mono-tabular text-xs px-3 py-1 rounded-full bg-[var(--surface)] border border-[var(--line)] text-[var(--text-2)]">
                View aktif: {activeNav}
              </span>
            </div>

            {/* KPI Status Grid */}
            <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
              <div className="rounded-xl bg-[var(--surface)] border border-[var(--line)] p-4 shadow-[var(--shadow)] space-y-1">
                <div className="flex items-center justify-between text-xs text-[var(--muted)]">
                  <span>Backend Go &amp; DB</span>
                  <Database className="w-4 h-4 text-[var(--ws-accent-text)]" />
                </div>
                <div className="text-lg font-bold font-mono-tabular text-[var(--text)]">
                  {health?.db ?? 'loading...'}
                </div>
                <div className="text-xs text-[var(--muted)]">PostgreSQL 16 + migrasi v2/v3</div>
              </div>

              <div className="rounded-xl bg-[var(--surface)] border border-[var(--line)] p-4 shadow-[var(--shadow)] space-y-1">
                <div className="flex items-center justify-between text-xs text-[var(--muted)]">
                  <span>GPU Terdaftar</span>
                  <Cpu className="w-4 h-4 text-[var(--ws-accent-text)]" />
                </div>
                <div className="text-lg font-bold font-mono-tabular text-[var(--text)]">
                  {meta?.gpuHosts.length ?? 0} Hosts
                </div>
                <div className="text-xs text-[var(--muted)]">A30 (.10) &amp; GTX (.178)</div>
              </div>

              <div className="rounded-xl bg-[var(--surface)] border border-[var(--line)] p-4 shadow-[var(--shadow)] space-y-1">
                <div className="flex items-center justify-between text-xs text-[var(--muted)]">
                  <span>Workspace Profiles</span>
                  <Layers className="w-4 h-4 text-[var(--ws-accent-text)]" />
                </div>
                <div className="text-lg font-bold font-mono-tabular text-[var(--text)]">
                  {meta?.workspaces.length ?? 0} Aktif
                </div>
                <div className="text-xs text-[var(--muted)]">ASOC &amp; SOC Unified Engine</div>
              </div>

              <div className="rounded-xl bg-[var(--surface)] border border-[var(--line)] p-4 shadow-[var(--shadow)] space-y-1">
                <div className="flex items-center justify-between text-xs text-[var(--muted)]">
                  <span>Versi Engine</span>
                  <Server className="w-4 h-4 text-[var(--ws-accent-text)]" />
                </div>
                <div className="text-lg font-bold font-mono-tabular text-[var(--text)]">
                  {meta?.version ?? '3.0.0'}
                </div>
                <div className="text-xs text-[var(--muted)]">Zero n8n runtime</div>
              </div>
            </div>

            {/* Seeded GPU & Workspace Summary */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <section className="rounded-xl bg-[var(--surface)] border border-[var(--line)] p-4 shadow-[var(--shadow)] space-y-3">
                <h2 className="text-sm font-bold text-[var(--text)]">Registri GPU Ollama (Seeded)</h2>
                <div className="divide-y divide-[var(--line)]">
                  {(meta?.gpuHosts ?? []).map((g) => (
                    <div key={g.id} className="py-2.5 flex items-center justify-between gap-2 text-xs">
                      <div>
                        <div className="font-semibold text-[var(--text)]">{g.name}</div>
                        <div className="font-mono-tabular text-[var(--muted)]">{g.baseUrl}</div>
                      </div>
                      <span className="font-mono-tabular px-2 py-0.5 rounded-full bg-[var(--ws-accent-soft)] text-[var(--ws-accent-text)] border border-[var(--ws-accent-line)]">
                        Slot: {g.concurrencyLimit}
                      </span>
                    </div>
                  ))}
                </div>
              </section>

              <section className="rounded-xl bg-[var(--surface)] border border-[var(--line)] p-4 shadow-[var(--shadow)] space-y-3">
                <h2 className="text-sm font-bold text-[var(--text)]">Profil Workspace &amp; Integrasi</h2>
                <div className="divide-y divide-[var(--line)]">
                  {(meta?.workspaces ?? []).map((ws) => (
                    <div key={ws.workspace} className="py-2.5 flex items-center justify-between gap-2 text-xs">
                      <div>
                        <div className="font-semibold text-[var(--text)]">{ws.displayName}</div>
                        <div className="font-mono-tabular text-[var(--muted)]">
                          Mode: {ws.caseIdMode} · Repeating: {ws.hasRepeating ? 'Ya' : 'Tidak'}
                        </div>
                      </div>
                      <span className="font-mono-tabular px-2 py-0.5 rounded-full bg-[var(--control)] text-[var(--text-2)]">
                        {ws.tenantCount} Tenants
                      </span>
                    </div>
                  ))}
                </div>
                {meta && (
                  <div className="pt-2 border-t border-[var(--line)] text-xs font-mono-tabular text-[var(--muted)] space-y-1">
                    <div>IP-Intel: {meta.ipIntelUrl}</div>
                    <div>Neuropetra: {meta.neuropetraBaseUrl}</div>
                  </div>
                )}
              </section>
            </div>
          </div>
        </main>
      </div>
    </div>
  );
}

export default App;
