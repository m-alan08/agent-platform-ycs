import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['packages/**/test/**/*.test.ts', 'tests/**/*.test.ts', 'apps/**/test/**/*.test.ts'],
    environment: 'node',
    setupFiles: ['./tests/setup/isolate-user-state.ts'],
    globalSetup: ['./tests/setup/guard-user-state.ts'],
    // CLI tests start many processes: about 8 s each on an idle machine, over 15 s on a busy one.
    testTimeout: 60_000,
  },
});
