/**
 * How well dictation hears, on this Mac: sentences spoken by its own voices, and files of a person if there are any.
 *
 *   node_modules/.bin/tsx scripts/voice-cases.ts <the dictate program> [folder with 01.wav, 01.txt, …]
 *
 * Nothing is sent anywhere. What it makes is deleted at the end.
 */
import { execFile, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { TERMS, written } from '../apps/desktop/src/words';

const run = promisify(execFile);
const [program, own] = process.argv.slice(2);
if (!program) throw new Error('Which program?');

/** What is said, what should be written if that differs, and the names in it. */
const SAID: Array<[said: string, written?: string, names?: string[]]> = [
  ['Write a friendly email to Anna that moves our meeting to Friday.'],
  ['Summarize this document in five short points for my boss.'],
  ['What is the difference between a loan and a lease?'],
  ['Plan a week of dinners for two people who do not eat meat.'],
  ['Make a table of the three phones and say which one I should buy.'],
  ['Rewrite the second paragraph so that it sounds less formal.'],
  ['Can you explain that again, but as if I were ten years old?'],
  ['Translate the last sentence into Spanish and French.'],
  ['Draw a bar chart of our sales for the last six months.'],
  ['Find the mistake in my calculation and show me the right steps.'],
  ['Open a pull request with these changes.', undefined, ['pull request']],
  ['The tests fail in continuous integration, but they pass on my computer.'],
  ['Fix the OAuth callback on localhost.', undefined, ['OAuth', 'localhost']],
  ['Parse the JSON with a regex and log what is left.', undefined, ['JSON', 'regex']],
  [
    'Add a use effect hook that loads the user.',
    'Add a useEffect hook that loads the user.',
    ['useEffect'],
  ],
  [
    'Update the read me and the change log.',
    'Update the README and the changelog.',
    ['README', 'changelog'],
  ],
  [
    'Run vee test again and show me what fails.',
    'Run vitest again and show me what fails.',
    ['vitest'],
  ],
  ['Deploy the backend to Railway.', undefined, ['Railway']],
  [
    'Rename the function get user to load user.',
    'Rename the function getUser to loadUser.',
    ['getUser', 'loadUser'],
  ],
  [
    'Write a type script interface for the A P I response.',
    'Write a TypeScript interface for the API response.',
    ['TypeScript', 'API'],
  ],
  // Never looked at while the rules in words.ts were made.
  ['Remind me what we decided about the budget last week.'],
  ['Give me three names for a small coffee shop near the sea.'],
  ['Is it cheaper to rent a van or to take the train?'],
  ['Shorten this text to two sentences and keep the date.'],
  ['Write a polite answer that says no to the invitation.'],
  ['Check whether the login page works on a small screen.'],
  ['Why does the page jump when the picture loads?'],
  ['Show me the last five commits and who made them.'],
  ['Explain what this function does in one sentence.'],
  ['Add a dark mode and test it on a phone.'],
  [
    'Install the package with N P M and restart the server.',
    'Install the package with npm and restart the server.',
    ['npm'],
  ],
  [
    'Move the token out of the U R L and into a header.',
    'Move the token out of the URL and into a header.',
    ['URL'],
  ],
  ['Push the branch to GitHub and open a pull request.', undefined, ['GitHub', 'pull request']],
  ['Convert this file from JavaScript to TypeScript.', undefined, ['JavaScript', 'TypeScript']],
  ['Write a SQL query that counts the orders per day.', undefined, ['SQL']],
  ['Start the Docker container and read its log.', undefined, ['Docker']],
  ['Replace use state with a reducer.', 'Replace useState with a reducer.', ['useState']],
  ['Return a U U I D from the A P I.', 'Return a UUID from the API.', ['UUID', 'API']],
  ['Is there a webhook for failed payments?', undefined, ['webhook']],
  ['Center the button with C S S.', 'Center the button with CSS.', ['CSS']],
];
SAID.push(
  ['Store the session in PostgreSQL and not in a file.', undefined, ['PostgreSQL']],
  ['Why is the webhook called twice?', undefined, ['webhook']],
  ['Build a Docker image for the server.', undefined, ['Docker']],
  ['The J SON file is not valid.', 'The JSON file is not valid.', ['JSON']],
  ['Log in with OAuth and keep the token.', undefined, ['OAuth']],
  ['Move this script from JavaScript to Python.', undefined, ['JavaScript']],
  ['Write a test with Playwright for the login page.', undefined, ['Playwright']],
  ['Ask Claude and Gemini to compare both plans.', undefined, ['Claude', 'Gemini']],
  ['Run N P M install in the web folder.', 'Run npm install in the web folder.', ['npm']],
  ['Put the A P I key into the settings.', 'Put the API key into the settings.', ['API']],
  ['Open localhost and look at the menu.', undefined, ['localhost']],
  ['Use Tailwind for the colors of the buttons.', undefined, ['Tailwind']],
  ['Book a table for four people on Saturday evening.'],
  ['My doctor said that I should walk more, so make me a plan.'],
  ['Which of these two offers is better over three years?'],
  ['Write a short speech for the birthday of my mother.'],
);
/** Written after the last rule in words.ts. Once a rule is made from one of them, they prove nothing: write others. */
const NEW = SAID.length;
SAID.push(
  ['Add OAuth to the settings page.', undefined, ['OAuth']],
  ['Send the order to our webhook.', undefined, ['webhook']],
  ['Move the data from SQLite to PostgreSQL.', undefined, ['SQLite', 'PostgreSQL']],
  ['Does the Docker image start on my Mac?', undefined, ['Docker']],
  ['Save the answer as JSON.', undefined, ['JSON']],
  ['Start it on localhost first.', undefined, ['localhost']],
  ['The README is too long.', undefined, ['README']],
  ['Update N P M and try again.', 'Update npm and try again.', ['npm']],
  ['Make the site faster on Vercel.', undefined, ['Vercel']],
  ['Ask Codex to review the middleware.', undefined, ['Codex', 'middleware']],
  ['Rewrite the component in TypeScript.', undefined, ['TypeScript']],
  ['Open the pull request on GitHub.', undefined, ['pull request', 'GitHub']],
  ['Jason sent me a list of local shops, please sort it.'],
  ['How much water should I drink on a hot day?'],
);
/** What the app would give it: the usual terms, and names of the chat's repository. */
const NAMES = [
  'getUser',
  'loadUser',
  'run-end.ts',
  'chat-files.ts',
  'composer.tsx',
  'after-answer.ts',
];
const WORDS = [...NAMES, ...TERMS];
const VOICES = ['Samantha', 'Daniel', 'Karen', 'Moira'];

/** Two ways to write the same are the same. */
const SAME: Array<[RegExp, string]> = [
  [/\b10\b/g, 'ten'],
  [/\b2\b/g, 'two'],
  [/\b2nd\b/g, 'second'],
  [/\b6\b/g, 'six'],
  [/\b5\b/g, 'five'],
  [/\b3\b/g, 'three'],
  [/\bback end\b/g, 'backend'],
  [/\bcall back\b/g, 'callback'],
];
const plain = (s: string) =>
  SAME.reduce((t, [a, b]) => t.replace(a, b), s.toLowerCase())
    .replace(/[’']/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .split(' ')
    .filter(Boolean);
/** How many words must be changed, added or taken out. */
function wrong(want: string[], got: string[]): number {
  let row = got.map((_, i) => i + 1);
  want.forEach((w, i) => {
    let before = i;
    row = row.map((up, j) => {
      const left = j ? now[j - 1]! : i + 1;
      const cost = Math.min(up + 1, left + 1, before + (w === got[j] ? 0 : 1));
      before = up;
      return (now[j] = cost);
    });
  });
  return row.at(-1) ?? want.length;
}
const now: number[] = [];

async function hear(file: string, language = 'en-US') {
  const begun = performance.now();
  const p = spawn(program!, ['read', language, file], {
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  p.stdin.write(`${JSON.stringify({ words: WORDS })}\n`);
  let all = '';
  let first = 0;
  p.stdout.on('data', (d: Buffer) => {
    all += d.toString();
    if (!first && all.includes('"is":"text"')) first = performance.now() - begun;
  });
  await new Promise((r) => p.once('close', r));
  const lines = all
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l) as Record<string, string>);
  const last = (is: string) => lines.findLast((l) => l.is === is)?.done ?? '';
  const text = written(last('text'), last('names'), NAMES);
  return {
    text: text.trim(),
    second: last('names'),
    first,
    ms: performance.now() - begun,
    why: lines.at(-1)?.why,
  };
}

const work = mkdtempSync(join(tmpdir(), 'ycs-voice-'));
const cases: Array<{ file: string; want: string; names: string[]; who: string; isNew?: boolean }> =
  [];
await Promise.all(
  VOICES.map((who) =>
    (async () => {
      for (const [i, [said, written, names = []]] of SAID.entries()) {
        const file = join(work, `${who}-${i}.aiff`);
        await run('say', ['-v', who, '-o', file, said]);
        cases.push({ file, want: written ?? said, names, who, isNew: i >= NEW });
      }
    })(),
  ),
);
if (own && existsSync(own))
  for (const f of readdirSync(own).filter((x) => /\.(wav|aiff|m4a|caf)$/.test(x)))
    cases.push({
      file: join(own, f),
      want: readFileSync(join(own, f.replace(/\.\w+$/, '.txt')), 'utf8').trim(),
      names: [],
      who: 'a person',
    });

type Sum = { words: number; wrong: number; names: number; missed: number };
const sums = new Map<string, Sum>();
const parts = new Map<string, Sum>();
const times: number[] = [];
const firsts: number[] = [];
// Four at once hear the same, and it is over sooner. The times come from one at a time.
const queue = cases.map((c, i) => ({ c, i }));
const heard: Array<Awaited<ReturnType<typeof hear>>> = [];
for (const c of cases.filter((_, i) => i % 8 === 0)) {
  const r = await hear(c.file);
  times.push(r.ms);
  firsts.push(r.first);
}
await Promise.all(
  [1, 2, 3, 4].map(async () => {
    for (let q = queue.shift(); q; q = queue.shift()) heard[q.i] = await hear(q.c.file);
  }),
);
for (const [i, c] of cases.entries()) {
  const r = heard[i]!;
  const bad = wrong(plain(c.want), plain(r.text));
  const missed = c.names.filter((n) => !r.text.toLowerCase().includes(n.toLowerCase()));
  for (const [m, key] of [[sums, c.who] as const, [parts, c.isNew ? 'New' : 'Known'] as const]) {
    const s = m.get(key) ?? { words: 0, wrong: 0, names: 0, missed: 0 };
    m.set(key, {
      words: s.words + plain(c.want).length,
      wrong: s.wrong + bad,
      names: s.names + c.names.length,
      missed: s.missed + missed.length,
    });
  }
  if (bad || missed.length) console.log(`${c.who}: "${c.want}"\n   heard "${r.text}"`);
  if (missed.length) console.log(`   for names "${r.second}"`);
}
rmSync(work, { recursive: true });
const pc = (bad: number, of: number) => (of ? `${(100 - (100 * bad) / of).toFixed(1)} %` : '-');
for (const [who, s] of [...sums, ...parts])
  console.log(`${who}: words ${pc(s.wrong, s.words)}, names ${pc(s.missed, s.names)}`);
const all = [...sums.values()].reduce((a, b) => ({
  words: a.words + b.words,
  wrong: a.wrong + b.wrong,
  names: a.names + b.names,
  missed: a.missed + b.missed,
}));
const p95 = (x: number[]) => Math.round(x.sort((a, b) => a - b)[Math.floor(x.length * 0.95)]!);
console.log(
  `All: words ${pc(all.wrong, all.words)}, names ${pc(all.missed, all.names)}; ` +
    `whole file ${p95(times)} ms, first words ${p95(firsts)} ms (95 %, with the start of the program)`,
);
