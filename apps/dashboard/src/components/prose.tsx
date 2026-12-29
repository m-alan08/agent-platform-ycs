'use client';

import type { ChatRef } from '@ycs/protocol';
import { createContext, memo, useContext } from 'react';
import Markdown, { type Components, type Options } from 'react-markdown';
import rehypeHighlight from 'rehype-highlight';
import rehypeKatex from 'rehype-katex';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import { putInBox } from '@/lib/box';
import {
  NOTES,
  disguised,
  drawMarks,
  keepLineBreaks,
  placeFiles,
  prepare,
  refOf,
  safeUrl,
  textOf,
} from '@/lib/chat-text';
import { cx } from '@/lib/format';
import { Copy } from './copy';
import { Diagram } from './diagram';
import { FileRef, type RefPlace } from './file-ref';
import { Arrow } from './steps';
import { Button } from './ui';

const remark: NonNullable<Options['remarkPlugins']> = [
  remarkGfm,
  [remarkMath, { singleDollarTextMath: false }],
  drawMarks,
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

const Named = createContext<{ refs?: ChatRef[] | undefined; place?: RefPlace | undefined }>({});

/** What the AI named, in its place in the text. What is not known is only its words. */
function Ref({ id, label, alone }: { id: string; label: string; alone: boolean }) {
  const { refs, place } = useContext(Named);
  const r = refs?.find((x) => x.id === id);
  switch (r?.kind) {
    case 'file':
      return <FileRef of={r} label={label} alone={alone} place={place} />;
    case 'git':
      return (
        <span className="text-ui text-muted">
          {r.url ? <Outside href={r.url}>{r.name || label}</Outside> : r.name || label}
          {r.why && `, ${r.why}`}
        </span>
      );
    case 'comment':
      return (
        <span className="my-1 block border-s-2 border-line-strong ps-4">
          {r.about && (
            <span className="block text-ui text-muted">
              {r.about}
              {r.line && `:${r.line}`}
            </span>
          )}
          <span className="block font-medium">{r.name}</span>
          {r.text && <span className="block whitespace-pre-wrap">{r.text}</span>}
        </span>
      );
    case 'followup':
      return place?.me ? (
        <Button
          size="sm"
          variant="outline"
          className="my-1 h-auto min-h-8 max-w-full py-1 text-left whitespace-normal"
          onClick={() => putInBox(r.text || r.name || label)}
        >
          {label || r.name}
        </Button>
      ) : (
        <span className="text-muted">{label || r.name}</span>
      );
    case 'other':
      return <span className="text-ui text-muted">{label || r.name}</span>;
    default:
      return <>{label}</>;
  }
}

const Outside = ({ href, children }: { href: string; children: React.ReactNode }) => (
  <a
    href={href}
    target="_blank"
    rel="noopener noreferrer nofollow"
    referrerPolicy="no-referrer"
    className="underline decoration-faint underline-offset-2 hover:decoration-fg"
  >
    {children}
  </a>
);

const link: Components['a'] = ({ href, children, node }) => {
  if (!href) return <>{children}</>;
  const id = refOf(href);
  if (id !== undefined)
    return <Ref id={id} label={textOf(node)} alone={!!node?.properties.dataAlone} />;
  const real = disguised(textOf(node), href);
  return (
    <>
      <Outside href={href}>{children}</Outside>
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
          className="overflow-x-auto rounded-b-xl px-4 pb-3.5 font-mono text-ui leading-relaxed focus-visible:outline-2 focus-visible:outline-accent [&>code]:bg-transparent [&>code]:p-0 [&>code]:text-[1em]"
        >
          {children}
        </pre>
      </div>
    );
    return language === 'mermaid' && !live ? <Diagram code={text}>{shown}</Diagram> : shown;
  };

const NOTE: Record<string, [line: string, title: string]> = {
  note: ['border-info', 'text-info'],
  tip: ['border-ok', 'text-ok'],
  important: ['border-accent', 'text-accent'],
  warning: ['border-warn', 'text-warn'],
  caution: ['border-bad', 'text-bad'],
};

const shared: Components = {
  h1: heading,
  h2: heading,
  h3: heading,
  h4: heading,
  h5: heading,
  h6: heading,
  a: link,
  // Never fetched: a picture from elsewhere would tell its server who reads the chat.
  img: ({ src, alt, node }) => {
    if (typeof src !== 'string' || !src) return <>{alt}</>;
    const id = refOf(src);
    return id !== undefined ? (
      <Ref id={id} label={alt ?? ''} alone={!!node?.properties.dataAlone} />
    ) : (
      <Outside href={src}>
        {alt || 'Picture'} ({new URL(src).hostname})
      </Outside>
    );
  },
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
  blockquote: ({ children, node }) => {
    const kind = node?.properties.dataNote as keyof typeof NOTES | undefined;
    return kind ? (
      <div
        role="note"
        aria-label={NOTES[kind]}
        dir="auto"
        className={cx('space-y-1 border-s-2 ps-4', NOTE[kind]![0])}
      >
        <p aria-hidden className={cx('text-ui font-medium', NOTE[kind]![1])}>
          {NOTES[kind]}
        </p>
        <div className="space-y-3">{children}</div>
      </div>
    ) : (
      <blockquote dir="auto" className="space-y-3 border-s-2 border-line-strong ps-4 text-muted">
        {children}
      </blockquote>
    );
  },
  details: ({ children, open }) => (
    <details
      open={open}
      dir="auto"
      className="space-y-3.5 rounded-xl border border-line px-4 py-2.5"
    >
      {children}
    </details>
  ),
  summary: ({ children }) => (
    <summary className="flex cursor-pointer list-none items-center gap-1.5 rounded font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent [&::-webkit-details-marker]:hidden">
      <span className="min-w-0">{children}</span>
      <Arrow />
    </summary>
  ),
  kbd: ({ children }) => (
    <kbd className="rounded border border-line-strong bg-raised px-1 py-0.5 font-mono text-[0.8em]">
      {children}
    </kbd>
  ),
  hr: () => <hr className="border-line" />,
  strong: ({ children }) => <strong className="font-semibold">{children}</strong>,
  code: ({ children, className }) => (
    <code className={`rounded bg-raised px-1 py-0.5 font-mono text-[0.87em] ${className ?? ''}`}>
      {children}
    </code>
  ),
  table: ({ children }) => (
    <div
      tabIndex={0}
      role="region"
      aria-label="Table"
      className="overflow-x-auto focus-visible:outline-2 focus-visible:outline-accent"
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
};
// Only what differs is another one: the rest stays as it is on the screen when the answer is over.
const FINAL: Components = { ...shared, pre: block(false) };
const LIVE: Components = { ...shared, pre: block(true) };

const address = (url: string) => (refOf(url) !== undefined ? url : safeUrl(url));

/**
 * What an AI wrote. It is untrusted: HTML in it stays text but for a few harmless tags, links open
 * pages or mail only and show where they really go. `live`: more is coming, so what is half there is
 * not drawn yet. `refs`: what its links to nowhere mean, and `place`, where it stands in the chat.
 */
export const Prose = memo(function Prose({
  text,
  live = false,
  refs,
  place,
}: {
  text: string;
  live?: boolean;
  refs?: ChatRef[];
  place?: RefPlace;
}) {
  return (
    <div className="space-y-3.5 [overflow-wrap:anywhere]">
      <Named value={{ refs, place }}>
        <Markdown
          remarkPlugins={[...remark, [placeFiles, refs]]}
          rehypePlugins={rehype}
          urlTransform={address}
          components={live ? LIVE : FINAL}
        >
          {prepare(text, live)}
        </Markdown>
      </Named>
    </div>
  );
});
