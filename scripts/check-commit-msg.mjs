#!/usr/bin/env node
// commit-msg hook entry point: node scripts/check-commit-msg.mjs <path-to-COMMIT_EDITMSG>
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { checkCommitMessage, checkIdentity } from './commit-policy.mjs';

const file = process.argv[2];
if (!file) {
  console.error('usage: check-commit-msg.mjs <commit-message-file>');
  process.exit(2);
}
const violations = checkCommitMessage(readFileSync(file, 'utf8'));

const ident = (v) => {
  try {
    return execFileSync('git', ['var', v], { encoding: 'utf8' }).trim();
  } catch {
    return '';
  }
};
const author = /^(.*) <(.*)> \d+ [+-]\d{4}$/.exec(ident('GIT_AUTHOR_IDENT'));
if (author) violations.push(...checkIdentity(author[1], author[2]));

if (violations.length) {
  console.error('\nCommit rejected by repository attribution policy:\n');
  for (const v of violations) console.error(`  - ${v}`);
  console.error('\nSee docs/development.md#commit-attribution-policy\n');
  process.exit(1);
}
