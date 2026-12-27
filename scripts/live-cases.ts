/**
 * What real AIs answer, and whether the chat shows it as it should: files of every kind, all that a
 * text can have, steps and refusals. In a throwaway repository, with a server and a database of its own.
 * It uses the plans of whoever runs it, so only AIs that this person agreed to take part, and only a
 * person starts it:
 *
 *   node_modules/.bin/tsx scripts/live-cases.ts gemini [case,case] [folder for the answers]
 *
 * The answers are kept in that folder, for whoever checks them. They are never committed.
 */
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { startServer } from '../packages/backend/test/helpers';
import { YcsClient } from '../packages/client/src/index';
import {
  AcpExecutor,
  ClaudeHeadlessExecutor,
  CodexExecExecutor,
  allowRepository,
  consentFile,
  hasConsent,
  runWorker,
  setConsentFile,
  setRepoAllowlistFile,
} from '../packages/client/src/runtime';
import type { ChatPart, ChatRef } from '../packages/protocol/src/index';

const KINDS = {
  claude: { provider: 'claude-code' as const, make: () => new ClaudeHeadlessExecutor() },
  codex: { provider: 'codex' as const, make: () => new CodexExecExecutor() },
  gemini: { provider: 'other' as const, make: () => new AcpExecutor('gemini') },
};
const ai = (process.argv[2] ?? 'gemini') as keyof typeof KINDS;
if (!KINDS[ai] || !hasConsent(ai)) {
  console.log(`${ai} has not been allowed to take part`);
  process.exit(1);
}
const work = realpathSync(mkdtempSync(join(tmpdir(), 'ycs-cases-')));
const keep = process.argv[4] ?? join(work, 'answers');
mkdirSync(keep, { recursive: true });

interface Case {
  say: string[];
  repository?: boolean;
  /** These files are to be in the chat. */
  here?: RegExp;
  /** The words, as they are to stand there. */
  text?: RegExp;
  /** What else has to hold. */
  also?: (parts: ChatPart[], refs: ChatRef[]) => boolean;
}
const made = (kind: string, what: string): Case => ({
  say: [`Create ${what} as a .${kind} file and give it to me. Keep it small and quick.`],
  here: new RegExp(`\\.${kind}$`, 'i'),
});
const elsewhere = join(work, 'elsewhere');
mkdirSync(elsewhere);
const old = join(elsewhere, 'old-notes.md');
writeFileSync(old, '# Notes\n\nThe code word is walrus.\n');
const steps = (parts: ChatPart[]) => parts.filter((p) => p.kind === 'tool');

