import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useState } from 'react';
import { LoginView } from './components/auth/LoginView';
import { ActorQuickDrawer } from './components/drawers/ActorQuickDrawer';
import { RunInspectorDrawer } from './components/drawers/RunInspectorDrawer';
import { CommandPalette } from './components/layout/CommandPalette';
import { RejectionBanner } from './components/layout/RejectionBanner';
import { Sidebar, type NavKey } from './components/layout/Sidebar';
import { Topbar, type ThemeMode, type WorkspaceKey } from './components/layout/Topbar';
import { ToastStack, type ToastItem } from './components/ui/Primitives';
import {
  fetchHealthz,
  fetchMeta,
  getAuthMe,
  listApprovals,
  listQueue,
  listRejections,
  logout,
} from './lib/api';
import { useDipteraSSE, type SSEConsoleLogEvent } from './lib/sse';
import { ActorSearchView } from './views/ActorSearchView';
import { ApprovalView } from './views/ApprovalView';
import { HistoryView } from './views/HistoryView';
import { QueueView } from './views/QueueView';
import { SettingsView } from './views/SettingsView';
import { StatsView } from './views/StatsView';
import { StudioView } from './views/StudioView';
import { TroubleshootingView } from './views/TroubleshootingView';
import { UsersView } from './views/UsersView';
import { WazuhHitView } from './views/WazuhHitView';

const THEME_STORAGE_KEY = 'diptera.theme.v1';

function readInitialTheme(): ThemeMode {
  try {
    return localStorage.getItem(THEME_STORAGE_KEY) === 'dark' ? 'dark' : 'light';
  } catch {
    return 'light';
  }
}

