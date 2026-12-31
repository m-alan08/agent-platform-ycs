'use client';

import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { theApp } from '@/lib/desktop';
import { useIdentity } from '@/lib/identity';
import { actOf, isElsewhere, isMac, isTaken, neighbour } from '@/lib/keys';
import { useAttention } from './attention';
import { FindBar } from './find-bar';
import { useDialog } from './pop';

/** The Stop of the chat on screen. */
let stopNow: (() => void) | undefined;
export function StopKey({ stop }: { stop: () => void }) {
  useEffect(() => {
    stopNow = stop;
    return () => {
      if (stopNow === stop) stopNow = undefined;
    };
  }, [stop]);
  return null;
}

const search = () => {
  const box = () =>
    [
      ...document.querySelectorAll<HTMLInputElement>(
        'input[aria-label="Search chats and channels"]',
      ),
    ].find((x) => x.offsetParent);
  const go = (b: HTMLInputElement | undefined) => (b?.focus(), b?.select());
  if (box()) return go(box());
  document.querySelector<HTMLButtonElement>('button[aria-label^="Menu"]')?.click();
  setTimeout(() => go(box()), 50);
};

/** The keys of the whole app, and what they open. */
export function Keys() {
  const router = useRouter();
  const path = usePathname();
  const { me } = useIdentity();
  const { chats } = useAttention();
  const [open, setOpen] = useState<'find' | 'keys' | null>(null);
  const [again, setAgain] = useState(0);
  const chat = /^\/chats\/([^/]+)/.exec(path)?.[1];
  useEffect(() => setOpen((o) => (o === 'find' ? null : o)), [path]);
  const taken = useRef(false);
  const act = useRef<(e: KeyboardEvent) => void>(() => {});
  useEffect(() => {
    act.current = (e) => {
      if (taken.current || e.isComposing || e.defaultPrevented) return;
      const what = actOf(e, isMac(), !!theApp());
      if (!what) return;
      if (what === 'stop') {
        if (!isElsewhere(e)) stopNow?.();
        return;
      }
      if (what === 'find' && !chat) return;
      e.preventDefault();
      if (what === 'search') return search();
      if (what === 'settings') return router.push('/settings');
      if (what === 'keys') return setOpen('keys');
      if (what === 'find') {
        setOpen('find');
        return setAgain((n) => n + 1);
      }
      const mine = (chats.data ?? []).filter((c) => c.ownerId === me?.id);
      const list = [...mine.filter((c) => c.pinned), ...mine.filter((c) => !c.pinned)];
      const to = neighbour(
        list.map((c) => c.id),
        chat,
        what === 'after' ? 1 : -1,
      );
      if (to) router.push(`/chats/${to}`);
    };
  });
  useEffect(() => {
    const before = (e: KeyboardEvent) => void (taken.current = isTaken(e));
    const key = (e: KeyboardEvent) => act.current(e);
    window.addEventListener('keydown', before, true);
    window.addEventListener('keydown', key);
    return () => {
      window.removeEventListener('keydown', before, true);
      window.removeEventListener('keydown', key);
    };
  }, []);
  return (
    <>
      <KeyList open={open === 'keys'} onClose={() => setOpen(null)} />
      <FindBar
        key={chat}
        open={open === 'find' && !!chat}
        again={again}
        onClose={() => setOpen(null)}
      />
    </>
  );
}

function KeyList({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { ref, there } = useDialog(open);
  if (!there) return null;
  const mac = isMac();
  const main = mac ? '⌘' : 'Ctrl ';
  const app = theApp();
  const rows: Array<[string, string]> = [
    ['Search', `${main}K`],
    ...(app
      ? ([
          ['Find in this chat', `${main}F`],
          ['New chat', `${main}N`],
          ['Chat above', mac ? '⇧⌘[' : 'Ctrl Shift ['],
          ['Chat below', mac ? '⇧⌘]' : 'Ctrl Shift ]'],
        ] as Array<[string, string]>)
      : []),
    ...(app?.dictates ? ([['Dictate', mac ? '⌃M' : 'Ctrl M']] as Array<[string, string]>) : []),
    ['Stop the answer', 'Esc'],
    ['Your last message', '↑'],
    ['A file', '@'],
    ['A command', '/'],
    ['New line', mac ? '⇧↩' : 'Shift Enter'],
    ['Settings', `${main},`],
    ['This list', `${main}/`],
  ];
  return (
    <dialog
      ref={ref}
      aria-label="Shortcuts"
      onClose={() => open && onClose()}
      onClick={(e) => e.target === e.currentTarget && ref.current?.close()}
      className="m-auto w-[min(360px,calc(100vw-32px))] rounded-2xl border border-line bg-panel p-0 text-fg backdrop:bg-black/40"
    >
      <div className="p-5">
        <h2 className="text-body font-medium">Shortcuts</h2>
        <dl className="mt-3 space-y-2 text-ui">
          {rows.map(([what, key]) => (
            <div key={what} className="flex justify-between gap-4">
              <dt className="text-muted">{what}</dt>
              <dd className="shrink-0">
                <kbd className="font-sans">{key}</kbd>
              </dd>
            </div>
          ))}
        </dl>
      </div>
    </dialog>
  );
}
