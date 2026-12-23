# tests/

Cross-package integration tests (core). Package-level tests live in `packages/*/test`.

Tests never touch real user state. `setup/isolate-user-state.ts` points the per-user files at a
throwaway directory before every test, and `setup/guard-user-state.ts` fails the run if
`~/.config/ycs`, the managed worktrees, provider configuration, or this checkout's `.ycs/` or
`data/` changed meanwhile. Processes a test starts find those files through the OS account, not
`$HOME`: run them only with commands that do not write there.
