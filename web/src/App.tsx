import { useQuery, useQueryClient } from '@tanstack/react-query';
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { AccountModal } from './components/auth/AccountModal';
import { LoginView } from './components/auth/LoginView';
import { ActorQuickDrawer } from './components/drawers/ActorQuickDrawer';
import { RunInspectorDrawer } from './components/drawers/RunInspectorDrawer';
import { CommandPalette } from './components/layout/CommandPalette';
import { RejectionBanner } from './components/layout/RejectionBanner';
import { Sidebar, type NavKey } from './components/layout/Sidebar';
import { Topbar, type ThemeMode, type WorkspaceKey } from './components/layout/Topbar';
import { GlacierSnowCanvas } from './components/ui/GlacierSnowCanvas';
import { ErrorBoundary, ToastStack, type ToastItem } from './components/ui/Primitives';
import {
  fetchHealthz,
  fetchMeta,
  getAuthMe,
  listApprovals,
  listQueue,
  listRejections,
  logout,
} from './lib/api';
import { createEmptyDraft, loadDrafts, saveDrafts } from './lib/draftsDb';
import { useAppRouter } from './lib/router';
import { useDipteraSSE, type SSEApprovalNotification, type SSEConsoleLogEvent } from './lib/sse';

const QueueView = lazy(() => import('./views/QueueView').then((m) => ({ default: m.QueueView })));
const HistoryView = lazy(() => import('./views/HistoryView').then((m) => ({ default: m.HistoryView })));
const ApprovalView = lazy(() => import('./views/ApprovalView').then((m) => ({ default: m.ApprovalView })));
const StatsView = lazy(() => import('./views/StatsView').then((m) => ({ default: m.StatsView })));
const WazuhHitView = lazy(() => import('./views/WazuhHitView').then((m) => ({ default: m.WazuhHitView })));
const ActorSearchView = lazy(() => import('./views/ActorSearchView').then((m) => ({ default: m.ActorSearchView })));
const StudioView = lazy(() => import('./views/StudioView').then((m) => ({ default: m.StudioView })));
const TroubleshootingView = lazy(() => import('./views/TroubleshootingView').then((m) => ({ default: m.TroubleshootingView })));
const SettingsView = lazy(() => import('./views/SettingsView').then((m) => ({ default: m.SettingsView })));

const THEME_STORAGE_KEY = 'diptera.theme.v1';
const SIDEBAR_STORAGE_KEY = 'diptera.sidebar.open.v1';

function readInitialTheme(): ThemeMode {
  try {
    return localStorage.getItem(THEME_STORAGE_KEY) === 'dark' ? 'dark' : 'light';
  } catch {
    return 'light';
  }
}

function readInitialSidebar(): boolean {
  try {
    const raw = localStorage.getItem(SIDEBAR_STORAGE_KEY);
    return raw === null ? true : raw === 'true';
  } catch {
    return true;
  }
}

