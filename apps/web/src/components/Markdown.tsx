'use client';
import { memo, useRef, useState, type ReactNode } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Icon } from './icons';

import { AnswerTable } from './chat/AnswerTable';
import { normalizeAlignedTables } from './chat/alignedTables';

function Snippet({ children }: { children?: ReactNode }) {
  const ref = useRef<HTMLPreElement>(null);
  const [state, setState] = useState('Copy code');
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(ref.current?.textContent ?? '');
      setState('Copied');
    } catch { setState('Copy unavailable'); }
    setTimeout(() => setState('Copy code'), 1800);
  };
  return (
    <div className="relative">
      <pre ref={ref} className="!pt-10">{children}</pre>
      <button type="button" className="absolute right-3 top-2 inline-flex items-center gap-1 text-xs text-muted hover:text-fg" onClick={copy}>
        <Icon name={state === 'Copied' ? 'check' : 'copy'} size={13} />{state}
      </button>
    </div>
  );
}

const components: Components = {
  a: ({ href, children }) => href ? <a href={href} target="_blank" rel="noopener noreferrer nofollow">{children}</a> : <>{children}</>,
  // Do not fetch remote tracking images embedded in an agent's answer.
  img: ({ alt }) => alt ? <span className="text-muted">{alt}</span> : null,
  table: AnswerTable,
  pre: Snippet,
};

// Avoid creating chart controls for partial rows as tokens arrive.
const streaming: Components = { ...components, table: ({ children }) => (
  <div className="overflow-auto"><table className="plain-answer">{children}</table></div>
) };

export const Markdown = memo(function Markdown({ text, live }: { text: string; live?: boolean }) {
  return (
    <div className="md min-w-0">
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={live ? streaming : components}>{normalizeAlignedTables(text)}</ReactMarkdown>
    </div>
  );
});
