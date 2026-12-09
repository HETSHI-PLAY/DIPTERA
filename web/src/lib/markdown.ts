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
        parts.push('<ol class="list-decimal pl-5 my-1.5 space-y-1 text-sm">');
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
