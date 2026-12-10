import type { CounterSnapshot } from './api';
import type { IntakeDraftCard } from './draftsDb';

const TENANT_ALIASES: Record<string, string[]> = {
  praditauniversity: ['praditauniversity', 'pradita', 'pradita university', 'pradita-university'],
  ikmicirebon: ['ikmicirebon', 'ikmi', 'ikmi cirebon', 'ikmi-cirebon'],
  instikibali: ['instikibali', 'instiki', 'instiki bali', 'instiki-bali'],
  petra: ['petra'],
  sgu: ['sgu'],
  wicida: ['wicida'],
};

function compactKey(raw: string): string {
  return raw.trim().toLowerCase().replace(/[\s_-]+/g, '');
}

export function canonicalTenantKey(raw: string): string {
  const comp = compactKey(raw);
  for (const [canon, aliases] of Object.entries(TENANT_ALIASES)) {
    if (comp === canon || aliases.some((a) => compactKey(a) === comp)) {
      return canon;
    }
  }
  return comp;
}

export function formatIrisID(id?: string): string {
  const s = (id ?? '').trim().replace(/^#+/, '');
  return s ? `#${s}` : '-';
}

export function nextNumericValue(value: string): string | null {
  const s = (value || '').trim();
  const matches = [...s.matchAll(/\d+/g)];
  if (matches.length === 0) return null;
  const last = matches[matches.length - 1];
  const idx = last.index ?? 0;
  const numStr = last[0];
  const parsed = Number.parseInt(numStr, 10);
  if (!Number.isFinite(parsed) || parsed < 0) return null;
  const nextStr = String(parsed + 1).padStart(numStr.length, '0');
  return s.slice(0, idx) + nextStr + s.slice(idx + numStr.length);
}

export function lookupTenantLastTicket(
  ticketsByTenant: Record<string, string> | undefined,
  tenantKey: string,
  tenantLabel?: string,
): string {
  if (!ticketsByTenant) return '';
  const candidates = [tenantKey, tenantLabel ?? ''].filter((x) => x.trim() !== '');
  for (const cand of candidates) {
    if (ticketsByTenant[cand]?.trim()) return ticketsByTenant[cand].trim();
  }
  const wantCanon = canonicalTenantKey(tenantKey || tenantLabel || '');
  for (const [k, v] of Object.entries(ticketsByTenant)) {
    const val = (v ?? '').trim();
    if (!val) continue;
    if (k.trim().toLowerCase() === tenantKey.trim().toLowerCase() || canonicalTenantKey(k) === wantCanon) {
      return val;
    }
  }
  return '';
}

export function recomputeDraftAutoNumbers(
  drafts: IntakeDraftCard[],
  counters: CounterSnapshot | undefined,
  workspace: 'asoc' | 'soc',
  tenants: Array<{ key: string; label: string }>,
  skipCardId?: string,
): IntakeDraftCard[] {
  const tenantCursors = new Map<string, string>();
  const ticketsMap = counters?.ticketsByTenant ?? {};
  let socCaseCursor = (counters?.lastIrisCaseId ?? '').trim();

  let changed = false;
  const nextDrafts = drafts.map((card) => {
    const nextCard = { ...card };
    const effectiveMode = workspace === 'soc' ? 'reporting' : card.mode;
    const tKey = (card.tenant || '').trim();

    if (effectiveMode === 'reporting') {
      if (!tKey) {
        if (card.ticketAuto !== false && card.ticketNumber !== '') {
          nextCard.ticketNumber = '';
          changed = true;
        }
      } else {
        const tLabel = tenants.find((t) => t.key === tKey)?.label;
        const canon = canonicalTenantKey(tKey);
        if (!tenantCursors.has(canon)) {
          const baseline = lookupTenantLastTicket(ticketsMap, tKey, tLabel);
          if (baseline) tenantCursors.set(canon, baseline);
        }

        if (card.id === skipCardId || card.ticketAuto === false) {
          const manualVal = card.ticketNumber.trim();
          if (manualVal) tenantCursors.set(canon, manualVal);
        } else {
          const curBaseline = tenantCursors.get(canon);
          const computed = curBaseline ? nextNumericValue(curBaseline) : null;
          if (computed) {
            tenantCursors.set(canon, computed);
            if (card.ticketNumber !== computed || !card.ticketAuto) {
              nextCard.ticketNumber = computed;
              nextCard.ticketAuto = true;
              nextCard.autoNumber = true;
              changed = true;
            }
          }
        }
      }
    }

    if (workspace === 'soc') {
      if (card.id === skipCardId || card.caseIdAuto === false) {
        const manualCid = card.irisCaseId.trim();
        if (manualCid) socCaseCursor = manualCid;
      } else if (socCaseCursor) {
        const nextCid = nextNumericValue(socCaseCursor);
        if (nextCid) {
          socCaseCursor = nextCid;
          if (card.irisCaseId !== nextCid || !card.caseIdAuto) {
            nextCard.irisCaseId = nextCid;
            nextCard.caseIdAuto = true;
            changed = true;
          }
        }
      }
    }

    return nextCard;
  });

  return changed ? nextDrafts : drafts;
}
