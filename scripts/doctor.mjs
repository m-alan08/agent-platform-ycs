#!/usr/bin/env node
// Local preflight for founders: checks toolchain, git policy hook, backend, dashboard, and this
// worktree's agent registration. Read-only: it changes nothing.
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
  if (h.data.dataMode === 'demo') info('demo mode: sample data only, nothing here is a real agent');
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
if (existsSync(sf)) {
  const s = JSON.parse(readFileSync(sf, 'utf8'));
  ok(`registered as ${s.displayName ?? s.agentKey} (${s.agentKey})`);
} else {
  info(
    'no agent registered here (only needed for agent sessions): corepack pnpm ycs register --help',
  );
}
hint(
  existsSync('.claude/settings.local.json') &&
    readFileSync('.claude/settings.local.json', 'utf8').includes('inbox --brief'),
  'Claude Code inbox notice hook enabled (settings.local.json)',
  'optional: Claude Code inbox notice hook — see docs/getting-started.md',
);

console.log(bad ? `\n${bad} problem(s) found.` : '\nAll checks passed.');
process.exit(bad ? 1 : 0);
