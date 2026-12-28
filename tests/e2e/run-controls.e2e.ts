/**
 * Clicks the dashboard's run controls in real Chrome against an ISOLATED backend (temporary
 * database, random port), then checks each effect through the API:
 *   Approve run (awaiting_approval → queued), Resume (paused → queued), Cancel run (→ cancelled).
 * The dashboard must already run (pnpm dashboard, default http://127.0.0.1:3317); the live
 * backend and its data are not touched. Usage: pnpm test:e2e:runs
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { chromium } from 'playwright-core';
import { createApp } from '../../packages/backend/src/app';

const base = process.env.YCS_DASHBOARD_URL ?? 'http://127.0.0.1:3317';
const dir = mkdtempSync(join(tmpdir(), 'ycs-e2e-runs-'));
const app = createApp({
  dbPath: join(dir, 'e2e.sqlite'),
  dataMode: 'live',
  allowedOrigins: [base, base.replace('127.0.0.1', 'localhost')],
});
await new Promise<void>((r) => app.server.listen(0, '127.0.0.1', r));
const api = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}/v1`;
const call = async <T>(method: string, path: string, body?: unknown): Promise<T> => {
  const res = await fetch(api + path, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const j = (await res.json()) as { data: T; error?: { message: string } };
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${j.error?.message}`);
  return j.data;
};
type Run = { id: string; status: string; lease?: { token: string } };
const failures: string[] = [];
const check = (ok: boolean, msg: string) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${msg}`);
  if (!ok) failures.push(msg);
};

try {
  const P = 'e2e-runs';
  await call('POST', '/projects', { slug: P, name: 'E2E runs' });
  const reg = (key: string, name: string, caps: string[] = []) =>
    call<{ agent: { id: string } }>('POST', '/agents/register', {
      agent: {
        agentKey: key,
        provider: 'other',
        displayName: name,
        origin: 'test_client',
        capabilities: caps,
      },
      developer: { handle: 'owner', displayName: 'Owner' },
      session: { project: P, providerSessionRef: `${key}-1` },
    });
  const managed = {
    kind: 'agent' as const,
    id: (await reg('e2e:managed', 'E2E managed', ['managed_runs'])).agent.id,
  };
  const other = { kind: 'agent' as const, id: (await reg('e2e:other', 'E2E requester')).agent.id };
  const human = {
    kind: 'human' as const,
    id: (await call<Array<{ id: string }>>('GET', '/developers'))[0]!.id,
  };
  const task = async (title: string) =>
    (
      await call<{ id: string }>('POST', '/tasks', {
        project: P,
        as: human,
        title,
        assignee: managed,
      })
    ).id;
  // A: requested by another agent → awaiting the owner's approval.
  const a = await call<Run>('POST', '/runs', {
    as: other,
    taskId: await task('Approve me'),
    agent: managed,
  });
  // C: claimed by a worker (the only queued run at that point), then paused until somebody
  // signs in again (at a usage limit the work would go to the other agent instead).
  const c0 = await call<Run>('POST', '/runs', {
    as: human,
    taskId: await task('Resume me'),
    agent: managed,
  });
  const c = (
    await call<{ run: Run | null }>('POST', '/runs/claim', {
      as: managed,
      workerId: 'e2e',
      leaseSeconds: 300,
    })
  ).run!;
  if (c.id !== c0.id) throw new Error('seed: expected to claim run C');
  await call('POST', `/runs/${c.id}/complete`, {
    as: managed,
    leaseToken: c.lease!.token,
    outcome: 'failed',
    errorKind: 'auth',
    message: 'the provider asks to sign in again',
  });
  // B: requested by the owner → queued (nothing claims it).
  const b = await call<Run>('POST', '/runs', {
    as: human,
    taskId: await task('Cancel me'),
    agent: managed,
  });
  check(a.status === 'awaiting_approval', `seed: run A awaiting approval (${a.status})`);
  check((await call<Run>('GET', `/runs/${c.id}`)).status === 'paused', 'seed: run C paused');
  check(b.status === 'queued', 'seed: run B queued');

  const browser = await chromium.launch({
    ...(process.env.YCS_E2E_CHROME_PATH
      ? { executablePath: process.env.YCS_E2E_CHROME_PATH }
      : { channel: 'chrome' }),
    headless: true,
  });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(base + '/settings', { waitUntil: 'domcontentloaded' });
  await page.evaluate(
    ([apiUrl, me]) => {
      localStorage.setItem('ycs.connection', JSON.stringify({ apiUrl }));
      localStorage.setItem('ycs.me', me!);
      localStorage.removeItem('ycs.project');
    },
    [api, human.id],
  );
  await page.goto(base + '/runs', { waitUntil: 'domcontentloaded' });
  const card = (id: string, button: string) =>
    page
      .locator('div, li, article, section')
      .filter({ hasText: id })
      .filter({ has: page.getByRole('button', { name: button }) })
      .last()
      .getByRole('button', { name: button });
  const waitStatus = async (id: string, want: string) => {
    for (let i = 0; i < 40; i++) {
      const s = (await call<Run>('GET', `/runs/${id}`)).status;
      if (s === want) return s;
      await page.waitForTimeout(250);
    }
    return (await call<Run>('GET', `/runs/${id}`)).status;
  };

  await card(a.id, 'Approve run').click({ timeout: 15000 });
  check((await waitStatus(a.id, 'queued')) === 'queued', 'Approve run: awaiting_approval → queued');
  await page.getByText('Resume me').first().click({ timeout: 15000 });
  await page.waitForTimeout(600);
  await card(c.id, 'Resume').click({ timeout: 15000 });
  const cAfter = await waitStatus(c.id, 'queued');
  check(cAfter === 'queued', `Resume: paused → queued (${cAfter})`);
  await page.getByText('Cancel me').first().click({ timeout: 15000 });
  await page.waitForTimeout(600); // the row opens
  await card(b.id, 'Cancel run').click({ timeout: 15000 });
  const bAfter = await waitStatus(b.id, 'cancelled');
  check(bAfter === 'cancelled', `Cancel run: queued → ${bAfter}`);
  check(errors.length === 0, `no page errors${errors.length ? `: ${errors.join(' | ')}` : ''}`);
  await browser.close();
} catch (e) {
  failures.push(String(e));
  console.error(e);
} finally {
  await app.close();
  rmSync(dir, { recursive: true, force: true });
}
if (failures.length) {
  console.error(`\n${failures.length} failure(s)`);
  process.exit(1);
}
console.log('\nAll run controls behaved as expected.');
