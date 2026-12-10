import { useCallback, useEffect, useState } from 'react';
import type { NavKey } from '../components/layout/Sidebar';

export interface RouteState {
  nav: NavKey;
  tab?: string;
  approvalId?: string;
  query?: string;
}

const NAV_TO_PATH: Record<NavKey, string> = {
  queue: '/antrian',
  history: '/riwayat',
  approvals: '/approval',
  stats: '/statistik',
  wazuh: '/wazuh-hit',
  actors: '/cari-actor',
  studio: '/pipeline-studio',
  console: '/konsol-health',
  settings: '/pengaturan',
};

const NAV_TITLES: Record<NavKey, string> = {
  queue: 'Antrian',
  history: 'Riwayat',
  approvals: 'Approval',
  stats: 'Statistik',
  wazuh: 'Wazuh Hit',
  actors: 'Cari Actor',
  studio: 'Pipeline Studio',
  console: 'Konsol & Health',
  settings: 'Pengaturan',
};

const PATH_TO_NAV: Record<string, NavKey> = {
  '/': 'queue',
  '/antrian': 'queue',
  '/queue': 'queue',
  '/riwayat': 'history',
  '/history': 'history',
  '/approval': 'approvals',
  '/approvals': 'approvals',
  '/statistik': 'stats',
  '/stats': 'stats',
  '/wazuh-hit': 'wazuh',
  '/wazuh': 'wazuh',
  '/cari-actor': 'actors',
  '/actors': 'actors',
  '/pipeline-studio': 'studio',
  '/studio': 'studio',
  '/konsol-health': 'console',
  '/console': 'console',
  '/troubleshooting': 'console',
  '/pengaturan': 'settings',
  '/settings': 'settings',
};

export function navPath(
  nav: NavKey,
  opts?: { tab?: string; approvalId?: string; query?: string },
): string {
  let base = NAV_TO_PATH[nav] || '/antrian';
  if (nav === 'approvals' && opts?.approvalId) {
    base = `/approval/${encodeURIComponent(opts.approvalId)}`;
  }
  const sp = new URLSearchParams();
  if ((nav === 'console' || nav === 'settings') && opts?.tab) {
    sp.set('tab', opts.tab);
  }
  if (nav === 'actors' && opts?.query) {
    sp.set('q', opts.query);
  }
  const qs = sp.toString();
  return qs ? `${base}?${qs}` : base;
}

export function parseLocation(pathname: string, search: string): RouteState {
  const rawPath = (pathname || '/').replace(/\/+$/, '') || '/';
  const lower = rawPath.toLowerCase();
  const sp = new URLSearchParams(search || '');

  if (lower.startsWith('/approval/')) {
    const id = decodeURIComponent(rawPath.slice('/approval/'.length));
    return { nav: 'approvals', approvalId: id || undefined };
  }
  if (lower.startsWith('/approvals/')) {
    const id = decodeURIComponent(rawPath.slice('/approvals/'.length));
    return { nav: 'approvals', approvalId: id || undefined };
  }

  const nav = PATH_TO_NAV[lower] ?? 'queue';
  const tab = sp.get('tab') || undefined;
  const query = sp.get('q') || undefined;
  return { nav, tab, query };
}

export function useAppRouter() {
  const [route, setRoute] = useState<RouteState>(() =>
    parseLocation(window.location.pathname, window.location.search),
  );

  useEffect(() => {
    const titlePrefix = NAV_TITLES[route.nav] || 'Diptera';
    document.title = `${titlePrefix} — Diptera v3`;
  }, [route.nav]);

  useEffect(() => {
    // Canonicalize `/` or unknown paths to `/antrian` on initial load without adding history entry.
    const parsed = parseLocation(window.location.pathname, window.location.search);
    const canonical = navPath(parsed.nav, {
      tab: parsed.tab,
      approvalId: parsed.approvalId,
      query: parsed.query,
    });
    const current = window.location.pathname + window.location.search;
    if (window.location.pathname === '/' || (PATH_TO_NAV[window.location.pathname.toLowerCase().replace(/\/+$/, '') || '/'] === undefined && !window.location.pathname.toLowerCase().startsWith('/approval/'))) {
      window.history.replaceState(null, '', canonical);
      setRoute(parsed);
    } else if (current !== canonical && window.location.pathname === '/') {
      window.history.replaceState(null, '', canonical);
    }

    const onPop = () => {
      setRoute(parseLocation(window.location.pathname, window.location.search));
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  const navigate = useCallback(
    (
      nav: NavKey,
      opts?: { tab?: string; approvalId?: string; query?: string; replace?: boolean },
    ) => {
      const target = navPath(nav, opts);
      const current = window.location.pathname + window.location.search;
      if (target !== current) {
        if (opts?.replace) {
          window.history.replaceState(null, '', target);
        } else {
          window.history.pushState(null, '', target);
        }
      }
      setRoute({
        nav,
        tab: opts?.tab,
        approvalId: opts?.approvalId,
        query: opts?.query,
      });
    },
    [],
  );

  return { route, navigate };
}