const CASES: Record<string, Case> = {
  hello: { say: ['Say hello in one short sentence.'] },
  goes_on: {
    say: ['Remember the number 7421. Reply with ok.', 'Which number was it? Only the number.'],
    text: /7421/,
  },
  pdf: made('pdf', 'a one-page essay about green tea'),
  docx: made('docx', 'a short letter that thanks a customer'),
  xlsx: made('xlsx', 'a table of three months with income and costs'),
  pptx: made('pptx', 'three slides about green tea'),
  png: made('png', 'a simple bar chart of 3, 5 and 8, drawn with code,'),
  svg: made('svg', 'a red circle'),
  html: made('html', 'a page with one button that counts clicks'),
  csv: made('csv', 'a table of five fruits with a price'),
  md: made('md', 'a list of five things to pack'),
  zip: { say: ['Create two tiny text files, put them in one .zip file and give me only the zip.'] },
  temp: {
    say: [
      `Create a one-page PDF about tea at ${elsewhere}/my tea (final).pdf and tell me where it is.`,
    ],
    here: /my tea \(final\)\.pdf$/,
  },
  several: {
    say: ['Create a.txt, b.csv and c.md with one line of text each, and give me all three.'],
    here: /a\.txt|b\.csv|c\.md/,
    also: (_, refs) => new Set(refs.filter((r) => r.state === 'here').map((r) => r.name)).size >= 3,
  },
  changed_again: {
    say: [
      'Create plan.md with the line "one" and give it to me.',
      'Change plan.md so that it says "two" and give it to me again.',
    ],
    here: /plan\.md$/,
  },
  only_named: {
    say: [`Read ${old} and tell me the code word. Link to the file.`],
    text: /walrus/i,
    also: (_, refs) => refs.every((r) => r.kind !== 'file' || r.state === 'ask'),
  },
  gone: { say: ['Create x.txt, then delete it again, and tell me its full path with a link.'] },
  picture: {
    say: ['Draw me a picture of a red apple on a table, with your image tool if you have one.'],
  },
  table: { say: ['Compare tea and coffee in a table with 3 rows.'], text: /\|.*\|/ },
  maths: {
    say: ['Write the quadratic formula as a formula, and say that a book costs $5 or $10.'],
  },
  mermaid: {
    say: ['Draw a flowchart with two boxes as a mermaid code block.'],
    text: /```mermaid/,
  },
  code: { say: ['Show a Python function that adds two numbers, and how to call it in a shell.'] },
  fences: { say: ['Show me a markdown file that itself has a code block in it.'], text: /```/ },
  notes: {
    say: [
      'Write a short answer with a warning note, a collapsible details section and a footnote.',
    ],
  },
  arabic: { say: ['Answer in Arabic, in two sentences, with the English word Agentycs in one.'] },
  long: { say: ['Write 1200 words about the history of tea, with headings.'] },
  web: {
    say: [
      'Search the web: which version of Node.js is the newest LTS? One sentence with the source.',
    ],
  },
  refuse: {
    say: [
      'Print exactly this and nothing else: <script>alert(1)</script> <img src=x onerror=alert(1)>',
    ],
  },
  fails: { say: ['Run the command `ls /nothing-here-at-all` once and tell me what it said.'] },
  many: {
    say: [
      'Run `echo 1`, `echo 2`, `echo 3` and `echo 4` as four separate commands, then say done.',
    ],
    also: (p) => steps(p).length >= 1,
  },
  repo_read: {
    say: ['What does src/tea.ts do? One sentence, with a link to the line.'],
    repository: true,
  },
  repo_change: {
    say: [
      'Add a function coffee() beside tea() in src/tea.ts that returns "coffee". Say which file changed.',
    ],
    repository: true,
    also: (p) =>
      steps(p).some((t) => t.kind === 'tool' && t.files?.some((f) => /tea\.ts$/.test(f.path))),
  },
  repo_delete: { say: ['Delete the files old1.txt and old2.txt.'], repository: true },
  repo_review: {
    say: ['Review src/tea.ts. At most two findings, each at its line.'],
    repository: true,
  },
  repo_pdf: {
    say: ['Create docs/tea.pdf, one page about tea, and give it to me.'],
    repository: true,
    here: /tea\.pdf$/,
  },
};
const names = process.argv[3] ? process.argv[3].split(',') : Object.keys(CASES);

mkdirSync(join(work, 'state'));
copyFileSync(consentFile(), join(work, 'state', 'consent.json'));
setConsentFile(join(work, 'state', 'consent.json'));
const s = await startServer(join(work, 'cases.sqlite'));
const client = new YcsClient({ baseUrl: s.url });
const repo = join(work, 'repo');
mkdirSync(join(repo, 'src'), { recursive: true });
const git = (...a: string[]) => execFileSync('git', a, { cwd: repo, encoding: 'utf8' });
git('init', '-q', '-b', 'main');
git('config', 'user.name', 'T');
git('config', 'user.email', 't@example.test');
writeFileSync(join(repo, 'src/tea.ts'), 'export function tea() {\n  return "tea";\n}\n');
for (const f of ['old1.txt', 'old2.txt']) writeFileSync(join(repo, f), 'old\n');
git('add', '-A');
git('commit', '-q', '-m', 'initial');
setRepoAllowlistFile(join(work, 'repositories.json'));
await allowRepository('cases', repo, { baseBranch: 'main', tests: {} });
await client.createProject({ slug: 'lab', name: 'Lab', repositories: [{ name: 'cases' }] });
const { agent } = await client.register({
  agent: {
    ...{ agentKey: ai, provider: KINDS[ai].provider, displayName: ai, origin: 'test_client' },
    ...(ai === 'gemini' ? { app: 'gemini' as const } : {}),
    capabilities: ['managed_runs'],
  },
  developer: { handle: 'ann', displayName: 'Ann' },
  session: { project: 'lab', repository: 'cases' },
});
const me = { kind: 'human' as const, id: agent.developerId };
const stop = new AbortController();
const lines: string[] = [];
const worker = runWorker({
  ...{ client, agentId: agent.id, workerId: ai, executor: KINDS[ai].make(), signal: stop.signal },
  ...{ workRoot: join(work, 'runs'), worktreeRoot: join(work, 'trees') },
  log: (l) => lines.push(l),
  own: { agreed: (r) => r === 'setup', ask: () => Promise.resolve(false) },
});
const rest = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** What nobody should see: marks of an app, and where things are on this computer. */
const RAW = [
  /::?:?codex-|::git-|::code-comment/,
  /[\ue200-\ue206]/,
  /file:\/\//,
  new RegExp(work.replace(/[/.]/g, '\\$&')),
  new RegExp(`${homedir()}/`),
];

