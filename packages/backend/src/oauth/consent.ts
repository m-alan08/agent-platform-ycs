/** The approval page and the messages around it: plain HTML without scripts. */
import { createHash } from 'node:crypto';
import type { ServerResponse } from 'node:http';
import type { AppIdentity } from './apps';

const STYLE = `
:root{color-scheme:light dark;--bg:#f6f7f9;--card:#fff;--text:#1a1d21;--soft:#555c66;--line:#8a919c;--accent:#1f4fd1;--on:#fff;--warn:#8a3b00}
@media (prefers-color-scheme:dark){:root{--bg:#121417;--card:#1c1f24;--text:#eceef1;--soft:#b0b7c1;--line:#7d8590;--accent:#8fb0ff;--on:#10131a;--warn:#ffb77a}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--text);font:16px/1.5 system-ui,sans-serif}
main{max-width:34rem;margin:0 auto;padding:1.5rem 1rem}
.card{background:var(--card);border-radius:.75rem;padding:1.25rem}
h1{font-size:1.35rem;line-height:1.3;margin:0 0 1rem;overflow-wrap:anywhere}
h2{font-size:1rem;margin:1.25rem 0 .25rem}
p{margin:.25rem 0 .75rem;overflow-wrap:anywhere}
.soft{color:var(--soft)}
.warn{color:var(--warn);font-weight:600}
fieldset{border:1px solid var(--line);border-radius:.5rem;margin:0 0 1rem;padding:.5rem .9rem .75rem;min-width:0}
legend{font-weight:600;padding:0 .35rem;overflow-wrap:anywhere}
label{display:flex;gap:.6rem;align-items:flex-start;padding:.35rem 0;overflow-wrap:anywhere;min-width:0}
label span{min-width:0}
input{width:1.15rem;height:1.15rem;margin:.2rem 0 0;flex:none;accent-color:var(--accent)}
.projects{margin-left:1.75rem}
.some{margin-left:1.75rem;max-height:16rem;overflow:auto}
.org:has(>label>input:not(:checked))>.projects,.projects:has(>label>input[value=all]:checked)>.some{display:none}
.actions{display:flex;flex-wrap:wrap;gap:.75rem;margin-top:1.25rem}
button{font:inherit;font-weight:600;min-height:2.75rem;padding:.5rem 1.25rem;border-radius:.5rem;border:1px solid var(--accent);background:transparent;color:var(--accent);cursor:pointer;flex:1 1 8rem}
button.main{background:var(--accent);color:var(--on)}
:focus-visible{outline:3px solid var(--accent);outline-offset:2px}
`;
const CSP = [
  "default-src 'none'",
  `style-src 'sha256-${createHash('sha256').update(STYLE).digest('base64')}'`,
  "base-uri 'none'",
  "frame-ancestors 'none'",
  // No form-action: Chrome also applies it to the redirect back to the app after Approve.
].join('; ');

export function sendPageHeaders(res: ServerResponse): void {
  for (const [k, v] of Object.entries({
    'Content-Security-Policy': CSP,
    'X-Frame-Options': 'DENY',
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-store',
    // Not `no-referrer`: with it browsers send `Origin: null` with the form, and the check that the
    // form came from this page would refuse everyone. Other sites still get no referrer.
    'Referrer-Policy': 'same-origin',
  }))
    res.setHeader(k, v);
}

export function sendPage(res: ServerResponse, status: number, html: string): void {
  sendPageHeaders(res);
  res.statusCode = status;
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.end(html);
}

const ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ESCAPES[c]!);

const page = (title: string, body: string) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} · Agentycs</title>
<style>${STYLE}</style>
</head>
<body><main><div class="card">
<h1>${esc(title)}</h1>
${body}
</div></main></body>
</html>
`;

export const errorPage = (title: string, text: string) => page(title, `<p>${esc(text)}</p>`);

export interface Organization {
  id: string;
  name: string;
  founders: string[];
  projects: Array<{ id: string; name: string }>;
}
interface Request {
  app: AppIdentity;
  person: string;
  formToken: string;
}

const tokenField = (r: Request) => `<input type="hidden" name="token" value="${esc(r.formToken)}">`;
const who = ({ app }: Request) =>
  app.verified ? app.name : `An app that calls itself “${app.name}”`;

const about = (r: Request) => {
  const { app } = r;
  return `<p>${
    app.verified
      ? `<strong>${esc(app.name)}</strong> is verified: it uses an address of its maker.`
      : `<span class="warn">Not verified.</span> We could not check that this app is what it calls itself.`
  }</p>
