import { useMemo } from 'react';
import { renderMarkdownHtml } from '../lib/services';

export function MarkdownView({ markdown }: { markdown: string }) {
  const html = useMemo(() => renderMarkdownHtml(markdown), [markdown]);
  return <div className="dip-md-body" dangerouslySetInnerHTML={{ __html: html }} />;
}
