const IPV4_RE = /\b(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)\b/g;

export function escapeHTML(s: string): string {
  return s
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function renderInline(raw: string): string {
  let out = escapeHTML(raw);
  out = out.replace(/`([^`]+?)`/g, '<code class="px-1 py-0.5 rounded bg-[var(--control)] text-[var(--text)] font-mono-tabular text-xs">$1</code>');
  out = out.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
  out = out.replace(/\*([^*]+?)\*/g, '<em>$1</em>');
  return out;
}

function renderTable(rows: string[]): string {
  if (rows.length === 0) return '';
  const parseCells = (line: string) =>
    line
      .replace(/^\|/, '')
      .replace(/\|$/, '')
      .split('|')
      .map((c) => c.trim());
  const isSep = (line: string) => /^[\s|:-]+$/.test(line);

  const hasHeader = rows.length > 1 && isSep(rows[1]);
  let html = '<div class="overflow-x-auto my-3"><table class="w-full border-collapse text-xs">';

  if (hasHeader) {
    html += '<thead><tr>';
    for (const c of parseCells(rows[0])) {
      html += `<th class="border border-[var(--line)] bg-[var(--shell)] text-[var(--text-2)] font-semibold text-left px-2.5 py-1.5">${renderInline(c)}</th>`;
    }
    html += '</tr></thead>';
  }

  html += '<tbody>';
  for (let i = hasHeader ? 2 : 0; i < rows.length; i++) {
    if (isSep(rows[i])) continue;
    html += '<tr class="hover:bg-[var(--surface-hover)]">';
    for (const c of parseCells(rows[i])) {
      html += `<td class="border border-[var(--line)] px-2.5 py-1.5 align-top text-[var(--text)] break-words">${renderInline(c)}</td>`;
    }
    html += '</tr>';
  }
  html += '</tbody></table></div>';
  return html;
}

// renderSafeMarkdownHTML deterministically renders Diptera incident reports into sanitized HTML
// preserving RAW IP indicators without defanging.
export function renderSafeMarkdownHTML(md: string): string {
  const lines = (md || '').replace(/\r\n/g, '\n').split('\n');
  const parts: string[] = [];
  let inCode = false;
  let inUL = false;
  let inOL = false;

  const closeLists = () => {
    if (inUL) {
      parts.push('</ul>');
      inUL = false;
    }
    if (inOL) {
      parts.push('</ol>');
      inOL = false;
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const t = line.trim();

    if (t.startsWith('```')) {
      closeLists();
      if (!inCode) {
        inCode = true;
        parts.push('<pre class="my-2 p-3 rounded-lg bg-[var(--surface-2)] border border-[var(--line)] font-mono-tabular text-xs overflow-x-auto"><code>');
      } else {
        inCode = false;
        parts.push('</code></pre>');
      }
      continue;
    }
    if (inCode) {
      parts.push(`${escapeHTML(line)}\n`);
      continue;
    }

    if (!t) {
      closeLists();
      continue;
    }
    if (t === '---' || t === '***') {
      closeLists();
      parts.push('<hr class="my-3 border-[var(--line)]" />');
      continue;
    }
    if (t.startsWith('### ')) {
      closeLists();
      parts.push(`<h3 class="text-sm font-bold text-[var(--text-2)] mt-3 mb-1">${renderInline(t.slice(4))}</h3>`);
      continue;
    }
    if (t.startsWith('## ')) {
      closeLists();
      parts.push(`<h2 class="text-base font-bold text-[var(--text)] mt-4 mb-1.5 border-b border-[var(--line)] pb-1">${renderInline(t.slice(3))}</h2>`);
      continue;
    }
    if (t.startsWith('# ')) {
      closeLists();
      parts.push(`<h1 class="text-lg font-bold text-[var(--ws-accent-text)] mb-2">${renderInline(t.slice(2))}</h1>`);
      continue;
    }

    if (t.startsWith('|') && t.endsWith('|')) {
      closeLists();
      const tbl: string[] = [];
      while (i < lines.length) {
        const lt = lines[i].trim();
        if (!lt.startsWith('|') || !lt.endsWith('|')) {
          i--;
          break;
        }
        tbl.push(lt);
        i++;
      }
      parts.push(renderTable(tbl));
      continue;
    }

    if (t.startsWith('- ') || t.startsWith('* ')) {
      if (inOL) {
        parts.push('</ol>');
        inOL = false;
      }
      if (!inUL) {
        parts.push('<ul class="list-disc pl-5 my-1.5 space-y-1 text-sm">');
        inUL = true;
      }
      parts.push(`<li>${renderInline(t.slice(2))}</li>`);
      continue;
    }

    const olMatch = t.match(/^(\d+)\.\s+(.*)$/);
    if (olMatch) {
      if (inUL) {
        parts.push('</ul>');
        inUL = false;
      }
      if (!inOL) {
        const startNum = Number.parseInt(olMatch[1], 10);
        const startAttr = Number.isFinite(startNum) && startNum > 1 ? ` start="${startNum}"` : '';
        parts.push(`<ol${startAttr} class="list-decimal pl-5 my-1.5 space-y-1 text-sm">`);
        inOL = true;
      }
      parts.push(`<li>${renderInline(olMatch[2])}</li>`);
      continue;
    }

    closeLists();
    parts.push(`<p class="my-1.5 text-sm leading-relaxed text-[var(--text)]">${renderInline(t)}</p>`);
  }

  if (inCode) parts.push('</code></pre>');
  closeLists();
  return parts.join('\n');
}

export function extractIPsFromText(text: string): string[] {
  if (!text) return [];
  const hits = text.match(IPV4_RE) ?? [];
  return Array.from(new Set(hits));
}

