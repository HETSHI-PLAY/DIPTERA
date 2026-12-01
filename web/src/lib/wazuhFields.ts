import { flattenWazuhDoc } from './flattenAlert';

export const LIVE_FIELDS_KEY = 'diptera.liveFields';
export const INSP_FIELDS_KEY = 'diptera.inspectorFields';

export const DEFAULT_LIVE_FIELDS = ['rule_description', 'agent_name', 'tenant', 'status'];
export const DEFAULT_INSP_FIELDS = ['rule_description', 'agent_name', 'src_ip', 'path'];

export interface WazuhFieldCatalogItem {
  key: string;
  label: string;
  aliases?: string[];
  mono?: boolean;
  liveOnly?: boolean;
}

export const WAZUH_FIELD_CATALOG: WazuhFieldCatalogItem[] = [
  { key: 'rule_description', label: 'rule.description', aliases: ['rule.description'] },
  { key: 'rule_id', label: 'rule.id', aliases: ['rule.id'], mono: true },
  { key: 'rule_level', label: 'rule.level', aliases: ['rule.level'] },
  { key: 'agent_name', label: 'agent.name', aliases: ['agent.name'] },
  { key: 'tenant', label: 'tenant', aliases: ['agent.labels.tenant'] },
  { key: 'src_ip', label: 'data.srcip', aliases: ['data.srcip', 'data.src_ip'], mono: true },
  { key: 'path', label: 'data.url / path', aliases: ['data.url', 'data.uri', 'data.http.url'], mono: true },
  { key: 'http_status', label: 'http.status', aliases: ['data.http_status', 'data.status', 'data.http.status_code'], mono: true },
  { key: 'full_log', label: 'full_log', aliases: ['full_log'], mono: true },
  { key: 'status', label: 'status', liveOnly: true },
];

export function isBlockedColumnKey(key: string): boolean {
  return key === '_id' || key === 'alert_id';
}

export function normalizeColumnKey(colKey: string): string {
  const clean = String(colKey || '').trim();
  const meta = WAZUH_FIELD_CATALOG.find((m) => m.key === clean || (m.aliases || []).includes(clean));
  return meta ? meta.key : clean;
}

export function isColumnActive(activeCols: string[], fieldKey: string): boolean {
  if (activeCols.includes(fieldKey)) return true;
  const normalized = normalizeColumnKey(fieldKey);
  if (activeCols.includes(normalized)) return true;
  return activeCols.some((c) => {
    const meta = WAZUH_FIELD_CATALOG.find((m) => m.key === c);
    return Boolean(meta?.aliases?.includes(fieldKey));
  });
}

export function loadStoredFields(storageKey: string, fallback: string[]): string[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(storageKey) || 'null');
    if (Array.isArray(parsed) && parsed.length) {
      const filtered = parsed
        .filter((k): k is string => typeof k === 'string' && Boolean(k.trim()) && !isBlockedColumnKey(k.trim()))
        .map((k) => k.trim());
      if (filtered.length) return filtered;
    }
  } catch {}
  return fallback.slice();
}

export function saveStoredFields(storageKey: string, fields: string[]): void {
  try {
    localStorage.setItem(storageKey, JSON.stringify(fields));
  } catch {}
}

export function getDotPathValue(obj: unknown, dotPath: string): string {
  if (!obj || typeof obj !== 'object' || !dotPath) return '';
  const parts = String(dotPath).split('.');
  let cur: unknown = obj;
  for (const p of parts) {
    if (cur == null || typeof cur !== 'object') return '';
    cur = (cur as Record<string, unknown>)[p];
  }
  if (cur == null) return '';
  if (Array.isArray(cur)) {
    return cur.every((v) => v === null || typeof v !== 'object')
      ? cur.map((v) => String(v)).join(', ')
      : JSON.stringify(cur);
  }
  return typeof cur === 'object' ? JSON.stringify(cur) : String(cur);
}

export function resolveFieldValue(row: any, key: string): string {
  const raw = row?.raw_wazuh_alert || row || {};
  if (key === 'rule_description' || key === 'rule.description') {
    return row?.rule_description || raw?.rule?.description || '—';
  }
  if (key === 'rule_id' || key === 'rule.id') {
    return row?.rule_id || raw?.rule?.id || '—';
  }
  if (key === 'rule_level' || key === 'rule.level') {
    const lv = row?.rule_level ?? raw?.rule?.level;
    return lv != null && lv !== '' ? `${row?.severity_label || ''} (${lv})`.trim() : '—';
  }
  if (key === 'agent_name' || key === 'agent.name') {
    return row?.agent_name || raw?.agent?.name || '—';
  }
  if (key === 'tenant' || key === 'agent.labels.tenant') {
    return row?.tenant || raw?.agent?.labels?.tenant || '—';
  }
  if (key === 'src_ip' || key === 'data.srcip' || key === 'data.src_ip') {
    return (row?.src_ip && row.src_ip !== '—' ? row.src_ip : '') || raw?.data?.srcip || raw?.data?.src_ip || '—';
  }
  if (key === 'path' || key === 'data.url') {
    return row?.path || raw?.data?.url || raw?.data?.uri || raw?.data?.http?.url || '—';
  }
  if (key === 'http_status' || key === 'data.http_status' || key === 'data.status') {
    return row?.http_status || raw?.data?.http_status || raw?.data?.status || raw?.data?.http?.status_code || '—';
  }
  if (key === 'full_log') {
    return row?.full_log || raw?.full_log || '—';
  }
  if (key === 'status') {
    return row?.status_label || '—';
  }
  return getDotPathValue(raw, key) || getDotPathValue(row, key) || '—';
}

export function getFieldLabel(key: string): string {
  const meta = WAZUH_FIELD_CATALOG.find((c) => c.key === key || (c.aliases || []).includes(key));
  return meta ? meta.label : key;
}

export function isMonoField(key: string): boolean {
  const meta = WAZUH_FIELD_CATALOG.find((c) => c.key === key || (c.aliases || []).includes(key));
  return Boolean(meta?.mono) || key.includes('ip') || key.includes('url') || key.includes('id') || key.includes('log');
}

export function formatDiscoverTime(ts: string | number | Date | null | undefined): string {
  if (!ts) return '—';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return String(ts);
  try {
    const parts = new Intl.DateTimeFormat('id-ID', {
      timeZone: 'Asia/Jakarta',
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }).formatToParts(d);
    const get = (t: string) => parts.find((p) => p.type === t)?.value || '';
    return `${get('day')} ${get('month')} ${get('year')} @ ${get('hour')}:${get('minute')}:${get('second')}`;
  } catch {
    return d.toISOString();
  }
}

export function collectDiscoveredFieldKeys(rows: any[], limit = 80): string[] {
  const catalogKeys = new Set<string>();
  for (const item of WAZUH_FIELD_CATALOG) {
    catalogKeys.add(item.key);
    for (const alias of item.aliases || []) catalogKeys.add(alias);
  }
  const found = new Set<string>();
  for (const row of rows.slice(0, 20)) {
    const raw = row?.raw_wazuh_alert || row;
    const flat = flattenWazuhDoc(raw, row?.alert_id || row?._id);
    for (const f of flat) {
      if (isBlockedColumnKey(f.key) || catalogKeys.has(f.key)) continue;
      found.add(f.key);
      if (found.size >= limit) break;
    }
    if (found.size >= limit) break;
  }
  return Array.from(found).sort();
}
