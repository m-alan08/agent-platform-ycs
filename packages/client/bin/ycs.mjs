#!/usr/bin/env node
// Launches the TypeScript CLI through tsx so no build step is needed.
// Signals are forwarded so stopping the launcher (Ctrl-C, kill, a service manager) stops the CLI
// too; a long-running `ycs worker` must never be orphaned by stopping its launcher.
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
let tsx;
try {
  tsx = join(dirname(require.resolve('tsx/package.json')), 'dist', 'cli.mjs');
} catch {
  // Typical first-run case: a new git worktree has no node_modules of its own.
  console.error(
    `ycs: dependencies are not installed in this checkout (${join(here, '..', '..', '..')}).\n` +
      'Run `pnpm install` here first (each git worktree needs its own install).',
  );
  process.exit(1);
}
const child = spawn(
  process.execPath,
  [tsx, join(here, '..', 'src', 'cli.ts'), ...process.argv.slice(2)],
  { stdio: 'inherit' },
);
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(sig, () => {
    if (child.exitCode === null) child.kill(sig);
  });
}
child.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