export function App() {
  const qc = useQueryClient();
  const [theme, setTheme] = useState<ThemeMode>(readInitialTheme);
  const [workspace, setWorkspace] = useState<WorkspaceKey>('asoc');
  const [activeNav, setActiveNav] = useState<NavKey>('queue');
  const [quickSearchOpen, setQuickSearchOpen] = useState(false);
  const [inspectRunId, setInspectRunId] = useState<string | null>(null);
  const [inspectIP, setInspectIP] = useState<string | null>(null);
  const [actorInitialQuery, setActorInitialQuery] = useState<string>('');
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [liveConsoleEntries, setLiveConsoleEntries] = useState<SSEConsoleLogEvent[]>([]);

  const pushToast = useCallback((tone: ToastItem['tone'], text: string) => {
    const id = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    setToasts((prev) => [...prev.slice(-3), { id, tone, text }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((x) => x.id !== id));
    }, 4500);
  }, []);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // ignore
    }
  }, [theme]);

  useEffect(() => {
    document.documentElement.dataset.workspace = workspace;
  }, [workspace]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setQuickSearchOpen((v) => !v);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const authQ = useQuery({
    queryKey: ['auth-me'],
    queryFn: getAuthMe,
    retry: false,
  });

  const user = authQ.data?.user;
  const isAuthenticated = Boolean(user);

  const healthQ = useQuery({
    queryKey: ['healthz'],
    queryFn: fetchHealthz,
    refetchInterval: 15000,
  });

  const metaQ = useQuery({
    queryKey: ['v3-meta'],
    queryFn: fetchMeta,
  });

  const queueQ = useQuery({
    queryKey: ['queue', 'all'],
    queryFn: () => listQueue('all'),
    enabled: isAuthenticated,
    refetchInterval: 12000,
  });

  const approvalsQ = useQuery({
    queryKey: ['approvals', 'all', 'pending'],
    queryFn: () => listApprovals({ workspace: 'all', status: 'pending' }),
    enabled: isAuthenticated,
    refetchInterval: 12000,
  });

  const rejectionsQ = useQuery({
    queryKey: ['rejections', 'open'],
    queryFn: () => listRejections('open'),
    enabled: isAuthenticated,
    refetchInterval: 15000,
  });

  const handleConsoleEvent = useCallback((entry: SSEConsoleLogEvent) => {
    setLiveConsoleEntries((prev) => [entry, ...prev].slice(0, 100));
  }, []);

  const { connected: sseConnected } = useDipteraSSE(isAuthenticated, handleConsoleEvent);

  const handleLogout = async () => {
    await logout();
    qc.clear();
    void qc.invalidateQueries({ queryKey: ['auth-me'] });
  };

  if (authQ.isLoading) {
    return (
      <div className="min-h-screen bg-[var(--bg)] flex items-center justify-center text-xs font-mono-tabular text-[var(--muted)]">
        Memuat sesi Diptera v3...
      </div>
    );
  }

  if (!user) {
    return (
      <LoginView
        onSuccess={() => {
          void qc.invalidateQueries({ queryKey: ['auth-me'] });
        }}
      />
    );
  }

  const isAdmin = user.role === 'admin';
  const activeQueueCount = (queueQ.data?.items ?? []).filter((r) => ['queued', 'running', 'delivering'].includes(r.status)).length;
  const pendingApprovalCount = approvalsQ.data?.counts.pending ?? 0;

  return (
    <div className="min-h-screen flex flex-col bg-[var(--bg)] text-[var(--text)]">
      <Topbar
        theme={theme}
        onToggleTheme={() => setTheme((prev) => (prev === 'light' ? 'dark' : 'light'))}
        workspace={workspace}
        onSwitchWorkspace={setWorkspace}
        sandboxMode={metaQ.data?.sandboxMode ?? healthQ.data?.sandboxMode ?? true}
        backendHealthy={Boolean(healthQ.data?.ok)}
        sseConnected={sseConnected}
        user={user}
        onOpenQuickSearch={() => setQuickSearchOpen(true)}
        onLogout={() => void handleLogout()}
      />

      <RejectionBanner items={rejectionsQ.data?.items ?? []} onToast={pushToast} />

      <div className="flex-1 flex flex-col lg:flex-row">
        <Sidebar
          activeNav={activeNav}
          onSelectNav={setActiveNav}
          isAdmin={isAdmin}
          queueCount={activeQueueCount}
          pendingApprovalCount={pendingApprovalCount}
        />

        <main className="flex-1 p-4 sm:p-5 lg:p-6 min-w-0">
          <div className="max-w-7xl mx-auto">
            {activeNav === 'queue' && (
              <QueueView
                workspace={workspace}
                isAdmin={isAdmin}
                sandboxMode={metaQ.data?.sandboxMode ?? healthQ.data?.sandboxMode ?? true}
                onInspectRun={setInspectRunId}
                onInspectIP={setInspectIP}
                onToast={pushToast}
              />
            )}
            {activeNav === 'history' && (
              <HistoryView
                workspace={workspace}
                onInspectRun={setInspectRunId}
                onInspectIP={setInspectIP}
                onToast={pushToast}
              />
            )}
            {activeNav === 'approvals' && (
              <ApprovalView workspace={workspace} onInspectIP={setInspectIP} onToast={pushToast} />
            )}
            {activeNav === 'actors' && (
              <ActorSearchView initialQuery={actorInitialQuery} isAdmin={isAdmin} onToast={pushToast} />
            )}
            {activeNav === 'stats' && <StatsView workspace={workspace} />}
            {activeNav === 'wazuh' && <WazuhHitView onToast={pushToast} />}
            {activeNav === 'studio' && isAdmin && <StudioView onToast={pushToast} />}
            {activeNav === 'console' && (
              <TroubleshootingView
                isAdmin={isAdmin}
                liveConsoleEntries={liveConsoleEntries}
                onInspectRun={setInspectRunId}
                onToast={pushToast}
              />
            )}
            {activeNav === 'settings' && (
              <SettingsView
                user={user}
                sandboxMode={metaQ.data?.sandboxMode ?? true}
                onUserRefreshed={() => void qc.invalidateQueries({ queryKey: ['auth-me'] })}
                onToast={pushToast}
              />
            )}
            {activeNav === 'users' && isAdmin && <UsersView currentUserId={user.id} onToast={pushToast} />}
          </div>
        </main>
      </div>

      <CommandPalette
        open={quickSearchOpen}
        onClose={() => setQuickSearchOpen(false)}
        isAdmin={isAdmin}
        onNavigate={setActiveNav}
        onLookupActor={(q) => {
          setActorInitialQuery(q);
          setActiveNav('actors');
        }}
      />

      <ActorQuickDrawer ipQuery={inspectIP} onClose={() => setInspectIP(null)} />
      <RunInspectorDrawer runId={inspectRunId} onClose={() => setInspectRunId(null)} onToast={pushToast} />
      <ToastStack toasts={toasts} onDismiss={(id) => setToasts((prev) => prev.filter((x) => x.id !== id))} />
    </div>
  );
}

export default App;
