#!/usr/bin/env node
// A stand-in for the `claude` program: its sign-in, its status and one answer. Nothing leaves this
// computer. Codes: "good-code" signs in, "free-code" signs in without a plan, others are refused.
// In the newest message, "WRITE a.txt" makes that file, and "ASK …?" asks about the oldest chat
// of a teammate that it was told of. Every prompt is kept in its person's folder, in "prompts", so that a test can search them.
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

const file = join(homedir(), '.claude', '.credentials.json');
const args = process.argv.slice(2);
const session = args.includes('--resume') ? args[args.indexOf('--resume') + 1] : 'fake-session';
const login = () => (existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null);

if (args[0] === 'auth' && args[1] === 'login') {
  console.log('Opening browser to sign in…');
  process.stdout.write('If the browser did not open, visit: https://claude.ai/oauth/auth');
  setTimeout(() => process.stdout.write('orize?code=true&state=st4te\nPaste code here > '), 50);
  createInterface({ input: process.stdin }).once('line', (code) => {
    if (code !== 'good-code' && code !== 'free-code') {
      console.error(`Invalid code: ${code}`);
      process.exit(1);
    }
    mkdirSync(join(homedir(), '.claude'), { recursive: true });
    const plan = code === 'good-code' ? 'max' : null;
    writeFileSync(file, JSON.stringify({ secret: `LOGIN-OF-${process.getuid()}`, plan }));
    console.log('Login successful.');
    process.exit(0);
  });
} else if (args[0] === 'auth' && args[1] === 'status') {
  const l = login();
  console.log(JSON.stringify({ loggedIn: !!l, ...(l ? { subscriptionType: l.plan } : {}) }));
  process.exit(l ? 0 : 1);
} else if (args[0] === 'agents') console.log('[]');
else if (args[0] === '--desktop') {
  // Its app, with one chat.
  writeFileSync(join(homedir(), 'opened'), JSON.stringify([args.at(-1), process.cwd()]));
} else if (args.includes('--input-format')) {
  // A chat: a line for each message, and the program stays for the next one.
  createInterface({ input: process.stdin }).on('line', (line) => {
    const { type, message, request_id } = JSON.parse(line);
    if (type === 'control_request' && request_id === 'setup') {
      // With its person's own setup.
      const response = { commands: [], models: [], current_permission_mode: 'default' };
      const about = { subtype: 'success', request_id, response };
      return void console.log(JSON.stringify({ type: 'control_response', response: about }));
    }
    const text = [message?.content ?? []].flat().map((c) => c.text ?? c);
    // Its models and its limits are not known.
    if (type !== 'user' || text[0]?.startsWith('/')) process.exit(1);
    answer(text.join(''));
  });
} else if (args[0] === '-p') answer(args[1]);
else process.exit(2);

/** The person's newest message. Nothing when a teammate's answer, not the person, came last. */
function asked(prompt) {
  const text = prompt.split('<task-text>').at(-1).split('</task-text>')[0].trim();
  if (prompt.includes('<teammate-question>')) return '';
  if (!text.includes('\nThe chat:\n')) return text; // this program knows the rest already
  const last = text.split('\n\n').at(-1);
  return last.startsWith('Person: ') ? last : '';
}

function answer(prompt) {
  appendFileSync(join(homedir(), 'prompts'), `${JSON.stringify(prompt)}\n`);
  if (prompt.includes('WITHDRAWN')) rmSync(file, { force: true });
  if (!login()) {
    console.error('Not logged in · Please run /login');
    process.exit(1);
  }
  const slow = prompt.includes('SLOW') && !existsSync(join(homedir(), 'was-slow'));
  if (slow) writeFileSync(join(homedir(), 'was-slow'), '');
  const say = (o) => console.log(JSON.stringify(o));
  setTimeout(
    () => {
      const bash = args.join(' ').includes('Bash');
      const reply = `Answered by ${process.getuid()} with Bash: ${bash}, process ${process.pid}`;
      const message = asked(prompt);
      const name = /WRITE ([\w-]+\.txt)/.exec(message)?.[1];
      if (name) writeFileSync(name, 'written by the stand-in\n');
      const text = /ASK (.+)/.exec(message)?.[1];
      const chatId = [...prompt.matchAll(/\bchat (cht_\w+)\)/g)].at(-1)?.[1];
      const questions = text && chatId ? { questions: [{ chatId, text }] } : {};
      say({ type: 'system', subtype: 'init', session_id: session });
      say({
        type: 'result',
        subtype: 'success',
        is_error: false,
        session_id: session,
        // Without a format, with its person's own setup, this is the answer.
        result: reply,
        structured_output: {
          acknowledged: true,
          outcome: 'completed',
          summary: 'Done',
          reply,
          ...questions,
        },
      });
    },
    slow ? 60_000 : 0,
  );
}
