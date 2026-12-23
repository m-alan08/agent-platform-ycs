#!/usr/bin/env node
/* global document, localStorage */
// End-to-end smoke + basic accessibility checks against a RUNNING stack (pnpm dev).
// Uses the locally installed Google Chrome through playwright-core (no browser download).
// Usage: pnpm test:e2e   (YCS_DASHBOARD_URL defaults to http://127.0.0.1:3317)
// Shared-server mode: YCS_E2E_API=https://…/v1 YCS_E2E_TOKEN=ycs_h_… pnpm test:e2e
// connects the dashboard to that server first (the token stays in the test browser profile).
import { chromium } from 'playwright-core';

const base = process.env.YCS_DASHBOARD_URL ?? 'http://127.0.0.1:3317';
const pages = [
  '/',
  '/overview',
  '/team',
  '/agents',
  '/messages',
  '/tasks',
  '/projects',
  '/memory',
  '/reviews',
  '/runs',
  '/settings',
  '/connect',
];
const failures = [];
const browser = await chromium.launch({
  ...(process.env.YCS_E2E_CHROME_PATH
    ? { executablePath: process.env.YCS_E2E_CHROME_PATH }
    : { channel: 'chrome' }),
  headless: true,
});
const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
const errors = [];
if (process.env.YCS_E2E_API && process.env.YCS_E2E_TOKEN) {
  await page.goto(base + '/settings', { waitUntil: 'domcontentloaded' });
  await page.evaluate(
    ([apiUrl, token]) => localStorage.setItem('ycs.connection', JSON.stringify({ apiUrl, token })),
    [process.env.YCS_E2E_API, process.env.YCS_E2E_TOKEN],
  );
  console.log(`(shared-server mode: ${process.env.YCS_E2E_API})`);
}
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));

for (const path of pages) {
  errors.length = 0;
  await page.goto(base + path, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(2500);
  const check = (ok, msg) => !ok && failures.push(`${path}: ${msg}`);
  check((await page.locator('h1').count()) === 1, 'expected exactly one h1');
  check(
    (await page.locator('nav[aria-label="Primary"]').count()) >= 1,
    'missing primary navigation landmark',
  );
  check((await page.locator('main#main').count()) === 1, 'missing main landmark');
  check(await page.locator('a[href="#main"]').count(), 'missing skip link');
  const unlabeled = await page.$$eval(
    'input, select, textarea',
    (els) =>
      els.filter((el) => {
        const id = el.getAttribute('id');
        return (
          !el.getAttribute('aria-label') &&
          !(id && document.querySelector(`label[for="${id}"]`)) &&
          !el.closest('label')
        );
      }).length,
  );
  check(unlabeled === 0, `${unlabeled} form control(s) without an accessible label`);
  const imgsNoAlt = await page.$$eval('img:not([alt])', (els) => els.length);
  check(imgsNoAlt === 0, `${imgsNoAlt} image(s) without alt`);
  const backendLive = await page.locator('text=Live').first().count();
  check(backendLive > 0, 'backend live indicator not shown (is the backend running?)');
  check(errors.length === 0, `console errors: ${errors.join(' | ').slice(0, 300)}`);
  console.log(`${failures.some((f) => f.startsWith(path + ':')) ? '✗' : '✓'} ${path}`);
}

// Keyboard: the skip link is the first focusable element.
await page.goto(base + '/', { waitUntil: 'domcontentloaded' });
await page.keyboard.press('Tab');
const focused = await page.evaluate(() => document.activeElement?.textContent ?? '');
if (!/skip to content/i.test(focused))
  failures.push(`/: first Tab focus was "${focused}", expected the skip link`);

await browser.close();
if (failures.length) {
  console.error('\nFailures:\n' + failures.map((f) => '  - ' + f).join('\n'));
  process.exit(1);
}
console.log('\nAll dashboard e2e/accessibility checks passed.');
