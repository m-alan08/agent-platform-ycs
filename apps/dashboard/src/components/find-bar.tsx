'use client';

import { useEffect, useRef, useState } from 'react';
import { setFinding } from '@/lib/everything';
import { hitsIn } from '@/lib/keys';
import { Pop } from './pop';

const BLOCK = 'p,li,pre,summary,h1,h2,h3,h4,h5,h6,td,th,div,blockquote';

/** What is on screen of the chat, as text, and where each piece of it is. */
function piecesOf(root: Element) {
  const nodes: Array<Text | null> = [];
  const texts: string[] = [];
  let block: Element | null = null;
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = walk.nextNode() as Text | null; n; n = walk.nextNode() as Text | null) {
    const at = n.parentElement;
    if (!at || !n.data || at.closest('.sr-only,button,textarea,select,style,script')) continue;
    const mine = at.closest(BLOCK);
    if (block && mine !== block) {
      nodes.push(null);
      texts.push('\n');
    }
    block = mine;
    nodes.push(n);
    texts.push(n.data);
  }
  return { nodes, texts };
}

/** Finds text in the chat on screen, also in steps that are closed: they are open meanwhile. */
export function FindBar({
  open,
  again,
  onClose,
}: {
  open: boolean;
  again: number;
  onClose: () => void;
}) {
  return (
    <Pop
      open={open}
      from="top right"
      role="search"
      className="fixed top-16 right-4 z-30 flex max-w-[calc(100vw-32px)] items-center gap-1 rounded-full border border-line bg-panel py-1 pr-1 pl-4 text-ui shadow-lg"
      onKeyDown={(e) => {
        if (e.key !== 'Escape') return;
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }}
    >
      <Find again={again} onClose={onClose} />
    </Pop>
  );
}

function Find({ again, onClose }: { again: number; onClose: () => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [typed, setTyped] = useState('');
  const [found, setFound] = useState<Range[]>([]);
  const [at, setAt] = useState(0);
  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, [again]);
  useEffect(() => {
    setFinding(true);
    return () => {
      setFinding(false);
      CSS.highlights?.delete('ycs-found');
      CSS.highlights?.delete('ycs-found-now');
    };
  }, []);

  useEffect(() => {
    const root = document.getElementById('chat');
    if (!root) return;
    const look = () => {
      const { nodes, texts } = piecesOf(root);
      setFound(
        hitsIn(texts, typed).flatMap(({ from, to }) => {
          const [a, b] = [nodes[from[0]], nodes[to[0]]];
          if (!a || !b) return [];
          const r = new Range();
          r.setStart(a, from[1]);
          r.setEnd(b, to[1]);
          return [r];
        }),
      );
    };
    look();
    let t: ReturnType<typeof setTimeout> | undefined;
    // An answer that is being written, or steps that have just opened.
    const watch = new MutationObserver(() => {
      t ??= setTimeout(() => {
        t = undefined;
        look();
      }, 150);
    });
    watch.observe(root, { childList: true, subtree: true, characterData: true });
    return () => {
      clearTimeout(t);
      watch.disconnect();
    };
  }, [typed]);
  useEffect(() => setAt(0), [typed]);

  const now = found.length ? Math.min(at, found.length - 1) : -1;
  useEffect(() => {
    if (!CSS.highlights) return;
    CSS.highlights.set('ycs-found', new Highlight(...found));
    const one = new Highlight(...(now >= 0 ? [found[now]!] : []));
    one.priority = 1;
    CSS.highlights.set('ycs-found-now', one);
  }, [found, now]);
  const there = useRef('');
  useEffect(() => {
    // Only when another one is looked at, not when more is written.
    const which = `${typed}:${now}`;
    if (now < 0 || there.current === which) return;
    there.current = which;
    found[now]!.startContainer.parentElement?.scrollIntoView({ block: 'center' });
  }, [found, now, typed]);

  const go = (step: number) => found.length && setAt((now + step + found.length) % found.length);
  const button =
    'flex size-8 items-center justify-center rounded-full text-muted hover:bg-raised hover:text-fg focus-visible:outline-2 focus-visible:outline-fg disabled:opacity-40';
  const icon = (d: string) => (
    <svg viewBox="0 0 24 24" aria-hidden className="size-4 fill-none stroke-current stroke-2">
      <path d={d} strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
  return (
    <>
      <input
        ref={input}
        aria-label="Find in this chat"
        placeholder="Find"
        maxLength={200}
        value={typed}
        onChange={(e) => setTyped(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
          e.preventDefault();
          go(e.shiftKey ? -1 : 1);
        }}
        className="w-40 min-w-0 bg-transparent placeholder:text-muted focus:outline-none max-sm:text-base"
      />
      <span role="status" className="shrink-0 px-1 text-xs text-muted tabular-nums">
        {typed.trim() && (found.length ? `${now + 1} of ${found.length}` : '0')}
      </span>
      <button
        type="button"
        aria-label="Previous"
        disabled={!found.length}
        onClick={() => go(-1)}
        className={button}
      >
        {icon('M6 15l6-6 6 6')}
      </button>
      <button
        type="button"
        aria-label="Next"
        disabled={!found.length}
        onClick={() => go(1)}
        className={button}
      >
        {icon('M6 9l6 6 6-6')}
      </button>
      <button type="button" aria-label="Close" onClick={onClose} className={button}>
        {icon('M6 6l12 12M18 6L6 18')}
      </button>
    </>
  );
}
