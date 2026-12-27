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
import { written } from '../apps/desktop/src/words';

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
];
const WORDS = [
  ...['pull request', 'OAuth', 'localhost', 'JSON', 'regex', 'useEffect', 'README', 'changelog'],
  ...['vitest', 'Railway', 'getUser', 'loadUser', 'TypeScript', 'API', 'Agentycs', 'GitHub'],
];
const VOICES = ['Samantha', 'Daniel', 'Karen', 'Moira'];

/** Two ways to write the same are the same. */
const SAME: Array<[RegExp, string]> = [
  [/\b10\b/g, 'ten'],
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
  const text = written(last('text'), last('names'), WORDS);
  return { text: text.trim(), first, ms: performance.now() - begun, why: lines.at(-1)?.why };
}

const work = mkdtempSync(join(tmpdir(), 'ycs-voice-'));
const cases: Array<{ file: string; want: string; names: string[]; who: string }> = [];
await Promise.all(
  VOICES.map((who) =>
    (async () => {
      for (const [i, [said, written, names = []]] of SAID.entries()) {
        const file = join(work, `${who}-${i}.aiff`);
        await run('say', ['-v', who, '-o', file, said]);
        cases.push({ file, want: written ?? said, names, who });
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

const sums = new Map<string, { words: number; wrong: number; names: number; missed: number }>();
const times: number[] = [];
const firsts: number[] = [];
for (const c of cases) {
  const r = await hear(c.file);
  const bad = wrong(plain(c.want), plain(r.text));
  const missed = c.names.filter((n) => !r.text.toLowerCase().includes(n.toLowerCase()));
  const s = sums.get(c.who) ?? { words: 0, wrong: 0, names: 0, missed: 0 };
  sums.set(c.who, {
    words: s.words + plain(c.want).length,
    wrong: s.wrong + bad,
    names: s.names + c.names.length,
    missed: s.missed + missed.length,
  });
  times.push(r.ms);
  firsts.push(r.first);
  if (bad || missed.length) console.log(`${c.who}: "${c.want}"\n   heard "${r.text}"`);
}
rmSync(work, { recursive: true });
const pc = (bad: number, of: number) => (of ? `${(100 - (100 * bad) / of).toFixed(1)} %` : '-');
for (const [who, s] of sums)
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
