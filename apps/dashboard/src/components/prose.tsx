'use client';

import { memo } from 'react';
import Markdown, { type Components, type Options } from 'react-markdown';
import rehypeHighlight from 'rehype-highlight';
import rehypeKatex from 'rehype-katex';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import { disguised, keepLineBreaks, prepare, safeUrl, textOf } from '@/lib/chat-text';
import { Copy } from './copy';
import { Diagram } from './diagram';

const remark: Options['remarkPlugins'] = [
  remarkGfm,
  [remarkMath, { singleDollarTextMath: false }],
  keepLineBreaks,
];
const rehype: Options['rehypePlugins'] = [
  [rehypeKatex, { errorColor: 'inherit', strict: 'ignore' }],
  rehypeHighlight,
];

const heading = ({ children }: { children?: React.ReactNode }) => (
  <p role="heading" aria-level={3} className="pt-2 text-[1.05em] font-semibold first:pt-0">
    {children}
  </p>
);

const link: Components['a'] = ({ href, children, node }) => {
  if (!href) return <>{children}</>;
  const real = disguised(textOf(node), href);
  return (
    <>
      <a
        href={href}
        target="_blank"
        rel="noopener noreferrer nofollow"
        referrerPolicy="no-referrer"
        className="underline decoration-faint underline-offset-2 hover:decoration-fg"
      >
        {children}
      </a>
      {real && <span className="text-muted"> ({real})</span>}
    </>
  );
};

const block =
  (live: boolean): Components['pre'] =>
  ({ node, children }) => {
    const code = node?.children[0];
    const names = code?.type === 'element' ? code.properties.className : null;
    const language = Array.isArray(names)
      ? names
          .map(String)
          .find((n) => n.startsWith('language-'))
          ?.slice(9)
      : undefined;
    const text = textOf(node).replace(/\n$/, '');
    const shown = (
      <div className="rounded-xl bg-raised/70">
        <div className="flex h-9 items-center justify-between pr-2 pl-4 text-xs text-muted">
          <span className="truncate">{language}</span>
          <Copy text={text} label="Copy code" />
        </div>
        <pre
          tabIndex={0}
          dir="ltr"
          className="overflow-x-auto rounded-b-xl px-4 pb-3.5 font-mono text-ui leading-relaxed focus-visible:outline-2 focus-visible:outline-fg [&>code]:bg-transparent [&>code]:p-0 [&>code]:text-[1em]"
        >
          {children}
        </pre>
      </div>
    );
    return language === 'mermaid' && !live ? <Diagram code={text}>{shown}</Diagram> : shown;
  };

const components = (live: boolean): Components => ({
  h1: heading,
  h2: heading,
  h3: heading,
  h4: heading,
  h5: heading,
  h6: heading,
  a: link,
  // Never fetched: a picture from elsewhere would tell its server who reads the chat.
  img: ({ src, alt }) =>
    typeof src === 'string' && src ? (
      <a
        href={src}
        target="_blank"
        rel="noopener noreferrer nofollow"
        referrerPolicy="no-referrer"
        className="underline decoration-faint underline-offset-2 hover:decoration-fg"
      >
        {alt || 'Picture'} ({new URL(src).hostname})
      </a>
    ) : (
      <>{alt}</>
    ),
  p: ({ children, node }) => (
    <p dir="auto" className={/^["“]/.test(textOf(node)) ? 'hang' : undefined}>
      {children}
    </p>
  ),
  ul: ({ children, className }) => (
    <ul
      dir="auto"
      className={`space-y-1 marker:text-faint ${className?.includes('task-list') ? 'list-none' : 'list-disc ps-5'}`}
    >
      {children}
    </ul>
  ),
  ol: ({ children, start }) => (
    <ol dir="auto" start={start} className="list-decimal space-y-1 ps-6 marker:text-muted">
      {children}
    </ol>
  ),
  li: ({ children }) => <li className="space-y-1">{children}</li>,
  input: ({ checked }) => (
    <input
      type="checkbox"
      checked={!!checked}
      readOnly
      disabled
      aria-label={checked ? 'Done' : 'Not done'}
      className="me-1.5 align-[-2px] accent-fg"
    />
  ),
  blockquote: ({ children }) => (
    <blockquote dir="auto" className="space-y-3 border-s-2 border-line-strong ps-4 text-muted">
      {children}
    </blockquote>
  ),
  hr: () => <hr className="border-line" />,
  strong: ({ children }) => <strong className="font-semibold">{children}</strong>,
  code: ({ children, className }) => (
    <code className={`rounded bg-raised px-1 py-0.5 font-mono text-[0.87em] ${className ?? ''}`}>
      {children}
    </code>
  ),
  pre: block(live),
  table: ({ children }) => (
    <div
      tabIndex={0}
      role="region"
      aria-label="Table"
      className="overflow-x-auto focus-visible:outline-2 focus-visible:outline-fg"
    >
      <table className="w-full border-collapse text-[0.94em] [overflow-wrap:normal]">
        {children}
      </table>
    </div>
  ),
  th: ({ children, style }) => (
    <th
      dir="auto"
      style={style}
      className="border-b border-line-strong py-2 pe-5 last:pe-0 text-start font-semibold"
    >
      {children}
    </th>
  ),
  td: ({ children, style }) => (
    <td dir="auto" style={style} className="border-b border-line py-2 pe-5 last:pe-0 align-top">
      {children}
    </td>
  ),
});
const FINAL = components(false);
const LIVE = components(true);

/**
 * What an AI wrote. It is untrusted: HTML in it stays text, links open pages or mail only and show
 * where they really go. `live`: more is coming, so what is half there is not drawn yet.
 */
export const Prose = memo(function Prose({ text, live = false }: { text: string; live?: boolean }) {
  return (
    <div className="space-y-3.5 [overflow-wrap:anywhere]">
      <Markdown
        remarkPlugins={remark}
        rehypePlugins={rehype}
        urlTransform={safeUrl}
        components={live ? LIVE : FINAL}
      >
        {prepare(text, live)}
      </Markdown>
    </div>
  );
});
