#!/usr/bin/env node
// Claude Code status line entry point: reports plan usage to YCS and prints one line.
// Runs in-process through tsx's loader, like ycs-hook.mjs.
import { register } from 'tsx/esm/api';

register();
await import('../src/statusline.ts');