export function App() {
  const qc = useQueryClient();
  const { route, navigate } = useAppRouter();
  const [theme, setTheme] = useState<ThemeMode>(readInitialTheme);
  const [sidebarOpen, setSidebarOpen] = useState<boolean>(readInitialSidebar);
  const [workspace, setWorkspace] = useState<WorkspaceKey>('asoc');
  const activeNav: NavKey = route.nav;
  const setActiveNav = useCallback(
    (key: NavKey) => {
      navigate(key);
    },
    [navigate],
  );
  const [quickSearchOpen, setQuickSearchOpen] = useState(false);
  const [accountModalOpen, setAccountModalOpen] = useState(false);
  const [inspectRunId, setInspectRunId] = useState<string | null>(null);
  const [inspectIP, setInspectIP] = useState<string | null>(null);
  const [actorInitialQuery, setActorInitialQuery] = useState<string>(() => route.query ?? '');
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [liveConsoleEntries, setLiveConsoleEntries] = useState<SSEConsoleLogEvent[]>([]);
  const seenNotifRef = useRef<Map<string, number>>(new Map());

  useEffect(() => {
    if (route.nav === 'actors' && route.query !== undefined) {
      setActorInitialQuery(route.query);
    }
  }, [route.nav, route.query]);

  const pushToast = useCallback(
    (
      tone: ToastItem['tone'],
      text: string,
      opts?: { title?: string; actionLabel?: string; onAction?: () => void; durationMs?: number },
    ) => {
      const id = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      setToasts((prev) => [
        ...prev.slice(-3),
        { id, tone, text, title: opts?.title, actionLabel: opts?.actionLabel, onAction: opts?.onAction },
      ]);
      window.setTimeout(() => {
        setToasts((prev) => prev.filter((x) => x.id !== id));
      }, opts?.durationMs ?? 5500);
    },
    [],
  );

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // ignore
    }
  }, [theme]);

  useEffect(() => {
    try {
      localStorage.setItem(SIDEBAR_STORAGE_KEY, String(sidebarOpen));
    } catch {
      // ignore
    }
  }, [sidebarOpen]);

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
    queryKey: ['queue', workspace],
    queryFn: () => listQueue(workspace),
    enabled: isAuthenticated,
    refetchInterval: 12000,
  });

  const approvalsQ = useQuery({
    queryKey: ['approvals', workspace, 'pending'],
    queryFn: () => listApprovals({ workspace, status: 'pending' }),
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

  const handleApprovalEvent = useCallback(
    (ev: SSEApprovalNotification) => {
      const dedupKey = `${ev.eventType}:${ev.approvalId || ev.runId || ''}:${ev.decision || ''}`;
      const now = Date.now();
      const prevAt = seenNotifRef.current.get(dedupKey);
      if (prevAt && now - prevAt < 4000) return;
      seenNotifRef.current.set(dedupKey, now);

      const wsTarget = ev.workspace === 'soc' ? 'soc' : ev.workspace === 'asoc' ? 'asoc' : undefined;
      const openApproval = ev.approvalId
        ? () => {
            if (wsTarget) setWorkspace(wsTarget);
            navigate('approvals', { approvalId: ev.approvalId });
          }
        : undefined;

      const caseLabel = `${ev.irisCaseId ? `#${ev.irisCaseId} - ` : ''}${ev.caseName || ev.tenant || ev.approvalId || 'Case'}`;

      if (ev.eventType === 'approval.created') {
        pushToast('success', 'Otomatis dihapus dari daftar Antrian karena sudah masuk Approval.', {
          title: `Case selesai & masuk Approval (${ev.tenant || (ev.workspace || 'SOC').toUpperCase()})`,
          actionLabel: openApproval ? 'Buka Approval' : undefined,
          onAction: openApproval,
          durationMs: 7500,
        });
        return;
      }

      if (ev.decision === 'approved') {
        pushToast('success', `${caseLabel} — delivery post-approval dilanjutkan.`, {
          title: 'Approval disetujui',
          durationMs: 6500,
        });
      } else if (ev.decision === 'cancelled') {
        pushToast('info', `${caseLabel} — dihentikan di Approval (DFIR-IRIS dipertahankan).`, {
          title: 'Case dibatalkan',
          durationMs: 6500,
        });
      } else if (ev.decision === 'rejected') {
        pushToast('error', `${caseLabel} — ${ev.reason || 'Perlu perbaikan'}`, {
          title: 'Approval ditolak',
          actionLabel: openApproval ? 'Buka Approval' : undefined,
          onAction: openApproval,
          durationMs: 7500,
        });
      }
    },
    [navigate, pushToast],
  );

  useDipteraSSE(isAuthenticated, handleConsoleEvent, handleApprovalEvent);

  const handleRepeatFromMeta = useCallback(
    async (meta: { workspace?: string; tenant?: string; ticketNumber?: string; irisCaseId?: string }) => {
      const targetWs: WorkspaceKey = meta.workspace === 'soc' ? 'soc' : 'asoc';
      const { drafts: existing } = await loadDrafts();
      const card = createEmptyDraft(targetWs, meta.tenant ?? '');
      card.mode = targetWs === 'asoc' ? 'repeating' : 'reporting';
      card.ticketNumber = (meta.ticketNumber ?? '').trim();
      card.ticketAuto = !card.ticketNumber;
      card.autoNumber = !card.ticketNumber;
      card.irisCaseId = (meta.irisCaseId ?? '').trim();
      card.caseIdAuto = false;
      card.forceManualCaseId = Boolean(card.irisCaseId);
      await saveDrafts([card, ...existing]);

      setWorkspace(targetWs);
      setActiveNav('queue');
      window.dispatchEvent(new CustomEvent('diptera:drafts-updated', { detail: { draftId: card.id, mode: card.mode } }));
      pushToast(
        'success',
        `${targetWs === 'asoc' ? 'Draft Repeating' : 'Draft Duplikat'} disiapkan (${card.tenant || targetWs.toUpperCase()}${card.irisCaseId ? ` · IRIS #${card.irisCaseId}` : ''}) — silakan tempel raw log`,
      );
    },
    [pushToast, setActiveNav],
  );

  const handleLogout = async () => {
    await logout();
    qc.clear();
    void qc.invalidateQueries({ queryKey: ['auth-me'] });
  };

  if (authQ.isLoading) {
    return (
      <>
        <GlacierSnowCanvas />
        <div className="min-h-screen bg-transparent flex items-center justify-center text-xs font-mono-tabular text-[var(--muted)]">
          Memuat sesi Diptera...
        </div>
      </>
    );
  }

  if (!user) {
    return (
      <>
        <GlacierSnowCanvas />
        <LoginView
          onSuccess={() => {
            void qc.invalidateQueries({ queryKey: ['auth-me'] });
          }}
        />
      </>
    );
  }

  const isAdmin = user.role === 'admin';
  const sandboxMode = metaQ.data?.sandboxMode ?? healthQ.data?.sandboxMode ?? false;
  const workspaceIrisBaseUrl =
    workspace === 'soc' ? metaQ.data?.socIrisBaseUrl || metaQ.data?.irisBaseUrl : metaQ.data?.irisBaseUrl;
  const activeQueueCount = (queueQ.data?.items ?? []).filter((r) => ['queued', 'running', 'delivering'].includes(r.status)).length;
  const pendingApprovalCount = approvalsQ.data?.counts.pending ?? 0;

  return (
    <>
      <GlacierSnowCanvas />
      <div className="min-h-screen flex flex-col bg-transparent text-[var(--text)]">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:px-3 focus:py-2 focus:rounded-lg focus:bg-[var(--primary-bg)] focus:text-[var(--primary-ink)] focus:text-xs focus:font-semibold"
      >
        Loncat ke konten utama
      </a>

      <Topbar
        theme={theme}
        onToggleTheme={() => setTheme((prev) => (prev === 'light' ? 'dark' : 'light'))}
        workspace={workspace}
        onSwitchWorkspace={setWorkspace}
        sandboxMode={sandboxMode}
        sidebarOpen={sidebarOpen}
        onToggleSidebar={() => setSidebarOpen((v) => !v)}
        user={user}
        onOpenAccount={() => setAccountModalOpen(true)}
        onOpenQuickSearch={() => setQuickSearchOpen(true)}
        onLogout={() => void handleLogout()}
      />

      <div className="flex-1 flex flex-col lg:flex-row">
        <Sidebar
          open={sidebarOpen}
          onCloseMobile={() => setSidebarOpen(false)}
          activeNav={activeNav}
          onSelectNav={(k) => {
            setActiveNav(k);
            if (window.innerWidth < 1024) setSidebarOpen(false);
          }}
          isAdmin={isAdmin}
          queueCount={activeQueueCount}
          pendingApprovalCount={pendingApprovalCount}
        />

        <main id="main-content" tabIndex={-1} className="flex-1 p-4 sm:p-5 lg:p-6 min-w-0 focus:outline-none">
          <div className="max-w-[1380px] mx-auto">
            <ErrorBoundary>
              <Suspense
                fallback={
                  <div className="py-12 text-center text-xs font-mono-tabular text-[var(--muted)]">
                    Memuat halaman...
                  </div>
                }
              >
                {activeNav === 'queue' && (
                  <QueueView
                    workspace={workspace}
                    isAdmin={isAdmin}
                    sandboxMode={sandboxMode}
                    onInspectRun={setInspectRunId}
                    onInspectIP={setInspectIP}
                    onToast={pushToast}
                  />
                )}
                {activeNav === 'history' && (
                  <HistoryView
                    workspace={workspace}
                    irisBaseUrl={workspaceIrisBaseUrl}
                    onInspectRun={setInspectRunId}
                    onInspectIP={setInspectIP}
                    onRepeatCase={(meta) => void handleRepeatFromMeta(meta)}
                    onToast={pushToast}
                  />
                )}
                {activeNav === 'approvals' && (
                  <ApprovalView
                    workspace={workspace}
                    irisBaseUrl={workspaceIrisBaseUrl}
                    currentUserId={user.id}
                    initialApprovalId={route.approvalId}
                    onSelectApprovalId={(id) =>
                      navigate('approvals', { approvalId: id ?? undefined, replace: true })
                    }
                    onInspectIP={setInspectIP}
                    onRepeatCase={(meta) => void handleRepeatFromMeta(meta)}
                    onToast={pushToast}
                  />
                )}
                {activeNav === 'stats' && <StatsView workspace={workspace} />}
                {activeNav === 'wazuh' && (
                  <WazuhHitView
                    onNavigateSettings={isAdmin ? () => navigate('settings', { tab: 'wazuh' }) : undefined}
                    onToast={pushToast}
                  />
                )}
                {activeNav === 'actors' && (
                  <ActorSearchView
                    initialQuery={actorInitialQuery}
                    isAdmin={isAdmin}
                    onInspectRun={setInspectRunId}
                    onToast={pushToast}
                  />
                )}
                {activeNav === 'studio' && isAdmin && <StudioView onToast={pushToast} />}
                {activeNav === 'console' && (
                  <TroubleshootingView
                    isAdmin={isAdmin}
                    activeTab={route.tab}
                    onChangeTab={(t) => navigate('console', { tab: t })}
                    liveConsoleEntries={liveConsoleEntries}
                    onInspectRun={setInspectRunId}
                    onToast={pushToast}
                  />
                )}
                {activeNav === 'settings' && isAdmin && (
                  <SettingsView
                    currentUserId={user.id}
                    sandboxMode={sandboxMode}
                    activeTab={route.tab}
                    onChangeTab={(t) => navigate('settings', { tab: t })}
                    onToast={pushToast}
                  />
                )}
              </Suspense>
            </ErrorBoundary>
          </div>
        </main>
      </div>

      <AccountModal
        open={accountModalOpen}
        onClose={() => setAccountModalOpen(false)}
        user={user}
        onUserRefreshed={() => void qc.invalidateQueries({ queryKey: ['auth-me'] })}
        onToast={pushToast}
      />

      <CommandPalette
        open={quickSearchOpen}
        onClose={() => setQuickSearchOpen(false)}
        isAdmin={isAdmin}
        onNavigate={setActiveNav}
        onLookupActor={(q) => {
          setActorInitialQuery(q);
          navigate('actors', { query: q });
        }}
      />

      <ActorQuickDrawer ipQuery={inspectIP} onClose={() => setInspectIP(null)} />
      <RunInspectorDrawer runId={inspectRunId} onClose={() => setInspectRunId(null)} onToast={pushToast} />
      <div className="fixed bottom-4 right-4 z-50 w-[390px] max-w-[calc(100vw-2rem)] flex flex-col gap-2.5 pointer-events-none">
        <RejectionBanner
          items={rejectionsQ.data?.items ?? []}
          onOpenApproval={(approvalId, ws) => {
            if (ws === 'asoc' || ws === 'soc') setWorkspace(ws);
            navigate('approvals', { approvalId });
          }}
          onToast={pushToast}
        />
        <ToastStack
          embedded
          toasts={toasts}
          onDismiss={(id) => setToasts((prev) => prev.filter((x) => x.id !== id))}
        />
      </div>
    </div>
    </>
  );
}

export default App;
