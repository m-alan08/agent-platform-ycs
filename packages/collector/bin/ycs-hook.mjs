#!/usr/bin/env node
// Provider hook entry point. Runs the TypeScript collector in-process through tsx's loader:
// no package manager involved, so it works from any repository (corepack would otherwise pick a
// pnpm version from the hook's working directory) and avoids pnpm's start-up cost per prompt.
import { register } from 'tsx/esm/api';

register();
await import('../src/cli.ts');