export interface CaseIPChip {
  ip: string;
  hits?: number;
  abuseScore?: number;
  country?: string;
  isPrimary?: boolean;
}

function isPrivateIPv4(ip: string): boolean {
  const parts = ip.split('.').map((n) => Number.parseInt(n, 10));
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) return false;
  const [a, b] = parts;
  if (a === 10 || a === 127 || a === 0) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 169 && b === 254) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
}

/**
 * Resolves ranked attacker IP chips for Approval & History headers:
 * 1) Pre-ranked `data.ipIndicators` from backend
 * 2) Pre-ranked `data.sourceIps` array
 * 3) Legacy Section 4.2 IOC table parsed from Markdown (filtering internal/target IPs if external exist)
 * 4) Markdown scan excluding Agent/Target lines, prioritizing public IPs before RFC-1918 IPs
 */
export function resolveCaseAttackerIPs(data: Record<string, unknown> | undefined, mdText: string): CaseIPChip[] {
  const rawIndicators = data?.ipIndicators;
  if (Array.isArray(rawIndicators) && rawIndicators.length > 0) {
    const out: CaseIPChip[] = [];
    const seen = new Set<string>();
    for (const item of rawIndicators) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Record<string, unknown>;
      const ip = String(rec.ip ?? '').trim();
      if (!ip || seen.has(ip)) continue;
      seen.add(ip);
      out.push({
        ip,
        hits: typeof rec.hits === 'number' && rec.hits > 0 ? rec.hits : undefined,
        abuseScore: typeof rec.abuseScore === 'number' ? rec.abuseScore : undefined,
        country: typeof rec.country === 'string' && rec.country ? rec.country : undefined,
        isPrimary: out.length === 0,
      });
    }
    if (out.length > 0) return out;
  }

  const rawSourceIps = data?.sourceIps;
  if (Array.isArray(rawSourceIps) && rawSourceIps.length > 0) {
    const out: CaseIPChip[] = [];
    const seen = new Set<string>();
    for (const item of rawSourceIps) {
      const ip = String(item ?? '').trim();
      if (!ip || seen.has(ip)) continue;
      seen.add(ip);
      out.push({ ip, isPrimary: out.length === 0 });
    }
    if (out.length > 0) return out;
  }

  // Legacy Section 4.2 IOC table parsing
  const lines = (mdText || '').replace(/\r\n/g, '\n').split('\n');
  let inIocSection = false;
  const iocRows: Array<{ ip: string; country?: string; abuseScore: number; isInternalNote: boolean; order: number }> = [];
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].trim();
    if (/INDIKATOR KOMPROMI\s*\(IOC\)/i.test(t)) {
      inIocSection = true;
      continue;
    }
    if (inIocSection && (/^\*\*\d+\./.test(t) || /^\| \* \| Catatan:/i.test(t))) {
      break;
    }
    if (!inIocSection || !t.startsWith('|')) continue;
    const cells = t
      .replace(/^\|/, '')
      .replace(/\|$/, '')
      .split('|')
      .map((c) => c.trim());
    if (cells.length < 4 || /^[-:\s]+$/.test(cells[0]) || /^Tipe IoC$/i.test(cells[0])) continue;
    if (!/^IPv?[46]?$/i.test(cells[0])) continue;
    const ipMatch = cells[1].match(IPV4_RE);
    if (!ipMatch || ipMatch.length === 0) continue;
    const ip = ipMatch[0];
    const geo = cells[2] ?? '';
    const scoreCell = cells[3] ?? '';
    const noteCell = cells[4] ?? '';
    const scoreMatch = scoreCell.match(/(\d+)\s*%/);
    const abuseScore = scoreMatch ? Number.parseInt(scoreMatch[1], 10) : 0;
    const countryMatch = geo.match(/^([A-Za-z]{2})\b/);
    const country = countryMatch ? countryMatch[1].toUpperCase() : undefined;
    const isInternalNote = /Internal\s*\/\s*RFC-1918|IP target sendiri|loopback/i.test(noteCell);
    iocRows.push({ ip, country, abuseScore, isInternalNote, order: iocRows.length });
  }

  if (iocRows.length > 0) {
    const hasPublic = iocRows.some((r) => !r.isInternalNote && !isPrivateIPv4(r.ip));
    const filtered = hasPublic ? iocRows.filter((r) => !r.isInternalNote && !isPrivateIPv4(r.ip)) : iocRows;
    filtered.sort((a, b) => (b.abuseScore !== a.abuseScore ? b.abuseScore - a.abuseScore : a.order - b.order));
    const seen = new Set<string>();
    const out: CaseIPChip[] = [];
    for (const r of filtered) {
      if (seen.has(r.ip)) continue;
      seen.add(r.ip);
      out.push({
        ip: r.ip,
        abuseScore: r.abuseScore > 0 ? r.abuseScore : undefined,
        country: r.country,
        isPrimary: out.length === 0,
      });
    }
    if (out.length > 0) return out;
  }

  // Fallback for unstructured markdown: ignore agent/target header lines and prioritize public IPs
  const filteredLines = lines.filter(
    (ln) => !/\*\*(Nama Agent|Agent Terdampak|IP Target|Target)\*\*/i.test(ln) && !/^\|\s*(Nama Agent|Agent Terdampak|IP Target)/i.test(ln.trim()),
  );
  const rawIPs = extractIPsFromText(filteredLines.join('\n'));
  const pub = rawIPs.filter((ip) => !isPrivateIPv4(ip));
  const sorted = pub.length > 0 ? [...pub, ...rawIPs.filter((ip) => isPrivateIPv4(ip))] : rawIPs;
  return sorted.map((ip, idx) => ({ ip, isPrimary: idx === 0 }));
}