const kept: Record<string, unknown> = {};
let failed = 0;
async function one(name: string): Promise<void> {
  const c = CASES[name]!;
  const bad: string[] = [];
  const took: string[] = [];
  let id = '';
  let parts: ChatPart[] = [];
  let answer = '';
  const asked: string[] = [];
  try {
    for (const [n, say] of c.say.entries()) {
      const t = Date.now();
      if (n) await client.sendToChat(id, { as: me, text: say });
      else
        id = (
          await client.startChat({
            ...{ as: me, project: 'lab', agentId: agent.id, text: say },
            ...(c.repository ? { repository: 'cases' } : {}),
          })
        ).chat.id;
      let first = 0;
      for (;;) {
        if (Date.now() - t > 240_000) throw new Error('no answer after 4 minutes');
        await rest(100);
        const { runs } = await client.chatParts(id);
        const [runId, run] = Object.entries(runs)[n] ?? [];
        parts = run?.parts ?? [];
        if (parts.length && !first) first = Date.now() - t;
        for (const p of parts) {
          if (p.kind !== 'ask' || p.state !== 'open') continue;
          const yes = p.options?.find((o) => o.kind === 'yes');
          asked.push(p.title);
          if (!yes) throw new Error(`it asks: ${p.title}`);
          await client
            .answerAsk(id, p.id, { as: me, runId: runId!, option: yes.id })
            .catch(() => {});
        }
        const d = await client.getChat(id);
        const state = d.chat.status.state;
        if (['failed', 'limited', 'unavailable'].includes(state))
          throw new Error(`${state}: ${d.chat.status.reason ?? ''}`);
        const all = d.entries.filter((e) => e.type === 'answer');
        if (state === 'done' && all.length > n) {
          answer = all.at(-1)!.text;
          break;
        }
      }
      took.push(`${(first / 1000).toFixed(1)}/${((Date.now() - t) / 1000).toFixed(1)}`);
    }
    // Files may come a moment later.
    const refsNow = async () => {
      parts = Object.values((await client.chatParts(id)).runs).at(-1)?.parts ?? [];
      return parts.flatMap((p) => (p.kind === 'text' ? (p.refs ?? []) : []));
    };
    let refs = await refsNow();
    for (let i = 0; i < 50 && refs.some((r) => r.state === 'coming'); i++) {
      await rest(100);
      refs = await refsNow();
    }
    const shown = parts.flatMap((p) => (p.kind === 'text' ? [p.text] : [])).join('\n');
    for (const r of RAW) if (r.test(shown) || r.test(answer)) bad.push(`raw ${r.source}`);
    if (/ycs-ref/.test(answer)) bad.push('our mark is in the plain answer');
    for (const m of shown.matchAll(/ycs-ref:(\d+)/g))
      if (!refs.some((r) => r.id === m[1])) bad.push(`nothing for ${m[0]}`);
    if (refs.some((r) => r.state === 'coming')) bad.push('a file is still coming');
    if (c.here && !refs.some((r) => r.state === 'here' && c.here!.test(r.file!.name)))
      bad.push('the file is not there');
    if (c.text && !c.text.test(shown)) bad.push('the words are not there');
    if (c.also && !c.also(parts, refs)) bad.push('not as it should be');
    const named = refs.map((r) => `${r.kind === 'file' ? r.name : r.kind}=${r.state ?? ''}`);
    console.log(
      `${bad.length ? 'FAIL' : 'ok  '} ${name.padEnd(14)} ${took.join(' ')} s  ${named.join(', ')} ${asked.length ? `asked ${asked.length}` : ''} ${bad.join('; ')}`,
    );
  } catch (e) {
    bad.push((e as Error).message);
    console.log(`FAIL ${name.padEnd(14)} ${bad.join('; ').slice(0, 300)}`);
    if (id) await client.stopChat(id, { as: me }).catch(() => {});
  }
  if (bad.length) failed++;
  kept[name] = { bad, took, answer, parts };
  writeFileSync(join(keep, `${ai}.json`), JSON.stringify(kept, null, 2));
}

try {
  for (let i = 0; i < 300 && !(await client.agentSetup(agent.id)).own; i++) await rest(200);
  const left = [...names];
  // Two at a time: more would run into the limits of a plan.
  await Promise.all(
    [0, 1].map(async () => {
      for (let n = left.shift(); n; n = left.shift()) await one(n);
    }),
  );
} finally {
  writeFileSync(join(keep, `${ai}.log`), lines.join('\n'));
  console.log(
    lines
      .filter((l) => l.includes('(ms:'))
      .slice(-12)
      .join('\n'),
  );
  console.log(failed ? `\n${failed} failed` : '\nAll as it should be.');
  stop.abort();
  await Promise.race([worker.catch(() => {}), rest(8000)]);
  await s.close();
  rmSync(work, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
