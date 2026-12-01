import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { Theme } from '@astryxdesign/core/theme';
import { Toast } from '@astryxdesign/core/Toast';
import { neutralTheme } from '@astryxdesign/theme-neutral/built';
import { getDipteraConfig, getNumbering } from '../lib/services';
import {
  buildDefaultSettings,
  COLOR_SCHEME_STORAGE_KEY,
  DEFAULT_REPEAT_OPTIONS,
  safeJson,
  STORAGE_KEY,
  useVisibilityPolling,
} from '../lib/api';
import type {
  AsocMode,
  AuthUser,
  ColorSchemeMode,
  DipteraToastItem,
  ExclusionRule,
  QueueCard,
  RejectionItem,
  RepeatOptions,
  TriageConfig,
  TriageSnapshot,
  ViewId,
  WorkspaceCounters,
  WorkspaceId,
  WorkspaceSettings,
} from '../types/diptera';

export interface WorkspaceStore {
  activeMode: AsocMode;
  repeatOptions: RepeatOptions;
  settings: WorkspaceSettings;
  counters: WorkspaceCounters;
  cards: QueueCard[];
}

export interface ExcludePreviewContext {
  source: 'queue' | 'batch24h' | 'live';
  isBatch24h?: boolean;
  tenant?: string;
  groupId?: string;
  groupIds?: string[];
  alertIds?: string[];
  rawAlerts?: Record<string, any>[];
  title?: string;
  subtitle?: string;
  toastTitle?: string;
}

export interface InspectorTarget {
  source: 'queue' | 'batch24h' | 'history' | 'live';
  backView: ViewId;
  groupId?: string;
  title?: string;
  tenant?: string;
  alerts?: any[];
  alert?: any;
  badges?: Array<{
    label: string;
    variant?: 'error' | 'warning' | 'neutral' | 'success' | 'info' | 'teal' | 'purple' | 'cyan' | 'blue';
  }>;
  initialExpandedAlertId?: string;
}

interface AppContextValue {
  authLoading: boolean;
  authEnabled: boolean;
  currentUser: AuthUser | null;
  setCurrentUser: (u: AuthUser | null) => void;
  analystName: string;
  setAnalystName: (name: string) => void;
  logout: () => Promise<void>;

  themeMode: ColorSchemeMode;
  setThemeMode: (mode: ColorSchemeMode) => void;

  activeWorkspace: WorkspaceId;
  switchWorkspace: (ws: WorkspaceId) => void;
  activeView: ViewId;
  switchView: (view: ViewId) => void;

  workspaces: Record<WorkspaceId, WorkspaceStore>;
  updateWorkspace: (ws: WorkspaceId, updater: (prev: WorkspaceStore) => WorkspaceStore) => void;
  createCard: (opts?: { mode?: AsocMode; values?: Record<string, string>; ws?: WorkspaceId }) => QueueCard;
  updateCard: (ws: WorkspaceId, cardId: string, updater: (c: QueueCard) => QueueCard) => void;
  removeCard: (ws: WorkspaceId, cardId: string) => void;
  clearWorkspaceCards: (ws: WorkspaceId) => void;
  recomputeTicketsFor: (ws: WorkspaceId, cards?: QueueCard[], counters?: WorkspaceCounters) => QueueCard[];
  promoteTriageAlertsToForm: (opts: { tenant?: string; chunks?: any[][]; workspace?: WorkspaceId }) => {
    workspace: WorkspaceId;
    tenant: string;
    ticketNumber: string | null;
    irisCaseId: string | null;
    cardCount: number;
  };
  previewNextCardMeta: (tenant?: string, ws?: WorkspaceId) => {
    workspace: WorkspaceId;
    tenant: string;
    ticketNumber: string | null;
    irisCaseId: string | null;
  };

  serverOnline: boolean;
  historyCounts: Record<WorkspaceId, number>;
  setHistoryCounts: (counts: Record<WorkspaceId, number>) => void;
  approvalCounts: { pending: number; approved: number; denied: number; expired: number; total: number };
  setApprovalCounts: (c: { pending: number; approved: number; denied: number; expired: number; total: number }) => void;
  openRejections: RejectionItem[];
  fetchSharedState: (silent?: boolean) => Promise<void>;

