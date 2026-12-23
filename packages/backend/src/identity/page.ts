/** The few pages people see on this server while they sign in. Nothing on them runs or loads. */
import { createHash } from 'node:crypto';
import type { ServerResponse } from 'node:http';

const STYLE = `
:root{color-scheme:light dark}
body{margin:0;min-height:100vh;display:grid;place-items:center;font:16px/1.5 system-ui,sans-serif;color:#1c1c1a;background:#f6f5f1}
main{box-sizing:border-box;width:100%;max-width:32rem;padding:2rem 1.25rem}
h1{font-size:1.5rem;line-height:1.25;margin:0 0 .75rem;overflow-wrap:anywhere}
p{margin:0 0 1.25rem;overflow-wrap:anywhere}
a{display:inline-block;padding:.625rem 1rem;border-radius:.375rem;background:#1c1c1a;color:#fff;font-weight:600;text-decoration:none}
a:focus-visible{outline:3px solid #2f6fed;outline-offset:3px}
@media (prefers-color-scheme:dark){body{color:#f1f0ec;background:#181817}a{background:#f1f0ec;color:#181817}a:focus-visible{outline-color:#8ab4ff}}
`;
const CSP = [
  "default-src 'none'",
  `style-src 'sha256-${createHash('sha256').update(STYLE).digest('base64')}'`,
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');

const escape = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** For every answer of the sign-in, redirects included: they carry one-time values. */
export function privateHeaders(res: ServerResponse): void {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Content-Type-Options', 'nosniff');
}

export function sendPage(
  res: ServerResponse,
  status: number,
  o: { title: string; text: string; link: { href: string; label: string } },
): void {
  privateHeaders(res);
  res.setHeader('Content-Security-Policy', CSP);
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.statusCode = status;
  res.end(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escape(o.title)} · Agentycs</title><style>${STYLE}</style></head><body><main><h1>${escape(o.title)}</h1><p>${escape(o.text)}</p><a href="${escape(o.link.href)}">${escape(o.link.label)}</a></main></body></html>`,
  );
}
