export interface StageOverrideConfig {
  enabled: boolean;
  model: string;
  temperature: number;
  numCtx: number;
  numPredict?: number;
  jsonMode?: boolean;
  stripThinkTags?: boolean;
  think?: boolean;
}

export interface RepeatOptionsDraft {
  preset?: string;
  createIrisCase: boolean;
  updateIrisSummary: boolean;
  requireApproval: boolean;
  sendEmailPdf: boolean;
  uploadGdoc: boolean;
  appendSheet: boolean;
}

export interface IntakeDraftCard {
  id: string;
  workspace: 'asoc' | 'soc';
  mode: 'reporting' | 'repeating';
  tenant: string;
  ticketNumber: string;
  ticketAuto?: boolean;
  irisCaseId: string;
  caseIdAuto?: boolean;
  forceManualCaseId?: boolean;
  rawAlert: string;
  autoNumber: boolean;
  forceDuplicate?: boolean;
  repeatOptions: RepeatOptionsDraft;
  savedAt: number;
  statusNote?: string;
  statusType?: 'idle' | 'queued' | 'skipped' | 'duplicate_warning' | 'error';
}

const DB_NAME = 'diptera_v3_drafts_db';
const DB_VERSION = 1;
const STORE_NAME = 'drafts';
const FALLBACK_KEY = 'diptera_v3_drafts_fallback';
const RAW_TTL_MS = 24 * 60 * 60 * 1000;

export function createEmptyDraft(workspace: 'asoc' | 'soc', defaultTenant = ''): IntakeDraftCard {
  return {
    id: `draft_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    workspace,
    mode: 'reporting',
    tenant: defaultTenant,
    ticketNumber: '',
    ticketAuto: true,
    irisCaseId: '',
    caseIdAuto: false,
    forceManualCaseId: false,
    rawAlert: '',
    autoNumber: true,
    repeatOptions: {
      createIrisCase: true,
      updateIrisSummary: true,
      requireApproval: true,
      sendEmailPdf: true,
      uploadGdoc: workspace === 'asoc',
      appendSheet: workspace === 'asoc',
    },
    savedAt: Date.now(),
    statusType: 'idle',
  };
}

function applyTTL(items: IntakeDraftCard[]): { cleaned: IntakeDraftCard[]; expiredCount: number } {
  const now = Date.now();
  let expiredCount = 0;
  const cleaned = items.map((d) => {
    if (d.rawAlert && d.savedAt && now - d.savedAt > RAW_TTL_MS) {
      expiredCount += 1;
      return {
        ...d,
        rawAlert: '',
        savedAt: now,
        statusType: 'idle' as const,
        statusNote: 'Raw log draft (>24 jam) dibersihkan otomatis',
      };
    }
    return d;
  });
  return { cleaned, expiredCount };
}

function openDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Failed to open IndexedDB'));
  });
}

export async function loadDrafts(): Promise<{ drafts: IntakeDraftCard[]; expiredCount: number }> {
  try {
    const db = await openDB();
    const rawItems = await new Promise<IntakeDraftCard[]>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.getAll();
      req.onsuccess = () => resolve((req.result as IntakeDraftCard[]) ?? []);
      req.onerror = () => reject(req.error);
    });
    db.close();
    const { cleaned, expiredCount } = applyTTL(rawItems);
    if (expiredCount > 0) {
      await saveDrafts(cleaned);
    }
    cleaned.sort((a, b) => a.savedAt - b.savedAt);
    return { drafts: cleaned, expiredCount };
  } catch {
    try {
      const raw = localStorage.getItem(FALLBACK_KEY);
      const parsed: IntakeDraftCard[] = raw ? JSON.parse(raw) : [];
      const { cleaned, expiredCount } = applyTTL(parsed);
      return { drafts: cleaned, expiredCount };
    } catch {
      return { drafts: [], expiredCount: 0 };
    }
  }
}

export async function saveDrafts(drafts: IntakeDraftCard[]): Promise<void> {
  const stamped = drafts.map((d) => ({ ...d, savedAt: d.savedAt || Date.now() }));
  try {
    const db = await openDB();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      store.clear();
      for (const item of stamped) {
        store.put(item);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch {
    try {
      localStorage.setItem(FALLBACK_KEY, JSON.stringify(stamped));
    } catch {
      // ignore storage quota errors
    }
  }
}
