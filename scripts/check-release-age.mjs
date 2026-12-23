#!/usr/bin/env node
// Independently verifies that every registry package in pnpm-lock.yaml was published at least
// `minimumReleaseAge` minutes ago (read from pnpm-workspace.yaml). Complements pnpm's own check.
// Exact versions under `minimumReleaseAgeExclude` pass, and are printed. A bare name is refused.
// Usage: node scripts/check-release-age.mjs
import { readFileSync } from 'node:fs';

const ws = readFileSync('pnpm-workspace.yaml', 'utf8');
const minutes = Number(/^minimumReleaseAge:\s*(\d+)/m.exec(ws)?.[1] ?? 0);
if (!minutes) {
  console.error('minimumReleaseAge is not set in pnpm-workspace.yaml');
  process.exit(1);
}
const excluded = (/^minimumReleaseAgeExclude:\n((?:[ \t]+.*\n|\n)*)/m.exec(ws)?.[1] ?? '')
  .split('\n')
  .map((l) => /^\s*-\s*['"]?([^'"#\s]+)/.exec(l)?.[1])
  .filter(Boolean);
const vague = excluded.filter((e) => !/^(@[^/@]+\/)?[^@*]+@\d+\.\d+\.\d+[\w.+-]*$/.test(e));
if (vague.length) {
  console.error(`minimumReleaseAgeExclude takes exact versions only: ${vague.join(', ')}`);
  process.exit(1);
}
const lock = readFileSync('pnpm-lock.yaml', 'utf8');
const section = lock.split(/^packages:\s*$/m)[1]?.split(/^snapshots:\s*$/m)[0] ?? '';
const pkgs = [...section.matchAll(/^ {2}'?((?:@[^/@\s]+\/)?[^@\s']+)@([^:'\s(]+)'?:/gm)].map(
  (m) => [m[1], m[2]],
);
const byName = new Map();
for (const [n, v] of pkgs) byName.set(n, [...(byName.get(n) ?? []), v]);

const cutoff = Date.now() - minutes * 60_000;
const violations = [];
const names = [...byName.keys()];
for (let i = 0; i < names.length; i += 16) {
  await Promise.all(
    names.slice(i, i + 16).map(async (name) => {
      const res = await fetch(`https://registry.npmjs.org/${name.replace('/', '%2F')}`);
      if (!res.ok) return violations.push(`${name}: registry lookup failed (${res.status})`);
      const time = (await res.json()).time ?? {};
      for (const v of byName.get(name)) {
        const t = Date.parse(time[v]);
        if (!t) violations.push(`${name}@${v}: no publish time`);
        else if (t > cutoff && excluded.includes(`${name}@${v}`))
          console.log(`Allowed early: ${name}@${v}, published ${time[v]}`);
        else if (t > cutoff) violations.push(`${name}@${v}: published ${time[v]}`);
      }
    }),
  );
}
console.log(
  `Checked ${pkgs.length} locked versions of ${names.length} packages against a ${minutes / 1440}-day minimum release age.`,
);
if (violations.length) {
  console.error(violations.map((v) => `  ✗ ${v}`).join('\n'));
  process.exit(1);
}
console.log('All locked versions satisfy the policy.');
