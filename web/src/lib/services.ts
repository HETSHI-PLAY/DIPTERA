declare global {
  interface Window {
    DIPTERA_CONFIG?: any;
    IrisExtract?: {
      parse: (html: string) => any;
      stripTags: (html: string) => string;
      looksLikeError: (html: string) => boolean;
      resolveResultUrl: (waitingUrl: string, baseUrl: string, rewriteHost?: boolean) => string;
      execIdFromWaitingUrl: (waitingUrl: string) => string | null;
    };
    IrisNumbering?: {
      lastNumber: (val: string) => { value: number } | null;
      nextValue: (val: string) => string | null;
      computeQueueTickets: (
        cards: Array<{ id: string; mode?: string; status: string; ticketAuto?: boolean; values: Record<string, string> }>,
        ticketsByTenant: Record<string, string>,
        opts?: { autoNumber?: boolean; ticketKey?: string; tenantKey?: string },
      ) => string[];
    };
    AlphaMarkdown?: {
      escapeHtml: (s: string) => string;
      renderMarkdown: (md: string) => string;
    };
  }
}

export function getDipteraConfig(): any {
  return window.DIPTERA_CONFIG || {};
}

export function getExtract() {
  return window.IrisExtract;
}

export function getNumbering() {
  return window.IrisNumbering;
}

export function renderMarkdownHtml(md: string): string {
  if (window.AlphaMarkdown?.renderMarkdown) {
    return window.AlphaMarkdown.renderMarkdown(md || '');
  }
  return String(md || '').replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c] || c));
}
