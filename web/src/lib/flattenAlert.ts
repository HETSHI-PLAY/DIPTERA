export interface FlattenedField {
  key: string;
  value: string;
  typeGlyph: string;
}

export function flattenWazuhDoc(raw: unknown, alertId?: string): FlattenedField[] {
  const entries: FlattenedField[] = [];
  if (alertId) entries.push({ key: '_id', value: String(alertId), typeGlyph: 't' });
  const src = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};

  function walk(obj: unknown, prefix: string) {
    if (obj === null || obj === undefined) {
      entries.push({ key: prefix, value: String(obj), typeGlyph: 't' });
      return;
    }
    if (Array.isArray(obj)) {
      const scalarOnly = obj.every((v) => v === null || typeof v !== 'object');
      if (scalarOnly) {
        entries.push({ key: prefix, value: obj.map((v) => String(v)).join(', '), typeGlyph: 'a' });
      } else {
        obj.forEach((item, idx) => walk(item, `${prefix}[${idx}]`));
      }
      return;
    }
    if (typeof obj === 'object') {
      const keys = Object.keys(obj as Record<string, unknown>).sort();
      if (!keys.length && prefix) {
        entries.push({ key: prefix, value: '{}', typeGlyph: 't' });
        return;
      }
      for (const k of keys) {
        const nextKey = prefix ? `${prefix}.${k}` : k;
        walk((obj as Record<string, unknown>)[k], nextKey);
      }
      return;
    }
    const typeGlyph = typeof obj === 'number' ? '#' : typeof obj === 'boolean' ? '?' : 't';
    entries.push({ key: prefix, value: String(obj), typeGlyph });
  }

  walk(src, '');
  return entries.filter((e) => e.key);
}

export function normalizeSubAlertRow(al: any, tenantFallback = '—') {
  const raw = al?.raw_wazuh_alert || {};
  const lv = Number(raw.rule?.level || 0);
  const sev = lv >= 15 ? 'Critical' : lv >= 12 ? 'High' : lv >= 7 ? 'Medium' : 'Low';
  return {
    alert_id: al.alert_id,
    timestamp: raw['@timestamp'] || raw.timestamp || raw.ts || null,
    tenant: tenantFallback || raw.agent?.labels?.tenant || '—',
    agent_name: raw.agent?.name || '—',
    rule_id: String(raw.rule?.id || '—'),
    rule_level: lv,
    severity_label: sev,
    rule_description: raw.rule?.description || '—',
    src_ip: raw.data?.srcip || raw.data?.src_ip || raw.data?.win?.eventdata?.ipAddress || '—',
    path: raw.data?.url || raw.data?.uri || raw.data?.http?.url || '',
    http_status: String(raw.data?.http_status || raw.data?.status || raw.data?.http?.status_code || ''),
    full_log: String(raw.full_log || ''),
    raw_wazuh_alert: raw,
  };
}