  triageSnapshot: TriageSnapshot | null;
  setTriageSnapshot: (s: TriageSnapshot | null) => void;
  batch24hSnapshot: TriageSnapshot | null;
  setBatch24hSnapshot: (s: TriageSnapshot | null) => void;
  triageConfig: TriageConfig | null;
  setTriageConfig: (c: TriageConfig | null) => void;
  triageExclusions: ExclusionRule[];
  setTriageExclusions: (rules: ExclusionRule[]) => void;
  fetchTriageConfig: () => Promise<void>;
  fetchTriageQueue: (silent?: boolean) => Promise<void>;
  fetchBatch24h: (silent?: boolean) => Promise<void>;
  fetchExclusions: (silent?: boolean) => Promise<void>;

  apiFetch: <T = any>(path: string, opts?: RequestInit) => Promise<T>;
  toast: (t: Omit<DipteraToastItem, 'id'>) => void;

  userModalOpen: boolean;
  userModalTab: 'account' | 'users';
  openUserModal: (tab?: 'account' | 'users') => void;
  closeUserModal: () => void;

  excludeModalCtx: ExcludePreviewContext | null;
  openExcludeModal: (ctx: ExcludePreviewContext) => void;
  closeExcludeModal: () => void;

  rawJsonModal: { title: string; data: unknown } | null;
  openRawJsonModal: (title: string, data: unknown) => void;
  closeRawJsonModal: () => void;

  inspectorTarget: InspectorTarget | null;
  openInspector: (target: InspectorTarget) => void;
}

const AppContext = createContext<AppContextValue | null>(null);

