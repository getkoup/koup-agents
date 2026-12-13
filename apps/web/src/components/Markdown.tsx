'use client';
import { Children, memo, useRef, useState, type ReactNode } from 'react';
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

// Preserve the saved answer and literal code. Only translate a diagnostic
// prefix when the agent put it at the start of a prose paragraph.
function Paragraph({ children }: { children?: ReactNode }) {
  const parts = Children.toArray(children);
  const first = parts[0];
  const note = typeof first === 'string' && /^DATA_GAP:\s+/.test(first);
  return <p className={note ? 'whitespace-pre-line text-[14px] text-muted [&_br]:hidden' : 'whitespace-pre-line [&_br]:hidden'}>
    {note ? <><strong>Data note. </strong>{first.replace(/^DATA_GAP:\s+/, '')}{parts.slice(1)}</> : children}
  </p>;
}

const components: Components = {
  a: ({ href, children }) => href ? <a href={href} target="_blank" rel="noopener noreferrer nofollow">{children}</a> : <>{children}</>,
  // Do not fetch remote tracking images embedded in an agent's answer.
  img: ({ alt }) => alt ? <span className="text-muted">{alt}</span> : null,
  // Markdown includes a newline after a hard break. Preserve soft line
  // breaks as well, without rendering the hard ones twice.
  p: Paragraph,
  table: ({ children }) => <AnswerTable plain>{children}</AnswerTable>,
  pre: Snippet,
};

// Only the artifact panel can request analysis controls. The same Markdown
// stays readable during streaming and in ordinary, completed chat messages.
const panel: Components = { ...components, table: AnswerTable };

type MarkdownProps = { text: string; live?: boolean; artifact?: 'inline' | 'minimized' | 'panel' };

export const Markdown = memo(function Markdown({ text, live, artifact }: MarkdownProps) {
  // A standalone "4." is a complete answer. CommonMark would turn it into
  // an empty ordered list, leaving no selectable or accessible text.
  if (/^\d+[.)]$/.test(text.trim())) return <div className="md min-w-0"><p>{text.trim()}</p></div>;
  const prose = artifact && artifact !== 'panel' ? artifactProse(text, live) : undefined;
  const minimized = artifact === 'minimized';
  return (
    <div className="md min-w-0">
      {artifact === 'inline' && prose?.generated && <p>{prose.text}</p>}
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={artifact === 'panel' && !live ? panel : components}
        disallowedElements={minimized ? ['table', 'pre'] : undefined}>
        {minimized && prose ? prose.text : normalizeAlignedTables(text)}
      </ReactMarkdown>
    </div>
  );
});
