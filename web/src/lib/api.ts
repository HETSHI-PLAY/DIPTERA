import { useEffect, useRef } from 'react';
import { getDipteraConfig } from './services';
import type { RepeatOptions, WorkspaceFieldDef, WorkspaceId, WorkspaceSettings } from '../types/diptera';

export const STORAGE_KEY = 'diptera.unified.v3';
export const COLOR_SCHEME_STORAGE_KEY = 'diptera-color-scheme';

export const WORKSPACE_META = {
  asoc: {
    code: 'ASOC',
    subtitle: 'Alpha Reporter',
    defaultBaseUrl: 'http://10.20.100.65:5678',
    defaultFormPath: 'alpha-form',
    defaultIrisBaseUrl: 'https://10.20.100.66',
    defaultCaseIdMode: 'auto_iris' as const,
    defaultTenants: ['wicida', 'instikibali', 'petra', 'praditauniversity', 'sgu', 'ikmicirebon'],
    hasRepeating: true,
    hasIrisAuto: true,
  },
  soc: {
    code: 'SOC',
    subtitle: 'Charlie Reporter',
    defaultBaseUrl: 'http://10.20.100.134:5678',
    defaultFormPath: 'Job-Creator',
    defaultIrisBaseUrl: '',
    defaultCaseIdMode: 'manual' as const,
    defaultTenants: ['petra', 'praditauniversity', 'wicida', 'instikibali', 'ikmicirebon', 'sgu'],
    hasRepeating: false,
    hasIrisAuto: false,
  },
};

export const DEFAULT_REPEAT_OPTIONS: RepeatOptions = {
  createIrisCase: false,
  updateIrisSummary: true,
  requireApproval: true,
  sendEmailPdf: true,
  uploadGdoc: true,
  appendSheet: true,
  returnMarkdown: true,
};

export const REPEAT_PRESETS: Record<string, RepeatOptions> = {
  md_only: {
    createIrisCase: false,
    updateIrisSummary: false,
    requireApproval: false,
    sendEmailPdf: false,
    uploadGdoc: false,
    appendSheet: false,
    returnMarkdown: true,
  },
  gdoc_sheet: {
    createIrisCase: false,
    updateIrisSummary: false,
    requireApproval: false,
    sendEmailPdf: false,
    uploadGdoc: true,
    appendSheet: true,
    returnMarkdown: true,
  },
  update_iris: {
    createIrisCase: false,
    updateIrisSummary: true,
    requireApproval: true,
    sendEmailPdf: true,
    uploadGdoc: true,
    appendSheet: true,
    returnMarkdown: true,
  },
};

export const DEFAULT_OLLAMA_PARAMS = {
  temperature: 0.1,
  numCtx: 12288,
  numPredict: 4096,
  topP: 0.85,
  topK: 20,
  repeatPenalty: 1.05,
  microBatchSize: 8,
  timeoutSec: 120,
  keepAlive: '2m',
  think: false,
  useJsonSchema: true,
};

export const EXCLUSION_TARGET_OPTIONS = [
  { value: 'path', label: 'URL Path / URI' },
  { value: 'full_log', label: 'Full Log' },
  { value: 'rule_description', label: 'Rule Description' },
  { value: 'agent_name', label: 'Agent Name' },
  { value: 'user_agent', label: 'User-Agent' },
  { value: 'src_ip', label: 'Source IP' },
  { value: 'rule_id', label: 'Rule ID' },
];

export const EXCLUSION_MODE_OPTIONS = [
  { value: 'wildcard', label: 'Wildcard (*)' },
  { value: 'contains', label: 'Contains' },
  { value: 'starts_with', label: 'Starts With' },
  { value: 'exact', label: 'Exact' },
  { value: 'regex', label: 'Regex' },
];

