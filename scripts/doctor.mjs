#!/usr/bin/env node
// Local preflight for founders: checks toolchain, git policy hook, backend, dashboard, and this
// worktree's agent registration. Read-only: it changes nothing.
// Run it as `pnpm run doctor`: plain `pnpm doctor` is pnpm's own built-in command and never
// reaches this script.
import { execSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';

const api = process.env.YCS_API_URL ?? 'http://127.0.0.1:4317/v1';
const dash = process.env.YCS_DASHBOARD_URL ?? 'http://127.0.0.1:3317';
let bad = 0;
const ok = (m) => console.log(`  ✓ ${m}`);
const no = (m, fix) => {
  bad++;
  console.log(`  ✗ ${m}${fix ? `\n      → ${fix}` : ''}`);
};
const info = (m) => console.log(`  · ${m}`);
const check = (cond, good, bad, fix) => (cond ? ok(good) : no(bad, fix));
const hint = (cond, good, note) => (cond ? ok(good) : info(note));
const sh = (c) => {
  try {
    return execSync(c, { stdio: ['ignore', 'pipe', 'ignore'] })
      .toString()
      .trim();
  } catch {
    return '';
  }
};

console.log('Toolchain');
const [maj, min] = process.versions.node.split('.').map(Number);
const node = `Node ${process.versions.node}`;
check(
  maj > 22 || (maj === 22 && min >= 13),
  node,
  node,
  'install Node 22.13+ (see .nvmrc); node:sqlite is required',
);
check(
  existsSync('node_modules'),
  'dependencies installed',
  'dependencies not installed',
  'corepack pnpm install',
);
check(
  sh('git config core.hooksPath') === '.githooks',
  'commit-message policy hook enabled',
  'commit-message hook not enabled',
  'corepack pnpm hooks:install',
);
const ident = sh('git config user.name');
check(
  Boolean(ident),
  `git author: ${ident}`,
  'git user.name not configured',
  'configure your own git identity (the platform never sets it)',
);

console.log('Services');
try {
  const h = await (await fetch(`${api}/health`)).json();
  ok(`backend up (${h.data.dataMode} data, protocol ${h.data.protocolVersion})`);
  if (h.data.dbPath) info(`database: ${h.data.dbPath}`);
  if (h.data.dataMode === 'demo') info('demo mode: sample data only, nothing here is a real agent');
  if (h.data.auth !== 'required') {
    // Separate from the health check: a failing /projects must not read as "backend down".
    try {
      const res = await fetch(`${api}/projects`);
      const projects = res.ok ? (await res.json()).data : null;
      if (!Array.isArray(projects)) info(`could not list projects (HTTP ${res.status})`);
      else
        hint(
          projects.length > 0,
          `${projects.length} project(s): ${projects.map((p) => p.slug).join(', ')}`,
          'no projects yet; agents can only register in an existing project:\n' +
            '      → corepack pnpm ycs project create --slug <slug> --name "<Name>" --repo <repository>',
        );
    } catch (e) {
      info(`could not list projects (${e.message})`);
    }
  }
} catch {
  no(`backend not reachable at ${api}`, 'corepack pnpm dev   (or: corepack pnpm backend)');
}
try {
  check(
    (await fetch(dash)).ok,
    `dashboard up at ${dash}`,
    `dashboard returned an error at ${dash}`,
  );
} catch {
  no(`dashboard not reachable at ${dash}`, 'corepack pnpm dev   (or: corepack pnpm dashboard)');
}

console.log('This worktree');
const sf = process.env.YCS_SESSION_FILE ?? '.ycs/session.json';
// Loopback spellings are the same server; trailing slashes do not matter.
const norm = (u) => {
  try {
    const x = new URL(u);
    if (['localhost', '[::1]', '::1'].includes(x.hostname)) x.hostname = '127.0.0.1';
    return x.href.replace(/\/+$/, '');
  } catch {
    return String(u);
  }
};
let session = null;
if (existsSync(sf)) {
  try {
    session = JSON.parse(readFileSync(sf, 'utf8'));
  } catch {
    no(`${sf} is not valid JSON`, 'move it aside and register this worktree again');
  }
}
if (session) {
  const s = session;
  ok(
    `registered as ${s.displayName ?? s.agentKey} (${s.agentKey})${s.project ? ` in ${s.project}` : ''}`,
  );
  // The CLI uses the session's own server when YCS_API_URL is unset, so this only matters for
  // what the checks above looked at.
  if (s.apiUrl && norm(s.apiUrl) !== norm(api))
    info(
      `this registration belongs to ${s.apiUrl}; the checks above used ${api}. ` +
        `To check that server: YCS_API_URL=${s.apiUrl} corepack pnpm run doctor`,
    );
} else if (!existsSync(sf)) {
  info(
    'no agent registered here (only needed for agent sessions): corepack pnpm ycs register --help',
  );
}
const claude = existsSync('.claude/settings.local.json')
  ? readFileSync('.claude/settings.local.json', 'utf8')
  : '';
let claudeJson = true;
try {
  if (claude) JSON.parse(claude);
} catch {
  claudeJson = false;
}
if (!claudeJson)
  no(
    '.claude/settings.local.json is not valid JSON (Claude Code will ignore it)',
    'fix the syntax; compare with examples/claude-code/settings.local.json',
  );
else if (/\/ABSOLUTE\/PATH|<project-slug>|<repository-name>|<role>|<you>/.test(claude))
  no(
    '.claude/settings.local.json still contains placeholders from the example',
    'replace /ABSOLUTE/PATH/…, <project-slug>, <you> etc. with real values',
  );
else
  hint(
    claude.includes('ycs-hook.mjs') || claude.includes('inbox --brief'),
    'Claude Code YCS hook configured (.claude/settings.local.json)',
    'optional: Claude Code project brief and inbox notice hook — see docs/getting-started.md',
  );

console.log(
  bad
    ? `\n${bad} problem(s) found.`
    : '\nAll checks passed. End-to-end check on throwaway data: corepack pnpm smoke',
);
process.exit(bad ? 1 : 0);
