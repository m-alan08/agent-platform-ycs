import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import {
  hasConsent,
  recordConsent,
  revokeConsent,
  setConsentFileForTests,
} from '../src/runtime/consent';

let dir: string;
let file: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'ycs-consent-'));
  file = join(dir, 'consent.json');
  setConsentFileForTests(file);
});
afterEach(() => {
  setConsentFileForTests(null);
  rmSync(dir, { recursive: true, force: true });
});

it('an unreadable file grants nothing and is not overwritten', () => {
  recordConsent('claude');
  const broken = readFileSync(file, 'utf8').replace(/\}\s*$/, '');
  writeFileSync(file, broken);
  expect(hasConsent('claude')).toBe(false);
  expect(() => recordConsent('codex')).toThrow(/cannot be read/);
  expect(() => revokeConsent('codex')).toThrow(/cannot be read/);
  expect(readFileSync(file, 'utf8')).toBe(broken);
});

it('changing one provider keeps the other', () => {
  recordConsent('claude');
  recordConsent('codex');
  revokeConsent('claude');
  expect([hasConsent('claude'), hasConsent('codex')]).toEqual([false, true]);
});