function makeEmptyCard(ws: WorkspaceId, mode: AsocMode, settings: WorkspaceSettings, repeatOptions: RepeatOptions, values: Record<string, string> = {}): QueueCard {
  const cardValues: Record<string, string> = {};
  for (const f of settings.fields) {
    cardValues[f.key] = values[f.key] ?? '';
  }
  const tk = settings.fields.find((f) => f.role === 'ticket')?.key;
  const ck = settings.fields.find((f) => f.role === 'caseId')?.key;
  return {
    id: `card_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
    workspace: ws,
    mode: ws === 'asoc' ? mode : 'reporting',
    repeatOptions: { ...repeatOptions },
    values: cardValues,
    ticketAuto: Boolean(tk && !cardValues[tk]),
    ticketFor: null,
    caseIdAuto: Boolean((ws === 'soc' || settings.caseIdMode === 'manual') && ck && !cardValues[ck]),
    forceManualCaseId: false,
    status: 'idle',
    busy: false,
    collapsed: false,
    nsStatus: null,
    waitingUrl: null,
    execId: null,
    historyId: null,
    irisCaseId: null,
    resumed: false,
    startedAt: null,
    elapsedMs: null,
    result: null,
    errorMsg: null,
    errorHint: null,
    errorDetail: null,
  };
}

function loadInitialWorkspaces(): { activeWorkspace: WorkspaceId; workspaces: Record<WorkspaceId, WorkspaceStore> } {
  const asocSettings = buildDefaultSettings('asoc');
  const socSettings = buildDefaultSettings('soc');
  const base: Record<WorkspaceId, WorkspaceStore> = {
    asoc: {
      activeMode: 'reporting',
      repeatOptions: { ...DEFAULT_REPEAT_OPTIONS },
      settings: asocSettings,
      counters: { lastIrisCaseId: null, ticketsByTenant: {}, tenants: asocSettings.fields.find((f) => f.role === 'tenant')?.options || [] },
      cards: [makeEmptyCard('asoc', 'reporting', asocSettings, DEFAULT_REPEAT_OPTIONS)],
    },
    soc: {
      activeMode: 'reporting',
      repeatOptions: { ...DEFAULT_REPEAT_OPTIONS },
      settings: socSettings,
      counters: { lastIrisCaseId: null, ticketsByTenant: {}, tenants: socSettings.fields.find((f) => f.role === 'tenant')?.options || [] },
      cards: [makeEmptyCard('soc', 'reporting', socSettings, DEFAULT_REPEAT_OPTIONS)],
    },
  };

  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { activeWorkspace: getDipteraConfig().defaultWorkspace === 'soc' ? 'soc' : 'asoc', workspaces: base };
    const saved = safeJson<any>(raw);
    if (!saved || typeof saved !== 'object') return { activeWorkspace: 'asoc', workspaces: base };

    const activeWorkspace: WorkspaceId = saved.activeWorkspace === 'soc' ? 'soc' : 'asoc';
    for (const ws of ['asoc', 'soc'] as const) {
      const sw = saved.workspaces?.[ws];
      if (!sw) continue;
      const mergedSettings: WorkspaceSettings = {
        ...base[ws].settings,
        ...(sw.settings || {}),
        fields: Array.isArray(sw.settings?.fields) && sw.settings.fields.length ? sw.settings.fields : base[ws].settings.fields,
      };
      const repeatOpts: RepeatOptions = { ...DEFAULT_REPEAT_OPTIONS, ...(sw.repeatOptions || {}) };
      const mode: AsocMode = ws === 'asoc' && sw.activeMode === 'repeating' ? 'repeating' : 'reporting';
      const savedCards: QueueCard[] = Array.isArray(sw.cards) && sw.cards.length
        ? sw.cards.map((c: any) => ({
            ...makeEmptyCard(ws, c.mode === 'repeating' ? 'repeating' : 'reporting', mergedSettings, repeatOpts, c.values || {}),
            ...c,
            workspace: ws,
            busy: false,
          }))
        : [makeEmptyCard(ws, mode, mergedSettings, repeatOpts)];
      base[ws] = {
        activeMode: mode,
        repeatOptions: repeatOpts,
        settings: mergedSettings,
        counters: sw.counters || base[ws].counters,
        cards: savedCards,
      };
    }
    return { activeWorkspace, workspaces: base };
  } catch {
    return { activeWorkspace: 'asoc', workspaces: base };
  }
}

function readStoredColorScheme(): ColorSchemeMode {
  try {
    const saved = localStorage.getItem(COLOR_SCHEME_STORAGE_KEY);
    if (saved === 'light') return 'light';
    if (saved === 'light dark') return 'system';
    if (saved === 'dark') return 'dark';
  } catch {}
  return 'dark';
}

function applyColorSchemeToDocument(mode: ColorSchemeMode) {
  const content = mode === 'system' ? 'light dark' : mode;
  const meta = document.querySelector('meta[name="color-scheme"]');
  if (meta) meta.setAttribute('content', content);
  const resolved = mode === 'system'
    ? (window.matchMedia?.('(prefers-color-scheme: light)').matches ? 'light' : 'dark')
    : mode;
  document.documentElement.setAttribute('data-color-scheme', resolved);
}

export function AppProvider({ children }: { children: ReactNode }) {
  const initial = useMemo(() => loadInitialWorkspaces(), []);

  const [authLoading, setAuthLoading] = useState(true);
  const [authEnabled, setAuthEnabled] = useState(false);
  const [currentUser, setCurrentUser] = useState<AuthUser | null>(null);
  const [analystName, setAnalystName] = useState('');
  const [themeMode, setThemeModeState] = useState<ColorSchemeMode>(() => readStoredColorScheme());

  const [activeWorkspace, setActiveWorkspace] = useState<WorkspaceId>(initial.activeWorkspace);
  const [activeView, setActiveView] = useState<ViewId>('queue');
  const [workspaces, setWorkspaces] = useState<Record<WorkspaceId, WorkspaceStore>>(initial.workspaces);

  const [serverOnline, setServerOnline] = useState(true);
  const [historyCounts, setHistoryCounts] = useState<Record<WorkspaceId, number>>({ asoc: 0, soc: 0 });
  const [approvalCounts, setApprovalCounts] = useState({ pending: 0, approved: 0, denied: 0, expired: 0, total: 0 });
  const [openRejections, setOpenRejections] = useState<RejectionItem[]>([]);

  const [triageSnapshot, setTriageSnapshot] = useState<TriageSnapshot | null>(null);
  const [batch24hSnapshot, setBatch24hSnapshot] = useState<TriageSnapshot | null>(null);
  const [triageConfig, setTriageConfig] = useState<TriageConfig | null>(null);
  const [triageExclusions, setTriageExclusions] = useState<ExclusionRule[]>([]);

  const [userModalOpen, setUserModalOpen] = useState(false);
  const [userModalTab, setUserModalTab] = useState<'account' | 'users'>('account');
  const [excludeModalCtx, setExcludeModalCtx] = useState<ExcludePreviewContext | null>(null);
  const [rawJsonModal, setRawJsonModal] = useState<{ title: string; data: unknown } | null>(null);
  const [inspectorTarget, setInspectorTarget] = useState<InspectorTarget | null>(null);

  const [toasts, setToasts] = useState<DipteraToastItem[]>([]);

  const authEnabledRef = useRef(authEnabled);
  authEnabledRef.current = authEnabled;
  const currentUserRef = useRef(currentUser);
  currentUserRef.current = currentUser;
  const workspacesRef = useRef(workspaces);
  workspacesRef.current = workspaces;

  const toast = useCallback((t: Omit<DipteraToastItem, 'id'>) => {
    const id = `toast_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    setToasts((prev) => [...prev.slice(-4), { ...t, id }]);
  }, []);

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const setThemeMode = useCallback((mode: ColorSchemeMode) => {
    setThemeModeState(mode);
    applyColorSchemeToDocument(mode);
    try {
      const storageVal = mode === 'system' ? 'light dark' : mode;
      localStorage.setItem(COLOR_SCHEME_STORAGE_KEY, storageVal);
    } catch {}
  }, []);

  useEffect(() => {
    applyColorSchemeToDocument(themeMode);
    const onStorage = (e: StorageEvent) => {
      if (e.key === COLOR_SCHEME_STORAGE_KEY) {
        const next = readStoredColorScheme();
        setThemeModeState(next);
        applyColorSchemeToDocument(next);
      }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [themeMode]);

  useEffect(() => {
    document.documentElement.setAttribute('data-workspace', activeWorkspace);
    document.title = activeWorkspace === 'soc' ? 'Diptera — SOC (Charlie Reporter)' : 'Diptera — ASOC (Alpha Reporter)';
  }, [activeWorkspace]);

  useEffect(() => {
    try {
      const payload = {
        activeWorkspace,
        workspaces: {
          asoc: {
            activeMode: workspaces.asoc.activeMode,
            repeatOptions: workspaces.asoc.repeatOptions,
            settings: workspaces.asoc.settings,
            cards: workspaces.asoc.cards.map((c) => ({
              id: c.id,
              mode: c.mode,
              repeatOptions: c.repeatOptions,
              values: c.values,
              ticketAuto: c.ticketAuto,
              ticketFor: c.ticketFor,
              caseIdAuto: c.caseIdAuto,
              forceManualCaseId: Boolean(c.forceManualCaseId),
              status: c.status,
              collapsed: c.collapsed,
              waitingUrl: c.waitingUrl,
              execId: c.execId,
              historyId: c.historyId,
              irisCaseId: c.irisCaseId,
              resumed: c.resumed,
              result: c.result,
              errorMsg: c.errorMsg,
              errorHint: c.errorHint,
            })),
          },
          soc: {
            activeMode: workspaces.soc.activeMode,
            repeatOptions: workspaces.soc.repeatOptions,
            settings: workspaces.soc.settings,
            cards: workspaces.soc.cards.map((c) => ({
              id: c.id,
              mode: c.mode,
              repeatOptions: c.repeatOptions,
              values: c.values,
              ticketAuto: c.ticketAuto,
              ticketFor: c.ticketFor,
              caseIdAuto: c.caseIdAuto,
              forceManualCaseId: Boolean(c.forceManualCaseId),
              status: c.status,
              collapsed: c.collapsed,
              waitingUrl: c.waitingUrl,
              execId: c.execId,
              historyId: c.historyId,
              irisCaseId: c.irisCaseId,
              resumed: c.resumed,
              result: c.result,
              errorMsg: c.errorMsg,
              errorHint: c.errorHint,
            })),
          },
        },
      };
      localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
    } catch {}
  }, [activeWorkspace, workspaces]);

  const apiFetch = useCallback(async <T = any>(path: string, opts: RequestInit = {}): Promise<T> => {
    const res = await fetch(path, {
      credentials: 'same-origin',
      ...opts,
      headers: { 'content-type': 'application/json', ...(opts.headers || {}) },
    });
    const text = await res.text();
    const json = safeJson<any>(text);
    if (res.status === 401 && json?.code === 'AUTH_REQUIRED') {
      if (authEnabledRef.current) {
        const hadUser = Boolean(currentUserRef.current);
        setCurrentUser(null);
        if (hadUser) {
          toast({ type: 'info', title: 'Sesi berakhir — silakan login kembali.' });
        }
      }
    }
    if (!res.ok) throw new Error(json?.error || `HTTP ${res.status}`);
    return json as T;
  }, [toast]);

  const recomputeTicketsFor = useCallback((ws: WorkspaceId, cardsInput?: QueueCard[], countersInput?: WorkspaceCounters) => {
    const w = workspacesRef.current[ws];
    const cards = (cardsInput || w.cards).map((c) => ({ ...c, values: { ...c.values } }));
    const counters = countersInput || w.counters;
    const N = getNumbering();
    if (!N?.computeQueueTickets) return cards;

    const tk = w.settings.fields.find((f) => f.role === 'ticket')?.key || 'field-0';
    const tn = w.settings.fields.find((f) => f.role === 'tenant')?.key || 'field-1';
    const cid = w.settings.fields.find((f) => f.role === 'caseId')?.key || 'field-2';

    N.computeQueueTickets(cards, counters.ticketsByTenant || {}, {
      autoNumber: w.settings.autoNumber !== false,
      ticketKey: tk,
      tenantKey: tn,
    });

    if (w.settings.autoNumber !== false && N.nextValue) {
      let cursor = counters.lastIrisCaseId || null;
      for (const c of cards) {
        const wantsAutoCid = ws === 'soc' || w.settings.caseIdMode === 'manual' || Boolean(c.forceManualCaseId);
        if (c.status === 'idle' && c.caseIdAuto && wantsAutoCid) {
          const next = cursor ? N.nextValue(cursor) : '';
          c.values[cid] = next || '';
          if (next) cursor = next;
        } else {
          const val = String(c.values[cid] || '').trim();
          if (val && N.lastNumber(val) != null) cursor = val;
        }
      }
    }
    return cards;
  }, []);

  const updateWorkspace = useCallback((ws: WorkspaceId, updater: (prev: WorkspaceStore) => WorkspaceStore) => {
    setWorkspaces((prev) => ({ ...prev, [ws]: updater(prev[ws]) }));
  }, []);

  const createCard = useCallback((opts: { mode?: AsocMode; values?: Record<string, string>; ws?: WorkspaceId } = {}) => {
    const ws = opts.ws || activeWorkspace;
    const w = workspacesRef.current[ws];
    const card = makeEmptyCard(ws, opts.mode || w.activeMode, w.settings, w.repeatOptions, opts.values || {});
    setWorkspaces((prev) => {
      const curW = prev[ws];
      const nextCards = recomputeTicketsFor(ws, [...curW.cards, card], curW.counters);
      return { ...prev, [ws]: { ...curW, cards: nextCards } };
    });
    return card;
  }, [activeWorkspace, recomputeTicketsFor]);

  const updateCard = useCallback((ws: WorkspaceId, cardId: string, updater: (c: QueueCard) => QueueCard) => {
    setWorkspaces((prev) => {
      const curW = prev[ws];
      const mapped = curW.cards.map((c) => (c.id === cardId ? updater(c) : c));
      return { ...prev, [ws]: { ...curW, cards: mapped } };
    });
  }, []);

  const removeCard = useCallback((ws: WorkspaceId, cardId: string) => {
    setWorkspaces((prev) => {
      const curW = prev[ws];
      const filtered = curW.cards.filter((c) => c.id !== cardId);
      const nextList = filtered.length ? filtered : [makeEmptyCard(ws, curW.activeMode, curW.settings, curW.repeatOptions)];
      return { ...prev, [ws]: { ...curW, cards: recomputeTicketsFor(ws, nextList, curW.counters) } };
    });
  }, [recomputeTicketsFor]);

  const clearWorkspaceCards = useCallback((ws: WorkspaceId) => {
    setWorkspaces((prev) => {
      const curW = prev[ws];
      const fresh = [makeEmptyCard(ws, curW.activeMode, curW.settings, curW.repeatOptions)];
      return { ...prev, [ws]: { ...curW, cards: recomputeTicketsFor(ws, fresh, curW.counters) } };
    });
  }, [recomputeTicketsFor]);

  const previewNextCardMeta = useCallback((tenant = '', ws: WorkspaceId = activeWorkspace) => {
    const targetWs: WorkspaceId = ws === 'soc' ? 'soc' : 'asoc';
    const w = workspacesRef.current[targetWs];
    const N = getNumbering();
    const tkKey = w.settings.fields.find((f) => f.role === 'ticket')?.key || 'field-0';
    const tnKey = w.settings.fields.find((f) => f.role === 'tenant')?.key || 'field-1';
    const cidKey = w.settings.fields.find((f) => f.role === 'caseId')?.key || 'field-2';

    let resolvedTenant = String(tenant || '').trim();
    const tenantField = w.settings.fields.find((f) => f.key === tnKey);
    if (tenantField?.options?.length && resolvedTenant) {
      const low = resolvedTenant.toLowerCase();
      const matched = tenantField.options.find(
        (opt) => opt.toLowerCase() === low || opt.toLowerCase().includes(low) || low.includes(opt.toLowerCase()),
      );
      if (matched) resolvedTenant = matched;
    }

    let ticketNumber: string | null = null;
    if (N?.computeQueueTickets && resolvedTenant && w.settings.autoNumber !== false) {
      const tempCards = w.cards.map((c) => ({ id: c.id, mode: c.mode, status: c.status, ticketAuto: c.ticketAuto, values: { ...c.values } }));
      const tempCard: (typeof tempCards)[number] = { id: '__preview__', mode: 'reporting', status: 'idle', ticketAuto: true, values: { [tnKey]: resolvedTenant } };
      tempCards.push(tempCard);
      N.computeQueueTickets(tempCards, w.counters.ticketsByTenant || {}, { autoNumber: true, ticketKey: tkKey, tenantKey: tnKey });
      ticketNumber = tempCard.values[tkKey] || null;
    }

    let irisCaseId: string | null = null;
    if (targetWs === 'soc' && N?.nextValue) {
      let cursor = w.counters.lastIrisCaseId || null;
      for (const prev of w.cards) {
        const pv = String(prev.values[cidKey] ?? '').trim();
        if (pv && N.lastNumber(pv) != null) cursor = pv;
      }
      irisCaseId = cursor ? N.nextValue(cursor) : null;
    }
    return { workspace: targetWs, tenant: resolvedTenant, ticketNumber, irisCaseId };
  }, [activeWorkspace]);

  const promoteTriageAlertsToForm = useCallback(({ tenant = '', chunks = [], workspace }: { tenant?: string; chunks?: any[][]; workspace?: WorkspaceId }) => {
    const targetWs: WorkspaceId = workspace === 'soc' ? 'soc' : (workspace === 'asoc' ? 'asoc' : activeWorkspace);
    const w = workspacesRef.current[targetWs];
    const tnKey = w.settings.fields.find((f) => f.role === 'tenant')?.key || 'field-1';
    const tkKey = w.settings.fields.find((f) => f.role === 'ticket')?.key || 'field-0';
    const cidKey = w.settings.fields.find((f) => f.role === 'caseId')?.key || 'field-2';
    const alertKey = w.settings.fields.find((f) => f.role === 'alert')?.key || 'field-3';

    let resolvedTenant = String(tenant || '').trim();
    const tenantField = w.settings.fields.find((f) => f.key === tnKey);
    const nextOptions = [...(tenantField?.options || [])];
    if (resolvedTenant) {
      const low = resolvedTenant.toLowerCase();
      const matched = nextOptions.find(
        (opt) => opt.toLowerCase() === low || opt.toLowerCase().includes(low) || low.includes(opt.toLowerCase()),
      );
      if (matched) resolvedTenant = matched;
      else if (!nextOptions.includes(resolvedTenant)) nextOptions.push(resolvedTenant);
    }

    const createdCards: QueueCard[] = [];
    for (let i = chunks.length - 1; i >= 0; i--) {
      const chunk = chunks[i];
      const vals: Record<string, string> = {};
      if (resolvedTenant) vals[tnKey] = resolvedTenant;
      vals[alertKey] = chunk.length === 1 ? JSON.stringify(chunk[0], null, 2) : JSON.stringify(chunk, null, 2);
      createdCards.unshift(makeEmptyCard(targetWs, 'reporting', w.settings, w.repeatOptions, vals));
    }

    const collapsedOld = w.cards.map((c) => ({ ...c, collapsed: true }));
    const mergedCards = recomputeTicketsFor(targetWs, [...createdCards, ...collapsedOld], w.counters);

    setWorkspaces((prev) => {
      const curW = prev[targetWs];
      const nextFields = curW.settings.fields.map((f) => (f.key === tnKey ? { ...f, options: nextOptions } : f));
      return {
        ...prev,
        [targetWs]: {
          ...curW,
          activeMode: targetWs === 'asoc' ? 'reporting' : curW.activeMode,
          settings: { ...curW.settings, fields: nextFields },
          cards: mergedCards,
        },
      };
    });

    setActiveWorkspace(targetWs);
    setActiveView('queue');

    const first = mergedCards[0] || null;
    return {
      workspace: targetWs,
      tenant: resolvedTenant,
      ticketNumber: first ? (first.values[tkKey] || null) : null,
      irisCaseId: first ? (first.values[cidKey] || null) : null,
      cardCount: createdCards.length,
    };
  }, [activeWorkspace, recomputeTicketsFor]);

  const fetchSharedState = useCallback(async (silent = false) => {
    try {
      const data = await apiFetch<any>('/api/state');
      setServerOnline(true);
      setWorkspaces((prev) => {
        const next = { ...prev };
        for (const ws of ['asoc', 'soc'] as const) {
          const wsData = data?.workspaces?.[ws];
          if (wsData?.counters) {
            const serverTenants: string[] = Array.isArray(wsData.counters.tenants) ? wsData.counters.tenants : [];
            const fields = prev[ws].settings.fields.map((f) => {
              if (f.role === 'tenant' && serverTenants.length) {
                return { ...f, options: Array.from(new Set([...serverTenants, ...(f.options || [])])) };
              }
              return f;
            });
            next[ws] = {
              ...prev[ws],
              settings: { ...prev[ws].settings, fields },
              counters: wsData.counters,
              cards: recomputeTicketsFor(ws, prev[ws].cards, wsData.counters),
            };
          }
        }
        return next;
      });
      setHistoryCounts({
        asoc: Number(data?.workspaces?.asoc?.historyCount ?? 0),
        soc: Number(data?.workspaces?.soc?.historyCount ?? 0),
      });
      if (data?.approvals) setApprovalCounts(data.approvals);
      if (data?.rejections) {
        setOpenRejections(Array.isArray(data.rejections.openItems) ? data.rejections.openItems : []);
      }
    } catch {
      if (!silent) setServerOnline(false);
    }
  }, [apiFetch, recomputeTicketsFor]);

  const fetchTriageConfig = useCallback(async () => {
    try {
      const res = await apiFetch<{ config?: TriageConfig }>('/api/triage/config');
      if (res?.config) {
        setTriageConfig(res.config);
        setTriageExclusions(Array.isArray(res.config.exclusionRules) ? res.config.exclusionRules : []);
      }
    } catch {}
  }, [apiFetch]);

  const fetchTriageQueue = useCallback(async (silent = false) => {
    try {
      const res = await apiFetch<TriageSnapshot>('/api/triage/queue');
      setTriageSnapshot(res);
    } catch (err: any) {
      if (!silent) toast({ type: 'error', title: `Gagal memuat AI Triage: ${err.message}` });
    }
  }, [apiFetch, toast]);

  const fetchBatch24h = useCallback(async (silent = false) => {
    try {
      const res = await apiFetch<TriageSnapshot>('/api/triage/batch24h');
      setBatch24hSnapshot(res);
    } catch (err: any) {
      if (!silent) toast({ type: 'error', title: `Gagal memuat Tarik 24 Jam: ${err.message}` });
    }
  }, [apiFetch, toast]);

  const fetchExclusions = useCallback(async (silent = false) => {
    try {
      const res = await apiFetch<{ rules?: ExclusionRule[] }>('/api/triage/exclusions');
      if (Array.isArray(res?.rules)) setTriageExclusions(res.rules);
    } catch (err: any) {
      if (!silent) toast({ type: 'error', title: `Gagal memuat Exclude Rules: ${err.message}` });
    }
  }, [apiFetch, toast]);

  // Initial auth check
  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const res = await apiFetch<{ authEnabled: boolean; user: AuthUser | null }>('/api/auth/me');
        if (!active) return;
        setAuthEnabled(Boolean(res?.authEnabled));
        setCurrentUser(res?.user || null);
        if (res?.user) {
          setAnalystName(res.user.displayName || res.user.username);
        }
      } catch {
        if (active) setAuthEnabled(false);
      } finally {
        if (active) setAuthLoading(false);
      }
    })();
    return () => { active = false; };
  }, [apiFetch]);

  const isAuthenticated = !authLoading && (!authEnabled || Boolean(currentUser));

  // Initial session data + SSE
  useEffect(() => {
    if (!isAuthenticated) return;
    fetchSharedState(false);
    fetchTriageConfig();
    fetchTriageQueue(true);
    fetchBatch24h(true);

    let es: EventSource | null = null;
    if (typeof EventSource !== 'undefined') {
      es = new EventSource('/api/triage/stream', { withCredentials: true });
      es.addEventListener('state', (ev: MessageEvent) => {
        try {
          setTriageSnapshot(JSON.parse(ev.data));
        } catch {}
      });
      es.addEventListener('batch24h', (ev: MessageEvent) => {
        try {
          setBatch24hSnapshot(JSON.parse(ev.data));
        } catch {}
      });
      es.addEventListener('worker', (ev: MessageEvent) => {
        try {
          const ws = JSON.parse(ev.data);
          setTriageSnapshot((prev) => ({
            ...(prev || { groups: [] }),
            workerEnabled: typeof ws.workerEnabled === 'boolean' ? ws.workerEnabled : prev?.workerEnabled,
            aiEnabled: typeof ws.aiEnabled === 'boolean' ? ws.aiEnabled : prev?.aiEnabled,
            workerStatus: { ...(prev?.workerStatus || {}), ...ws },
          }));
          if (typeof ws.workerEnabled === 'boolean' || typeof ws.aiEnabled === 'boolean') {
            setTriageConfig((prev) => prev ? {
              ...prev,
              workerEnabled: typeof ws.workerEnabled === 'boolean' ? ws.workerEnabled : prev.workerEnabled,
              aiEnabled: typeof ws.aiEnabled === 'boolean' ? ws.aiEnabled : prev.aiEnabled,
            } : prev);
          }
        } catch {}
      });
    }
    return () => {
      es?.close();
    };
  }, [isAuthenticated, fetchSharedState, fetchTriageConfig, fetchTriageQueue, fetchBatch24h]);

  useVisibilityPolling(() => {
    if (isAuthenticated) fetchSharedState(true);
  }, 15000, isAuthenticated);

  const logout = useCallback(async () => {
    try {
      await apiFetch('/api/auth/logout', { method: 'POST', body: '{}' });
    } catch {}
    setCurrentUser(null);
    setUserModalOpen(false);
    setExcludeModalCtx(null);
    setRawJsonModal(null);
    toast({ type: 'info', title: 'Berhasil keluar dari sesi.' });
  }, [apiFetch, toast]);

  const value: AppContextValue = {
    authLoading,
    authEnabled,
    currentUser,
    setCurrentUser,
    analystName,
    setAnalystName,
    logout,
    themeMode,
    setThemeMode,
    activeWorkspace,
    switchWorkspace: setActiveWorkspace,
    activeView,
    switchView: setActiveView,
    workspaces,
    updateWorkspace,
    createCard,
    updateCard,
    removeCard,
    clearWorkspaceCards,
    recomputeTicketsFor,
    promoteTriageAlertsToForm,
    previewNextCardMeta,
    serverOnline,
    historyCounts,
    setHistoryCounts,
    approvalCounts,
    setApprovalCounts,
    openRejections,
    fetchSharedState,
    triageSnapshot,
    setTriageSnapshot,
    batch24hSnapshot,
    setBatch24hSnapshot,
    triageConfig,
    setTriageConfig,
    triageExclusions,
    setTriageExclusions,
    fetchTriageConfig,
    fetchTriageQueue,
    fetchBatch24h,
    fetchExclusions,
    apiFetch,
    toast,
    userModalOpen,
    userModalTab,
    openUserModal: (tab = 'account') => {
      setUserModalTab(tab);
      setUserModalOpen(true);
    },
    closeUserModal: () => setUserModalOpen(false),
    excludeModalCtx,
    openExcludeModal: (ctx) => setExcludeModalCtx(ctx),
    closeExcludeModal: () => setExcludeModalCtx(null),
    rawJsonModal,
    openRawJsonModal: (title, data) => setRawJsonModal({ title, data }),
    closeRawJsonModal: () => setRawJsonModal(null),
    inspectorTarget,
    openInspector: (target) => {
      setInspectorTarget(target);
      setActiveView('triage-inspector');
    },
  };

  return (
    <AppContext.Provider value={value}>
      <Theme theme={neutralTheme} mode={themeMode}>
        {children}
        <div id="toasts" className="dip-toasts" aria-live="polite">
          {toasts.map((t) => (
            <Toast
              key={t.id}
              type={t.type === 'error' ? 'error' : 'info'}
              isAutoHide={t.type !== 'error'}
              autoHideDuration={4500}
              onDismiss={() => dismissToast(t.id)}
              body={t.body ? `${t.title} — ${t.body}` : t.title}
            />
          ))}
        </div>
      </Theme>
    </AppContext.Provider>
  );
}

export function useApp() {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('useApp must be used inside AppProvider');
  return ctx;
}
