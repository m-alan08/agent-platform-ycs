import { type ReactNode, Fragment } from 'react';
import { blocksOf } from '@/lib/blocks';

/**
 * An AI's answer: paragraphs, lists, bold, code. Built as elements, never as HTML, and addresses
 * stay plain text: an answer is untrusted and must not be able to disguise a link.
 */
const inline = (text: string): ReactNode[] =>
  text.split(/(`[^`\n]+`|\*\*[^*\n]+\*\*)/g).map((part, i) =>
    part.length > 2 && part.startsWith('`') ? (
      <code key={i} className="rounded bg-raised px-1 py-0.5 font-mono text-[0.87em] break-words">
        {part.slice(1, -1)}
      </code>
    ) : part.length > 4 && part.startsWith('**') ? (
      <strong key={i} className="font-semibold">
        {part.slice(2, -2)}
      </strong>
    ) : (
      <Fragment key={i}>{part}</Fragment>
    ),
  );

export function Prose({ text }: { text: string }) {
  return (
    <div className="space-y-3 break-words">
      {blocksOf(text).map((b, i) => {
        if (b.type === 'code')
          return (
            <pre
              key={i}
              tabIndex={0}
              className="overflow-x-auto rounded-lg bg-raised px-4 py-3 font-mono text-[13px] leading-relaxed"
            >
              {b.text}
            </pre>
          );
        if (b.type === 'heading')
          return (
            <p key={i} className="font-semibold">
              {inline(b.text)}
            </p>
          );
        if (b.type === 'list') {
          const List = b.start === null ? 'ul' : 'ol';
          return (
            <List
              key={i}
              {...(b.start === null ? {} : { start: b.start })}
              className={`space-y-1 pl-5 ${b.start === null ? 'list-disc' : 'list-decimal'} marker:text-faint`}
            >
              {b.items.map((t, j) => (
                <li key={j} className="whitespace-pre-wrap">
                  {inline(t)}
                </li>
              ))}
            </List>
          );
        }
        return (
          <p key={i} className="whitespace-pre-wrap">
            {inline(b.text)}
          </p>
        );
      })}
    </div>
  );
}