export function safeJson<T = any>(text: string): T | null {
  try {
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}

export function wsServerCfg(ws: WorkspaceId): any {
  const cfg = getDipteraConfig();
  if (cfg.workspaces && cfg.workspaces[ws]) return cfg.workspaces[ws];
  return ws === 'asoc' ? cfg : {};
}

export function buildDefaultFields(ws: WorkspaceId): WorkspaceFieldDef[] {
  const sc = wsServerCfg(ws);
  const meta = WORKSPACE_META[ws];
  const tenants = Array.isArray(sc.tenantOptions) && sc.tenantOptions.length ? sc.tenantOptions : meta.defaultTenants;
  return [
    {
      key: 'field-0',
      label: 'Nomor Tiket',
      type: 'text',
      placeholder: ws === 'soc' ? 'Mis. 10101' : 'Mis. 30073',
      role: 'ticket',
    },
    {
      key: 'field-1',
      label: 'Tenant / Organisasi',
      type: 'select',
      options: tenants.slice(),
      role: 'tenant',
    },
    {
      key: 'field-2',
      label: 'IRIS Case ID',
      type: 'text',
      required: ws === 'soc',
      placeholder: 'Contoh: #412',
      role: 'caseId',
    },
    {
      key: 'field-3',
      label: 'Raw Alert JSON',
      type: 'textarea',
      required: true,
      json: true,
      placeholder: 'Tempel alert JSON atau NDJSON…',
      role: 'alert',
    },
  ];
}

export function buildDefaultSettings(ws: WorkspaceId): WorkspaceSettings {
  const sc = wsServerCfg(ws);
  const meta = WORKSPACE_META[ws];
  const baseUrl = typeof sc.baseUrl === 'string' && sc.baseUrl.trim()
    ? sc.baseUrl.trim().replace(/\/+$/, '')
    : meta.defaultBaseUrl;
  const formPath = typeof sc.formPath === 'string' && sc.formPath.trim()
    ? sc.formPath.trim()
    : meta.defaultFormPath;
  const irisBaseUrl = typeof sc.irisBaseUrl === 'string' && sc.irisBaseUrl.trim()
    ? sc.irisBaseUrl.trim().replace(/\/+$/, '')
    : meta.defaultIrisBaseUrl;
  const caseIdMode = meta.hasIrisAuto
    ? (sc.caseIdMode === 'manual' ? 'manual' : 'auto_iris')
    : 'manual';

  return {
    baseUrl,
    formPath,
    irisBaseUrl,
    caseIdMode,
    submitMode: 'sequential',
    timeoutMin: 30,
    autoNumber: true,
    autoCollapse: true,
    autoResume: true,
    rewriteHost: true,
    desktopNotify: false,
    fields: buildDefaultFields(ws),
  };
}

export function joinUrl(base: string, suffix: string): string {
  return String(base || '').replace(/\/+$/, '') + '/' + String(suffix || '').replace(/^\/+/, '');
}

export function formatCaseIdBadge(val: string | number | null | undefined): string {
  const s = String(val ?? '').trim();
  if (!s) return '';
  return s.startsWith('#') ? s : '#' + s;
}

export function irisCaseLink(caseId: string | number | null | undefined, irisBaseUrl: string): string | null {
  const clean = String(caseId ?? '').trim().replace(/^#/, '');
  const base = String(irisBaseUrl || '').trim().replace(/\/+$/, '');
  if (!clean || !base) return null;
  return `${base}/case?cid=${encodeURIComponent(clean)}`;
}

export function fmtWib(iso: string | number | Date | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  try {
    return new Intl.DateTimeFormat('id-ID', {
      timeZone: 'Asia/Jakarta',
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(d) + ' WIB';
  } catch {
    return d.toISOString().slice(0, 16).replace('T', ' ');
  }
}

export function toLocalDatetimeValue(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function effectiveCallbackUrl(ws: WorkspaceId): string {
  const sc = wsServerCfg(ws);
  if (typeof sc.callbackUrl === 'string' && sc.callbackUrl.trim()) {
    return sc.callbackUrl.trim();
  }
  return window.location.origin + '/api/n8n-callback';
}

export function formatPhaseLabel(ws?: { phaseMessage?: string; totalChunks?: number; processedChunks?: number }): string {
  const msg = String(ws?.phaseMessage || 'Memproses…').trim();
  const totalChunks = Number(ws?.totalChunks || 0);
  if (totalChunks > 0 && !/\bbatch\s+\d+\/\d+/i.test(msg)) {
    return `${msg} (batch ${ws?.processedChunks || 0}/${totalChunks})`;
  }
  return msg;
}

export function useVisibilityPolling(callback: () => void, intervalMs: number, enabled: boolean) {
  const cbRef = useRef(callback);
  cbRef.current = callback;

  useEffect(() => {
    if (!enabled || intervalMs <= 0) return;
    let id: number | null = null;

    const start = () => {
      if (id !== null) window.clearInterval(id);
      if (document.visibilityState === 'visible') {
        id = window.setInterval(() => cbRef.current(), intervalMs);
      }
    };

    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        cbRef.current();
        start();
      } else if (id !== null) {
        window.clearInterval(id);
        id = null;
      }
    };

    start();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      if (id !== null) window.clearInterval(id);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [intervalMs, enabled]);
}
