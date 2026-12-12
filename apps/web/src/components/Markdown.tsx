'use client';
import { memo, useRef, useState, type ReactNode } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Icon } from './icons';

import { AnswerTable } from './chat/AnswerTable';
import { artifactProse } from './chat/artifactProse';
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
  // Markdown includes a newline after a hard break. Preserve soft line
  // breaks as well, without rendering the hard ones twice.
  p: ({ children }) => <p className="whitespace-pre-line [&_br]:hidden">{children}</p>,
  table: AnswerTable,
  pre: Snippet,
};

// Avoid creating chart controls for partial rows as tokens arrive.
const streaming: Components = { ...components, table: ({ children }) => <AnswerTable live>{children}</AnswerTable> };

type MarkdownProps = { text: string; live?: boolean; artifact?: 'inline' | 'minimized' };

export const Markdown = memo(function Markdown({ text, live, artifact }: MarkdownProps) {
  const prose = artifact && artifactProse(text, live);
  const minimized = artifact === 'minimized';
  return (
    <div className="md min-w-0">
      {artifact === 'inline' && prose?.generated && <p>{prose.text}</p>}
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={live ? streaming : components}
        disallowedElements={minimized ? ['table', 'pre'] : undefined}>
        {minimized && prose ? prose.text : normalizeAlignedTables(text)}
      </ReactMarkdown>
    </div>
  );
});
