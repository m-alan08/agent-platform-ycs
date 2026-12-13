#!/usr/bin/env node
// Validates every commit in a range (default: origin/main..HEAD, or all commits if no origin/main).
// Usage: node scripts/check-commit-range.mjs [<base>..<head>]
import { execFileSync } from 'node:child_process';
import { checkCommitMessage, checkIdentity } from './commit-policy.mjs';

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' });

let range = process.argv[2];
if (!range) {
  try {
    git('rev-parse', '--verify', '--quiet', 'origin/main');
    range = 'origin/main..HEAD';
  } catch {
    range = 'HEAD';
  }
}

const shas = git('rev-list', range).split('\n').filter(Boolean);
let failed = 0;
for (const sha of shas) {
  const [an, ae, cn, ce] = git('show', '-s', '--format=%an%x00%ae%x00%cn%x00%ce', sha)
    .trim()
    .split('\0');
  const body = git('show', '-s', '--format=%B', sha);
  const violations = [
    ...checkCommitMessage(body),
    ...checkIdentity(an ?? '', ae ?? ''),
    ...checkIdentity(cn ?? '', ce ?? ''),
  ];
  if (violations.length) {
    failed++;
    console.error(`✗ ${sha.slice(0, 10)}`);
    for (const v of violations) console.error(`    - ${v}`);
  }
}
console.log(
  `Checked ${shas.length} commit(s) in ${range}: ${failed ? `${failed} violation(s)` : 'ok'}`,
);
process.exit(failed ? 1 : 0);
