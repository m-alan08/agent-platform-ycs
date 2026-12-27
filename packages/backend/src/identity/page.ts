/** The few pages people see on this server while they sign in. Nothing on them runs or loads. */
import { createHash } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { AppError } from '@ycs/storage';

const STYLE = `
:root{color-scheme:light dark}
body{margin:0;min-height:100vh;display:grid;place-items:center;font:16px/1.5 system-ui,sans-serif;color:#1c1c1a;background:#f6f5f1}
main{box-sizing:border-box;width:100%;max-width:32rem;padding:2rem 1.25rem}
h1{font-size:1.5rem;line-height:1.25;margin:0 0 .75rem;overflow-wrap:anywhere}
p{margin:0 0 1.25rem;overflow-wrap:anywhere}
details{margin-top:1.25rem}summary{cursor:pointer;margin-bottom:.75rem}code{display:block;padding:.75rem;border:1px solid #8a8a84;border-radius:.375rem;font:14px/1.5 ui-monospace,monospace;overflow-wrap:anywhere;user-select:all}
a,button{display:inline-block;padding:.625rem 1rem;border:0;border-radius:.375rem;background:#1c1c1a;color:#fff;font:inherit;font-weight:600;text-decoration:none;cursor:pointer}
label{display:block;margin:0 0 1.25rem}
input{box-sizing:border-box;display:block;width:100%;margin:.375rem 0 0;padding:.625rem .75rem;border:1px solid #8a8a84;border-radius:.375rem;background:transparent;color:inherit;font:inherit}
:focus-visible{outline:3px solid #2f6fed;outline-offset:3px}
@media (prefers-color-scheme:dark){body{color:#f1f0ec;background:#181817}a,button{background:#f1f0ec;color:#181817}:focus-visible{outline-color:#8ab4ff}}
`;
const csp = (formAction: string) =>
  [
    "default-src 'none'",
    `style-src 'sha256-${createHash('sha256').update(STYLE).digest('base64')}'`,
    "base-uri 'none'",
    `form-action ${formAction}`,
    "frame-ancestors 'none'",
  ].join('; ');

const escape = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** For every answer of the sign-in, redirects included: they carry one-time values. */
export function privateHeaders(res: ServerResponse): void {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Content-Type-Options', 'nosniff');
}

interface Form {
  /** Where it may lead, redirects included. */
  allow: string;
  field: { name: string; label: string; required?: boolean; secret?: boolean };
  hidden?: Record<string, string>;
  button: string;
}
const formHtml = ({ field, hidden, button }: Form) =>
  `<form method="post">${Object.entries(hidden ?? {})
    .map(([k, v]) => `<input type="hidden" name="${escape(k)}" value="${escape(v)}">`)
    .join(
      '',
    )}<label>${escape(field.label)}<input name="${escape(field.name)}" type="${field.secret ? 'password' : 'text'}" maxlength="200" autocomplete="off" autocapitalize="none" spellcheck="false"${field.required ? ' required' : ''}></label><button>${escape(button)}</button></form>`;

export function sendPage(
  res: ServerResponse,
  status: number,
  o: {
    title: string;
    text?: string;
    code?: string;
    link?: { href: string; label: string };
    form?: Form;
  },
): void {
  privateHeaders(res);
  // With `no-referrer` browsers send `Origin: null` with a form, and the check of it would fail.
  if (o.form) res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('Content-Security-Policy', csp(o.form?.allow ?? "'none'"));
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.statusCode = status;
  res.end(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escape(o.title)} · Agentycs</title><style>${STYLE}</style></head><body><main><h1>${escape(o.title)}</h1>${o.text ? `<p>${escape(o.text)}</p>` : ''}${o.link ? `<a href="${escape(o.link.href)}">${escape(o.link.label)}</a>` : ''}${o.code ? `<details><summary>It did not open</summary><p>Paste this code in the app. Give it to nobody.</p><code>${escape(o.code)}</code></details>` : ''}${o.form ? formHtml(o.form) : ''}</main></body></html>`,
  );
}

const MAX_FORM = 64_000;
export function readForm(req: IncomingMessage): Promise<URLSearchParams> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size <= MAX_FORM) chunks.push(c);
      else reject(new AppError('payload_too_large', 'form too large', 413));
    });
    req.on('end', () => resolve(new URLSearchParams(Buffer.concat(chunks).toString('utf8'))));
    req.on('error', reject);
  });
}
