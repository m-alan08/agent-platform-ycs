#!/usr/bin/env node
/**
 * Stand-in for the sign-in of a maker's program, with the words of the real ones (tried 2026-12-25).
 * What it does comes from the environment or, as providers get little of that, from plan.json beside it.
 */
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const dir =
  process.env.HOME && existsSync(join(process.env.HOME, 'plan.json')) ? process.env.HOME : here;
const plan = JSON.parse(readFileSync(join(dir, 'plan.json'), 'utf8'));
const mark = join(dir, 'signed-in');
const args = process.argv.slice(2);
appendFileSync(join(dir, 'calls'), args.join(' ') + '\n');
const later = (ms, f) => setTimeout(f, ms);
const signIn = () => writeFileSync(mark, plan.free ? 'free' : 'yes');

if (args[0] === 'auth' && args[1] === 'status') {
  const yes = existsSync(mark);
  if (yes)
    console.log(JSON.stringify({ loggedIn: true, subscriptionType: plan.free ? 'free' : 'max' }));
  else console.log('Not logged in');
  process.exit(yes ? 0 : 1);
} else if (args[0] === 'login' && args[1] === 'status') process.exit(existsSync(mark) ? 0 : 1);
else if (args[0] === 'app-server') {
  const send = (m) => console.log(JSON.stringify(m));
  createInterface({ input: process.stdin }).on('line', (l) => {
    const m = JSON.parse(l);
    if (m.method === 'initialize') send({ id: m.id, result: {} });
    if (m.method !== 'account/login/start') return;
    const code = m.params.type === 'chatgptDeviceCode';
    if (!code && plan.portTaken) return send({ id: m.id, error: { code: -1, message: 'port' } });
    send({
      id: m.id,
      result: code
        ? {
            type: m.params.type,
            loginId: 'a',
            verificationUrl: 'https://auth.openai.com/codex/device',
            userCode: 'ABCD-1234',
          }
        : {
            type: 'chatgpt',
            loginId: 'a',
            authUrl: plan.page ?? 'https://auth.openai.com/oauth/authorize?x=1',
          },
    });
    if (plan.returns !== undefined)
      later(plan.returns, () => {
        if (!plan.refuses) signIn();
        send({
          method: 'account/login/completed',
          params: { loginId: 'a', success: !plan.refuses, error: null },
        });
      });
  });
} else {
  if (plan.offline) {
    console.error('Error: error sending request for url (https://auth.example/device)');
    process.exit(1);
  }
  const page = plan.page ?? 'https://claude.ai/oauth/authorize?code=true&x=1';
  // The address comes in two pieces: half of it is not one.
  process.stdout.write(
    `Opening browser to sign in…\nIf the browser didn't open, visit:\n${page.slice(0, 25)}`,
  );
  later(50, () => process.stdout.write(`${page.slice(25)}\nPaste code here if prompted > `));
  if (plan.returns !== undefined) later(plan.returns, () => (signIn(), process.exit(0)));
  createInterface({ input: process.stdin }).on('line', (l) => {
    if (l === 'good-code#state') return (signIn(), process.exit(0));
    console.error(`Couldn't log in: That code wasn't accepted: ${l}`);
    process.exit(1);
  });
}
