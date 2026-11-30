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

interface NavDef {
  id: ViewId;
  domId: string;
  label: string;
  count?: number;
  highlight?: boolean;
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
    historyCounts,
    approvalCounts,
    openRejections,
    serverOnline,
    triageSnapshot,
    triageExclusions,
    openUserModal,
    apiFetch,
    fetchSharedState,
    toast,
  } = useApp();

  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [rejBusyId, setRejBusyId] = useState<string | null>(null);

  const w = workspaces[activeWorkspace];
  const meta = WORKSPACE_META[activeWorkspace];

  const triageCounts = triageSnapshot?.counts || {};
  const triagePending = Number(triageCounts.TRUE_POSITIVE || 0) + Number(triageCounts.NEEDS_REVIEW || 0);
  const workerRunning = Boolean(triageSnapshot?.workerStatus?.running);

  const navGroups: Array<{ heading: string; items: NavDef[] }> = [
    {
      heading: 'Operasi',
      items: [
        { id: 'queue', domId: 'tab-queue', label: 'Antrian', count: w.cards.length },
        { id: 'history', domId: 'tab-history', label: 'Riwayat', count: historyCounts[activeWorkspace] ?? 0 },
        { id: 'approvals', domId: 'tab-approvals', label: 'Approval', count: approvalCounts.pending, highlight: approvalCounts.pending > 0 },
      ],
    },
    {
      heading: 'Deteksi & Triage',
      items: [
        { id: 'triage', domId: 'tab-triage', label: 'AI Triage', count: Number(triageCounts.total || 0), highlight: triagePending > 0 },
        { id: 'triage-24h', domId: 'tab-triage-24h', label: 'Tarik 24 Jam' },
        { id: 'live-feed', domId: 'tab-live-feed', label: 'Live Feed Wazuh' },
        { id: 'triage-history', domId: 'tab-triage-history', label: 'Audit Triage', count: typeof triageSnapshot?.historyCount === 'number' ? triageSnapshot.historyCount : undefined },
        { id: 'triage-exclusions', domId: 'tab-triage-exclusions', label: 'Exclude Rules', count: triageExclusions.length },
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
          <div className="dip-mobile-menu-btn">
            <Button
              id="btn-sidebar-toggle"
              type="button"
              variant="ghost"
              size="sm"
              label="Menu"
              aria-expanded={sidebarOpen}
              aria-controls="app-sidebar"
              onClick={() => setSidebarOpen((o) => !o)}
            />
          </div>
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

      <div id="app-shell" className={`dip-shell${sidebarOpen ? ' sidebar-open' : ''}`}>
        {sidebarOpen ? (
          <div className="dip-sidebar-backdrop" onClick={() => setSidebarOpen(false)} />
        ) : null}

        <aside id="app-sidebar" className="dip-sidebar" aria-label="Navigasi utama" onKeyDown={handleNavKeyDown}>
          {navGroups.map((grp, idx) => (
            <div key={grp.heading}>
              {idx > 0 ? <Divider style={{ marginBlock: '6px 10px' }} /> : null}
              <div className="dip-sidebar-heading">{grp.heading}</div>
              <nav className="dip-nav-list" aria-label={grp.heading}>
                {grp.items.map((item) => {
                  const isActive = activeView === item.id;
                  return (
                    <button
                      key={item.id}
                      id={item.domId}
                      type="button"
                      className={`dip-nav-btn${isActive ? ' is-active' : ''}`}
                      aria-current={isActive ? 'page' : undefined}
                      onClick={() => {
                        switchView(item.id);
                        setSidebarOpen(false);
                      }}
                    >
                      <span>{item.label}</span>
                      {typeof item.count === 'number' ? (
                        <Badge
                          variant={item.highlight ? 'warning' : 'neutral'}
                          label={item.count}
                        />
                      ) : null}
                    </button>
                  );
                })}
                {grp.heading === 'Sistem' && currentUser?.role === 'admin' ? (
                  <button
                    id="nav-users"
                    type="button"
                    className="dip-nav-btn"
                    onClick={() => {
                      openUserModal('users');
                      setSidebarOpen(false);
                    }}
                  >
                    <span>Manajemen User</span>
                  </button>
                ) : null}
              </nav>
            </div>
          ))}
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
