import { useEffect, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { Badge } from '@astryxdesign/core/Badge';
import { Banner } from '@astryxdesign/core/Banner';
import { Card } from '@astryxdesign/core/Card';
import { Heading } from '@astryxdesign/core/Heading';
import { Text } from '@astryxdesign/core/Text';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { Divider } from '@astryxdesign/core/Divider';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { HStack } from '@astryxdesign/core/HStack';
import { VStack } from '@astryxdesign/core/VStack';
import { useApp } from '../context/AppContext';
import { fmtWib, formatCaseIdBadge, irisCaseLink, WORKSPACE_META } from '../lib/api';
import type { ColorSchemeMode, ViewId } from '../types/diptera';

const SIDEBAR_COLLAPSED_KEY = 'diptera.sidebarCollapsed';

interface NavDef {
  id: ViewId;
  domId: string;
  label: string;
  count?: number;
  highlight?: boolean;
}

function NavIconSvg({ name }: { name: ViewId | 'users' | 'panel-left' }) {
  const common = {
    className: 'dip-nav-icon',
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.7,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    'aria-hidden': true as const,
  };
  switch (name) {
    case 'queue':
      return (
        <svg {...common}>
          <polyline points="22 12 16 12 14 15 10 15 8 12 2 12" />
          <path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z" />
        </svg>
      );
    case 'history':
      return (
        <svg {...common}>
          <circle cx="12" cy="12" r="9" />
          <polyline points="12 7 12 12 15.5 14" />
        </svg>
      );
    case 'approvals':
      return (
        <svg {...common}>
          <circle cx="12" cy="12" r="9" />
          <path d="m9 12 2 2 4-4" />
        </svg>
      );
    case 'triage':
      return (
        <svg {...common}>
          <path d="M12 3 4 7v5c0 5 3.5 8.5 8 9 4.5-.5 8-4 8-9V7l-8-4z" />
          <path d="M12 8v4" />
          <path d="M12 16h.01" />
        </svg>
      );
    case 'triage-24h':
      return (
        <svg {...common}>
          <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
          <polyline points="7 10 12 15 17 10" />
          <line x1="12" y1="15" x2="12" y2="3" />
        </svg>
      );
    case 'live-feed':
      return (
        <svg {...common}>
          <polyline points="22 12 18 12 15 20 9 4 6 12 2 12" />
        </svg>
      );
    case 'triage-history':
      return (
        <svg {...common}>
          <path d="M9 5H7a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2" />
          <rect x="9" y="3" width="6" height="4" rx="1" />
          <path d="M9 12h6M9 16h4" />
        </svg>
      );
    case 'triage-exclusions':
      return (
        <svg {...common}>
          <polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3" />
        </svg>
      );
    case 'triage-stats':
      return (
        <svg {...common}>
          <line x1="18" y1="20" x2="18" y2="10" />
          <line x1="12" y1="20" x2="12" y2="4" />
          <line x1="6" y1="20" x2="6" y2="14" />
        </svg>
      );
    case 'settings':
      return (
        <svg {...common}>
          <line x1="4" y1="21" x2="4" y2="14" />
          <line x1="4" y1="10" x2="4" y2="3" />
          <line x1="12" y1="21" x2="12" y2="12" />
          <line x1="12" y1="8" x2="12" y2="3" />
          <line x1="20" y1="21" x2="20" y2="16" />
          <line x1="20" y1="12" x2="20" y2="3" />
          <line x1="1" y1="14" x2="7" y2="14" />
          <line x1="9" y1="8" x2="15" y2="8" />
          <line x1="17" y1="16" x2="23" y2="16" />
        </svg>
      );
    case 'users':
      return (
        <svg {...common}>
          <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
          <circle cx="9" cy="7" r="4" />
          <path d="M22 21v-2a4 4 0 0 0-3-3.87" />
          <path d="M16 3.13a4 4 0 0 1 0 7.75" />
        </svg>
      );
    case 'panel-left':
    default:
      return (
        <svg {...common}>
          <rect x="3" y="3" width="18" height="18" rx="2" />
          <line x1="9" y1="3" x2="9" y2="21" />
        </svg>
      );
  }
}

export function AppShell({ children }: { children: ReactNode }) {
  const {
    authEnabled,
    currentUser,
    analystName,
    logout,
    themeMode,
    setThemeMode,
    activeWorkspace,
    switchWorkspace,
    activeView,
    switchView,
    workspaces,
    approvalCounts,
    openRejections,
    serverOnline,
    triageSnapshot,
    openUserModal,
    apiFetch,
    fetchSharedState,
    toast,
  } = useApp();

  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => {
    try {
      return localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === '1';
    } catch {
      return false;
    }
  });
  const [rejBusyId, setRejBusyId] = useState<string | null>(null);

  function toggleSidebarCollapsed() {
    setSidebarCollapsed((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(SIDEBAR_COLLAPSED_KEY, next ? '1' : '0');
      } catch {}
      return next;
    });
  }

  function handleSidebarToggleClick() {
    if (typeof window !== 'undefined' && window.matchMedia('(max-width: 960px)').matches) {
      setSidebarOpen((o) => !o);
    } else {
      toggleSidebarCollapsed();
    }
  }

  const w = workspaces[activeWorkspace];
  const meta = WORKSPACE_META[activeWorkspace];

  const workerRunning = Boolean(triageSnapshot?.workerStatus?.running);

  const navGroups: Array<{ heading: string; items: NavDef[] }> = [
    {
      heading: 'Operasi',
      items: [
        { id: 'queue', domId: 'tab-queue', label: 'Antrian', count: w.cards.length },
        { id: 'history', domId: 'tab-history', label: 'Riwayat' },
        { id: 'approvals', domId: 'tab-approvals', label: 'Approval', count: approvalCounts.pending, highlight: approvalCounts.pending > 0 },
      ],
    },
    {
      heading: 'Deteksi & Triage',
      items: [
        { id: 'triage', domId: 'tab-triage', label: 'AI Triage' },
        { id: 'triage-24h', domId: 'tab-triage-24h', label: 'Tarik 24 Jam' },
        { id: 'live-feed', domId: 'tab-live-feed', label: 'Live Feed Wazuh' },
        { id: 'triage-history', domId: 'tab-triage-history', label: 'Audit Triage' },
        { id: 'triage-exclusions', domId: 'tab-triage-exclusions', label: 'Exclude Rules' },
        { id: 'triage-stats', domId: 'tab-triage-stats', label: 'Statistik AI' },
      ],
    },
    {
      heading: 'Sistem',
      items: [
        { id: 'settings', domId: 'tab-settings', label: 'Pengaturan' },
      ],
    },
  ];

  // Global keyboard shortcuts (Alt+1 / Alt+2 / Escape / '/' search)
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape' && sidebarOpen) {
        setSidebarOpen(false);
        return;
      }
      const tag = (document.activeElement?.tagName || '').toUpperCase();
      if (e.key === '/' && !e.ctrlKey && !e.metaKey && !e.altKey && !['INPUT', 'TEXTAREA', 'SELECT'].includes(tag)) {
        const searchIds: Partial<Record<ViewId, string>> = {
          history: 'hist-search',
          approvals: 'appr-search',
          triage: 'trg-search',
          'triage-24h': 'b24-search',
          'live-feed': 'live-search',
          'triage-history': 'trghist-search',
          'triage-exclusions': 'ex-search',
          'triage-inspector': 'insp-search',
        };
        const targetId = searchIds[activeView];
        const el = targetId ? document.getElementById(targetId) : null;
        if (el) {
          e.preventDefault();
          el.focus();
        }
        return;
      }
      if (e.altKey && e.key === '1') {
        e.preventDefault();
        switchWorkspace('asoc');
      } else if (e.altKey && e.key === '2') {
        e.preventDefault();
        switchWorkspace('soc');
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [activeView, sidebarOpen, switchWorkspace]);

  function handleNavKeyDown(e: KeyboardEvent<HTMLElement>) {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
    const btns = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('button.dip-nav-btn'));
    if (!btns.length) return;
    const idx = btns.indexOf(document.activeElement as HTMLButtonElement);
    if (idx === -1) return;
    e.preventDefault();
    let next = idx;
    if (e.key === 'ArrowDown') next = (idx + 1) % btns.length;
    else if (e.key === 'ArrowUp') next = (idx - 1 + btns.length) % btns.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = btns.length - 1;
    btns[next]?.focus();
  }

  async function completeRejection(id: string, skipResume = false) {
    setRejBusyId(id);
    try {
      const resp = await apiFetch<any>(`/api/rejections/${encodeURIComponent(id)}/complete`, {
        method: 'POST',
        body: JSON.stringify({
          completedBy: analystName.trim() || null,
          skipResume,
        }),
      });
      toast({
        type: 'info',
        title: resp?.resumedN8n ? 'Revisi selesai — meminta approval ulang' : 'Case ditandai selesai',
        body: resp?.resumedN8n ? 'Workflow n8n dilanjutkan untuk meminta approval baru.' : 'Item dihapus dari daftar ditolak.',
      });
      await fetchSharedState(true);
    } catch (err: any) {
      toast({ type: 'error', title: `Gagal menyelesaikan revisi: ${err.message}` });
    } finally {
      setRejBusyId(null);
    }
  }

  const lastCase = w.counters.lastIrisCaseId;
  const lastCaseHref = lastCase ? irisCaseLink(lastCase, w.settings.irisBaseUrl) : null;
  const ticketsMap = w.counters.ticketsByTenant || {};
  const ticketEntries = Object.entries(ticketsMap).filter(([, v]) => Boolean(v));

  const asocRunning = workspaces.asoc.cards.filter((c) => c.status === 'running').length;
  const socRunning = workspaces.soc.cards.filter((c) => c.status === 'running').length;

  return (
    <>
      <a href="#main-content" className="skip-link">
        Lewati ke konten utama
      </a>

      <header className="dip-topbar">
        <HStack gap={3} vAlign="center">
          <button
            id="btn-sidebar-toggle"
            type="button"
            className="dip-sidebar-toggle-btn"
            aria-expanded={!sidebarCollapsed}
            aria-controls="app-sidebar"
            aria-label={sidebarCollapsed ? 'Perluas sidebar' : 'Lipat sidebar ke ikon'}
            title={sidebarCollapsed ? 'Perluas sidebar' : 'Lipat sidebar ke ikon'}
            onClick={handleSidebarToggleClick}
          >
            <NavIconSvg name="panel-left" />
          </button>
          <HStack gap={2} vAlign="center">
            <Heading level={1}>Diptera</Heading>
            <Badge
              variant={activeWorkspace === 'asoc' ? 'cyan' : 'blue'}
              label={`${meta.code} · ${meta.subtitle}`}
            />
            {workerRunning ? (
              <StatusDot variant="accent" label="Worker Aktif" isPulsing />
            ) : null}
          </HStack>
        </HStack>

        <HStack gap={2} vAlign="center" wrap="wrap">
          <div role="group" aria-label="Pilih Workspace" style={{ display: 'inline-flex', gap: 6 }}>
            <Button
              id="ws-asoc"
              size="sm"
              variant={activeWorkspace === 'asoc' ? 'primary' : 'ghost'}
              label="ASOC"
              endContent={asocRunning > 0 ? <Badge variant="cyan" label={asocRunning} /> : undefined}
              tooltip="Alpha Reporter v2 (Alt+1)"
              aria-pressed={activeWorkspace === 'asoc'}
              onClick={() => switchWorkspace('asoc')}
            />
            <Button
              id="ws-soc"
              size="sm"
              variant={activeWorkspace === 'soc' ? 'primary' : 'ghost'}
              label="SOC"
              endContent={socRunning > 0 ? <Badge variant="blue" label={socRunning} /> : undefined}
              tooltip="Charlie Reporter (Alt+2)"
              aria-pressed={activeWorkspace === 'soc'}
              onClick={() => switchWorkspace('soc')}
            />
          </div>

          <SegmentedControl
            label="Mode Tampilan Warna"
            size="sm"
            value={themeMode}
            onChange={(val) => setThemeMode(val as ColorSchemeMode)}
          >
            <SegmentedControlItem value="dark" label="Gelap" />
            <SegmentedControlItem value="light" label="Terang" />
            <SegmentedControlItem value="system" label="Sistem" />
          </SegmentedControl>

          {authEnabled && currentUser ? (
            <HStack gap={1.5} vAlign="center">
              <Button
                id="btn-user-modal"
                size="sm"
                variant="secondary"
                label={currentUser.displayName || currentUser.username}
                endContent={
                  <Badge
                    variant={currentUser.role === 'admin' ? 'blue' : 'teal'}
                    label={currentUser.role === 'admin' ? 'Admin' : 'Analyst'}
                  />
                }
                onClick={() => openUserModal('account')}
              />
              <Button id="btn-logout" size="sm" variant="ghost" label="Keluar" onClick={logout} />
            </HStack>
          ) : null}
        </HStack>
      </header>

      <div
        id="app-shell"
        className={`dip-shell${sidebarOpen ? ' sidebar-open' : ''}${sidebarCollapsed ? ' sidebar-collapsed' : ''}`}
      >
        {sidebarOpen ? (
          <div className="dip-sidebar-backdrop" onClick={() => setSidebarOpen(false)} />
        ) : null}

        <aside id="app-sidebar" className="dip-sidebar" aria-label="Navigasi utama" onKeyDown={handleNavKeyDown}>
          {navGroups.map((grp, idx) => (
            <div key={grp.heading}>
              {idx > 0 ? (
                <>
                  <Divider className="dip-sidebar-divider" style={{ marginBlock: '6px 10px' }} />
                  <div className="dip-sidebar-dots" aria-hidden="true">•••</div>
                </>
              ) : null}
              <div className="dip-sidebar-heading">{grp.heading}</div>
              <nav className="dip-nav-list" aria-label={grp.heading}>
                {grp.items.map((item) => {
                  const isActive = activeView === item.id;
                  const ariaLabel = typeof item.count === 'number' ? `${item.label} (${item.count})` : item.label;
                  return (
                    <button
                      key={item.id}
                      id={item.domId}
                      type="button"
                      className={`dip-nav-btn${isActive ? ' is-active' : ''}`}
                      aria-current={isActive ? 'page' : undefined}
                      aria-label={ariaLabel}
                      title={ariaLabel}
                      onClick={() => {
                        switchView(item.id);
                        setSidebarOpen(false);
                      }}
                    >
                      <span className="dip-nav-main">
                        <NavIconSvg name={item.id} />
                        <span className="dip-nav-label">{item.label}</span>
                      </span>
                      {typeof item.count === 'number' ? (
                        <span className={`dip-nav-badge${item.count === 0 ? ' is-zero' : ''}`}>
                          <Badge
                            variant={item.highlight ? 'warning' : 'neutral'}
                            label={item.count}
                          />
                        </span>
                      ) : null}
                    </button>
                  );
                })}
                {grp.heading === 'Sistem' && currentUser?.role === 'admin' ? (
                  <button
                    id="nav-users"
                    type="button"
                    className="dip-nav-btn"
                    aria-label="Manajemen User"
                    title="Manajemen User"
                    onClick={() => {
                      openUserModal('users');
                      setSidebarOpen(false);
                    }}
                  >
                    <span className="dip-nav-main">
                      <NavIconSvg name="users" />
                      <span className="dip-nav-label">Manajemen User</span>
                    </span>
                  </button>
                ) : null}
              </nav>
            </div>
          ))}

          <div className="dip-sidebar-footer">
            <button
              type="button"
              className="dip-nav-btn"
              aria-label={sidebarCollapsed ? 'Perluas Sidebar' : 'Lipat Sidebar'}
              title={sidebarCollapsed ? 'Perluas Sidebar' : 'Lipat Sidebar ke Ikon'}
              onClick={toggleSidebarCollapsed}
            >
              <span className="dip-nav-main">
                <NavIconSvg name="panel-left" />
                <span className="dip-nav-label">{sidebarCollapsed ? 'Perluas' : 'Lipat Sidebar'}</span>
              </span>
            </button>
          </div>
        </aside>

        <main id="main-content" className="dip-main" tabIndex={-1}>
          {/* Shared Server Counters & Status */}
          <div className="dip-shared-bar">
            <Badge variant={activeWorkspace === 'asoc' ? 'cyan' : 'blue'} label={meta.code} />
            <HStack gap={1.5} vAlign="center">
              <Text type="supporting" color="secondary">
                {activeWorkspace === 'asoc' ? 'Last IRIS Case:' : 'Last Case ID:'}
              </Text>
              {lastCase ? (
                lastCaseHref ? (
                  <a href={lastCaseHref} target="_blank" rel="noopener noreferrer" className="mono" style={{ color: 'var(--dip-accent-text)', fontWeight: 600 }}>
                    {formatCaseIdBadge(lastCase)}
                  </a>
                ) : (
                  <Text className="mono" weight="semibold">{formatCaseIdBadge(lastCase)}</Text>
                )
              ) : (
                <Text type="supporting" color="secondary">Belum ada</Text>
              )}
            </HStack>

            <HStack gap={1.5} vAlign="center" wrap="wrap" style={{ flex: 1 }}>
              {ticketEntries.length ? (
                ticketEntries.map(([t, num]) => (
                  <span key={t} className="dip-ticket-chip">
                    <Text type="supporting" color="secondary">{t}</Text>
                    <strong className="mono tabular">{num}</strong>
                  </span>
                ))
              ) : (
                <Text type="supporting" color="secondary">Belum ada nomor tiket tercatat di server</Text>
              )}
            </HStack>

            <HStack gap={1.5} vAlign="center">
              <StatusDot
                variant={serverOnline ? 'success' : 'error'}
                label={serverOnline ? 'Tersinkron' : 'Offline (lokal)'}
              />
              <Text type="supporting" color="secondary" className="tabular">
                {serverOnline
                  ? (w.counters.updatedAt ? `Tersinkron · ${fmtWib(w.counters.updatedAt)}` : 'Tersinkron')
                  : 'Offline (lokal)'}
              </Text>
            </HStack>
          </div>

          {/* Global Rejection Banner */}
          <div id="rejection-banner" hidden={!openRejections.length}>
            {openRejections.length > 0 ? (
              <Banner
                status="error"
                title={`${openRejections.length} Case Ditolak Memerlukan Revisi`}
                description="Reviewer menolak laporan di Approval Center. Selesaikan revisi sebelum mengirim ulang ke n8n."
                container="card"
              >
                <VStack gap={2}>
                  {openRejections.map((item) => (
                    <Card key={item.id} padding={3} variant="muted">
                      <HStack vAlign="center" hAlign="between" gap={3} wrap="wrap">
                        <VStack gap={0.5}>
                          <Text weight="semibold">
                            {item.caseName || formatCaseIdBadge(item.irisCaseId) || item.id}
                          </Text>
                          <Text type="supporting" color="secondary">
                            {item.tenant ? `Tenant: ${item.tenant} · ` : ''}
                            Alasan: {item.reason || 'Perlu revisi'}
                            {item.decidedBy ? ` · Oleh ${item.decidedBy}` : ''}
                          </Text>
                        </VStack>
                        <HStack gap={2}>
                          <Button
                            size="sm"
                            variant="primary"
                            label="Revisi Selesai & Kirim Approval"
                            isLoading={rejBusyId === item.id}
                            onClick={() => completeRejection(item.id, false)}
                          />
                          <Button
                            size="sm"
                            variant="ghost"
                            label="Tandai Selesai Saja"
                            isDisabled={rejBusyId === item.id}
                            onClick={() => completeRejection(item.id, true)}
                          />
                        </HStack>
                      </HStack>
                    </Card>
                  ))}
                </VStack>
              </Banner>
            ) : null}
          </div>

          {children}
        </main>
      </div>
    </>
  );
}
