'use client';

import { useEffect, useId, useState } from 'react';
import { MAX_DIAGRAM } from '@/lib/chat-text';

/**
 * A Mermaid diagram from an answer, which is untrusted: it is shown in a frame of its own that runs
 * no script and loads nothing. What cannot be drawn stays code. The library is large, so it loads
 * with the first diagram.
 */
export function Diagram({ code, children }: { code: string; children: React.ReactNode }) {
  const id = `d${useId().replace(/\W/g, '')}`;
  const [dark, setDark] = useState<boolean | null>(null);
  const [drawn, setDrawn] = useState<{ html: string; width: number; height: number } | null>(null);

  useEffect(() => {
    const root = document.documentElement;
    const read = () => setDark(root.classList.contains('dark'));
    read();
    const watch = new MutationObserver(read);
    watch.observe(root, { attributeFilter: ['class'] });
    return () => watch.disconnect();
  }, []);

  useEffect(() => {
    if (dark === null || code.length > MAX_DIAGRAM) return;
    let gone = false;
    draw(`${id}${dark ? 'n' : 'l'}`, code, dark).then(
      (d) => !gone && setDrawn(d),
      () => !gone && setDrawn(null),
    );
    return () => {
      gone = true;
    };
  }, [id, code, dark]);

  if (!drawn) return children;
  return (
    <figure className="overflow-x-auto rounded-xl border border-line p-3">
      <iframe
        title="Diagram"
        sandbox=""
        srcDoc={drawn.html}
        style={{ width: drawn.width, aspectRatio: `${drawn.width} / ${drawn.height}` }}
        className="mx-auto block max-w-full"
      />
      <details className="mt-2 text-[13px] text-muted">
        <summary className="cursor-pointer rounded hover:text-fg">Code</summary>
        <div className="mt-2 text-fg">{children}</div>
      </details>
    </figure>
  );
}

// One at a time: the library keeps its settings for the whole page.
let queue: Promise<unknown> = Promise.resolve();

function draw(id: string, code: string, dark: boolean) {
  const next = queue.then(async () => {
    const { default: mermaid } = await import('mermaid');
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: 'sandbox',
      suppressErrorRendering: true,
      layout: 'dagre',
      theme: dark ? 'dark' : 'neutral',
      fontFamily: 'system-ui, sans-serif', // the frame loads none
      maxTextSize: MAX_DIAGRAM,
    });
    const { svg: frame } = await mermaid.render(id, code);
    const data = /src="data:text\/html;charset=UTF-8;base64,([^"]+)"/.exec(frame)?.[1];
    const body = new TextDecoder().decode(Uint8Array.from(atob(data!), (c) => c.charCodeAt(0)));
    const [, , width, height] = /viewBox="([\d.e+-]+) ([\d.e+-]+) ([\d.e+-]+) ([\d.e+-]+)"/
      .exec(body)!
      .slice(1)
      .map(Number) as [number, number, number, number];
    if (!(width > 0 && height > 0)) throw new Error('nothing to show');
    return {
      width: Math.ceil(width),
      height: Math.ceil(height),
      html: `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><style>:root{color-scheme:${dark ? 'dark' : 'light'}}body{margin:0;background:transparent;overflow:hidden}svg *{filter:none!important}svg{display:block;width:100%!important;max-width:none!important;height:auto}</style>${body}`,
    };
  });
  queue = next.catch(() => {});
  return next;
}