<p>After you decide, you go back to <strong>${esc(app.callback.host)}</strong>${
    app.callback.local
      ? ', a program on this computer. Approve only if you started this yourself, just now.'
      : '.'
  }</p>
<p class="soft">Signed in as ${esc(r.person)}.</p>`;
};

/** For someone who is in no organization: there is nothing to approve, only a way back (E20). */
export const noOrganizationPage = (r: Request) =>
  page(
    'You are not in an organization yet',
    `<p>${esc(who(r))} wants to work with you on Agentycs, but there is no project it could work in.</p>
<h2>How to get one</h2>
<p>Ask for push access to a repository that is already connected, or connect a repository you administer in the Agentycs dashboard. Then connect the app again.</p>
<p class="soft">Signed in as ${esc(r.person)}.</p>
<form method="post">${tokenField(r)}
<div class="actions"><button class="main" name="decision" value="cancel">Back to the app</button></div>
</form>`,
  );

/** What was chosen before, when the page is shown again because of an incomplete answer. */
export function approvalPage(
  r: Request & { organizations: Organization[]; chosen?: URLSearchParams; problem?: string },
): string {
  const { organizations: orgs, chosen } = r;
  const picked = orgs.some((o) => o.id === chosen?.get('org')) ? chosen!.get('org') : orgs[0]!.id;
  const projects = (o: Organization) => {
    const some = chosen?.get(`scope:${o.id}`) === 'some';
    const ticked = new Set(chosen?.getAll(`project:${o.id}`));
    const boxes = o.projects
      .map(
        (p) =>
          `<label><input type="checkbox" name="project:${esc(o.id)}" value="${esc(p.id)}"${ticked.has(p.id) ? ' checked' : ''}><span>${esc(p.name)}</span></label>`,
      )
      .join('\n');
    return `<div class="projects" role="group" aria-label="Projects in ${esc(o.name)}">
<label><input type="radio" name="scope:${esc(o.id)}" value="all"${some ? '' : ' checked'}><span>All projects shared with me, later ones too</span></label>
${
  boxes
    ? `<label><input type="radio" name="scope:${esc(o.id)}" value="some"${some ? ' checked' : ''}><span>Only these projects</span></label>
<div class="some">${boxes}</div>`
    : '<p class="soft">No project is shared with you here yet.</p>'
}
<p class="soft">The founder${o.founders.length === 1 ? '' : 's'} of ${esc(o.name)} (${esc(o.founders.join(', '))}) can see everything your AI does here: messages, tasks, handoffs, reviews and usage.</p>
</div>`;
  };
  const choice =
    orgs.length === 1
      ? `<fieldset><legend>Projects in ${esc(orgs[0]!.name)}</legend>
<input type="hidden" name="org" value="${esc(orgs[0]!.id)}">${projects(orgs[0]!)}</fieldset>`
      : `<fieldset><legend>Which organization is it for?</legend>
${orgs
  .map(
    (o) => `<div class="org"><label><input type="radio" name="org" value="${esc(o.id)}"${
      o.id === picked ? ' checked' : ''
    }><span>${esc(o.name)}</span></label>
${projects(o)}</div>`,
  )
  .join('\n')}</fieldset>`;
  return page(
    `${who(r)} wants to connect`,
    `${r.problem ? `<p class="warn" role="alert">${esc(r.problem)}</p>` : ''}
${about(r)}
<p>If you approve, it can read and send messages, and work on tasks, handoffs and reviews, as your AI. It never gets your password. You can disconnect it in the dashboard at any time.</p>
<form method="post">${tokenField(r)}
${choice}
<div class="actions">
<button class="main" name="decision" value="approve">Approve</button>
<button name="decision" value="cancel">Cancel</button>
</div>
</form>`,
  );
}
