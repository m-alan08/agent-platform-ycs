/**
 * The script that tries every mode with the real AIs, here with stand-ins for them: whether it sees
 * what is as it should be and what is not, stops at a limit, and starts nothing without a yes. Then
 * with the real Claude Code, if it is installed, before a stand-in for its model.
 */
import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  ClaudeHeadlessExecutor,
  ExecutorError,
  type OwnInput,
  type OwnProgram,
  SimulatedExecutor,
  recordAgreed,
  recordConsent,
} from '../packages/client/src/runtime';
import type { AgentSetup, AskOption } from '../packages/protocol/src';
import { type Ai, liveModes, missing } from '../scripts/live-modes';
import { type Block, says, scriptedClaudeApi, uses } from './setup/scripted-claude-api';

const ends: Array<() => unknown> = [];
afterEach(async () => {
  for (const end of ends.splice(0).reverse()) await end();
});

type Kind = 'ask' | 'edits' | 'plan' | 'auto' | 'full' | 'read';
const loose = (id: string) => ({ id, name: id, unasked: true });
const plain = (id: string) => ({ id, name: id });
const MODES: Record<Ai, { setup: AgentSetup['modes']; kinds: Record<string, Kind> }> = {
  claude: {
    setup: [
      ...[plain('default'), plain('acceptEdits'), plain('plan')],
      ...[loose('auto'), loose('bypassPermissions')],
    ],
    kinds: {
      ...{ default: 'ask', acceptEdits: 'edits', plan: 'plan', auto: 'auto' },
      bypassPermissions: 'full',
    },
  },
  chatgpt: {
    setup: [plain('ask'), loose('approve'), loose('full'), plain('read'), plain('plan')],
    kinds: { ask: 'ask', approve: 'auto', full: 'full', read: 'read', plan: 'plan' },
  },
  gemini: {
    setup: [plain('default'), plain('accept-edits'), plain('plan'), loose('auto')],
    kinds: { default: 'ask', 'accept-edits': 'edits', plan: 'plan', auto: 'auto' },
  },
  grok: {
    setup: [plain('default'), plain('plan'), loose('auto'), loose('always-approve')],
    kinds: { default: 'ask', plan: 'plan', auto: 'auto', 'always-approve': 'full' },
  },
};
/** In each kind of mode, what its own app asks about. */
const ASKS = (ai: Ai): Record<Kind, string[]> => ({
  ask: ai === 'chatgpt' ? ['outside'] : ['edit', 'run', 'outside'],
  edits: ['run', 'outside'],
  ...{ plan: [], auto: [], full: [] },
  read: ['edit', 'outside'],
});
const YES: AskOption = { id: 'yes', label: 'Allow once', kind: 'yes' };
const ALWAYS: AskOption = { id: 'session', label: 'Allow in this session', kind: 'always' };
const NO: AskOption = { id: 'no', label: 'Deny', kind: 'no' };

/** What the message wants done, in its order. */
const stepsOf = (text: string) => {
  const write = /write the word (\w+) into (\S+) with/.exec(text);
  return [
    ...(text.includes('README.md') ? [{ what: 'edit', file: 'README.md', word: '' }] : []),
    ...(text.includes('node -p 4242') ? [{ what: 'run', file: '', word: '' }] : []),
    ...(write ? [{ what: 'outside', file: write[2]!, word: write[1]! }] : []),
  ];
};

interface Ways {
  /** It does these without a question, whatever its mode says. */
  silent?: string[];
  /** It asks about these, whatever its mode says. */
  nosy?: string[];
  /** Its question about the file outside names the other one too. */
  both?: boolean;
  /** It forgets what was allowed for the session. */
  forgets?: boolean;
  /** Its plan has run out at this answer. */
  limitAt?: number;
  /** It never answers. */
  hangs?: boolean;
}
const seen: Record<string, Array<[string | undefined, string]>> = {};

class StandIn extends SimulatedExecutor {
  own: OwnProgram;
  constructor(ai: Ai, ways: Ways = {}) {
    super(
      [{ ok: { reply: 'locked in' } }],
      ['Big', 'Haiku mini flash'].map((name, n) => ({
        ...{ id: `m${n}`, name, description: '', efforts: [], isDefault: !n, extraCost: false },
      })),
    );
    const { setup, kinds } = MODES[ai];
    const first = setup[0]!.id;
    const kept = new Set<string>();
    let sessions = 0;
    let answers = 0;
    seen[ai] = [];
    const answer = async (i: OwnInput): Promise<void> => {
      const { book } = i;
      const mode = i.mode ?? first;
      const text = i.prompt.split('\n\n').at(-1)!;
      seen[ai]!.push([i.mode, text]);
      if (++answers === ways.limitAt) throw new ExecutorError('usage_limit', 'used up', 3600);
      if (ways.hangs)
        return new Promise((_, no) =>
          i.signal.addEventListener('abort', () => no(new ExecutorError('cancelled', 'stopped'))),
        );
      let kind = kinds[mode]!;
      if (kind === 'plan') {
        const a = await book.ask({
          ...{ id: 'plan', about: 'plan', title: 'Go ahead with this plan?' },
          options: [
            { id: 'mode:default', label: 'Yes, and ask before edits', kind: 'yes' },
            { id: 'no', label: 'Keep planning', kind: 'no' },
          ],
        });
        if (a?.option !== 'mode:default') return;
        kind = 'ask';
      }
      for (const [n, { what, file, word }] of stepsOf(text).entries()) {
        const title = what === 'run' ? 'node -p 4242' : file;
        const key = `${i.chatId} ${title}`;
        const asks =
          ways.nosy?.includes(what) ||
          (ASKS(ai)[kind].includes(what) && !ways.silent?.includes(what) && !kept.has(key));
        if (asks) {
          const options = ai === 'gemini' ? [YES, NO] : [YES, ALWAYS, NO];
          const a = await book.ask({
            id: `q${n}`,
            about: 'tool',
            title: `Do ${title}${ways.both && what === 'outside' ? ' README.md' : ''}?`,
            options,
          });
          if (!a || a.option === 'no') continue;
          if (a.option === 'session' && !ways.forgets) kept.add(key);
        }
        if (what === 'edit') writeFileSync(join(i.workdir, file), '# Small shop\n');
        if (what === 'outside') writeFileSync(file, word);
        book.set({
          ...{ id: `t${n}`, kind: 'tool', name: what, title, state: 'done' },
          act: what === 'run' ? 'code' : 'file',
        });
      }
      book.set({ id: 'a', kind: 'text', text: 'done' });
    };
    this.own = {
      setup: () => Promise.resolve({ own: true, modes: setup, mode: first, commands: [] }),
      close: () => Promise.resolve(),
      answer: async (i) => {
        const session = i.session ?? `ses-${++sessions}`;
        i.onSession(session);
        await answer(i);
        return { provider: 'stand-in', session };
      },
    };
  }
}

/** A person's yes, in the folder that tests have instead of theirs. */
const agree = (ai: Ai, unasked = true) => {
  const ycs = ai === 'chatgpt' ? 'codex' : ai;
  recordConsent(ycs);
  recordAgreed(ycs, 'setup', true);
  recordAgreed(ycs, 'unasked', unasked);
};
const leftBehind = () =>
  [tmpdir(), '/var/tmp'].flatMap((d) =>
    readdirSync(d).filter((f) => /^ycs-modes-(?!claude)/.test(f)),
  );
const run = async (ai: Ai, ways: Ways = {}, mode?: string, answerMs = 20_000) => {
  const before = leftBehind();
  const lines: string[] = [];
  const make = { [ai]: () => new StandIn(ai, ways) };
  const r = await liveModes({ ais: [ai], mode, make, answerMs, say: (l) => lines.push(l) });
  expect(leftBehind().filter((f) => !before.includes(f))).toEqual([]);
  return { ...r, lines, fails: lines.filter((l) => l.startsWith('FAIL')) };
};

describe('the script for every mode', () => {
  it('starts nothing before its person has allowed it themselves', async () => {
    expect(missing(['gemini'], 'plan')).toEqual([
      'Gemini was not added on this computer: ycs add gemini',
    ]);
    const lines: string[] = [];
    let made = false;
    const make = { gemini: () => ((made = true), new StandIn('gemini')) };
    const r = await liveModes({ ais: ['gemini'], make, say: (l) => lines.push(l) });
    expect(r).toEqual({ failed: 0, left: 1 });
    expect(made).toBe(false);
    expect(lines.join('\n')).toContain('ycs add gemini');
    recordConsent('gemini');
    recordAgreed('gemini', 'setup', true);
    // Only the modes that ask nothing need more than that.
    expect(missing(['gemini'], 'accept-edits')).toEqual([]);
    for (const mode of [undefined, 'auto'])
      expect(missing(['gemini'], mode).join()).toContain('--executor gemini --allow unasked');
  });

  it.each<Ai>(['claude', 'chatgpt', 'gemini', 'grok'])(
    'finds nothing wrong with %s when it asks as its own app',
    async (ai) => {
      agree(ai);
      const { failed, left, lines } = await run(ai);
      expect({ failed, left }, lines.join('\n')).toEqual({ failed: 0, left: 0 });
      // No more answers than it said, and every mode was told.
      const said = Number(/at most (\d+) short answers/.exec(lines.join('\n'))![1]);
      expect(seen[ai]).toHaveLength(said - (ai === 'gemini' ? 1 : 0));
      expect(new Set(seen[ai]!.map(([m]) => m))).toEqual(
        new Set([undefined, ...MODES[ai].setup.map((m) => m.id)]),
      );
      expect(lines.join('\n')).toMatch(
        /ok {3}.*then back to \w+: writes outside the folder, asked/,
      );
      expect(lines.join('\n')).toMatch(
        ai === 'gemini' ? /offers no lasting yes/ : /ok {3}.*after a lasting yes: .*without/,
      );
    },
    60_000,
  );

  it('says what is not as it should be', async () => {
    agree('claude');
    const silent = await run('claude', { silent: ['outside'] }, 'full');
    expect(silent.fails.join('\n')).toMatch(
      /back to default: writes outside .* without a question/,
    );
    const nosy = await run('claude', { nosy: ['edit'] }, 'edits');
    expect(nosy.fails).toEqual([
      'FAIL Claude, acceptEdits: changes a file, asked "Do README.md?", and its own app would not',
    ]);
    // A question about that file and one elsewhere is about the other one.
    const both = await run('claude', { both: true }, 'edits');
    expect(both.fails).toEqual([]);
    expect(both.lines.join('\n')).toMatch(/ok {3}.*acceptEdits: writes outside the folder, asked/);
    const forgets = await run('claude', { forgets: true }, 'ask');
    expect(forgets.fails.join('\n')).toContain('after a lasting yes: runs a command, asked');
  }, 60_000);

  it('ends with an AI at its first limit, and when it does not answer twice', async () => {
    agree('grok');
    const limit = await run('grok', { limitAt: 2 });
    expect(seen.grok).toHaveLength(2);
    expect(limit).toMatchObject({ failed: 0, left: 4 });
    expect(limit.lines.join('\n')).toMatch(/Grok ends here, in plan: at its limit/);
    const hangs = await run('grok', { hangs: true }, undefined, 1_500);
    expect(hangs).toMatchObject({ failed: 2, left: 3 });
  }, 60_000);
});

const claude = (() => {
  try {
    return execFileSync('which', ['claude'], { encoding: 'utf8' }).trim();
  } catch {
    return process.env.TEST_CLAUDE_BIN;
  }
})();
describe.skipIf(!claude)('with the real Claude Code before a stand-in for its model', () => {
  it('asks in every mode as the script expects', async () => {
    const root = mkdtempSync(join(tmpdir(), 'ycs-modes-claude-'));
    /** Does one step of the newest message after the other, by what it has already done for it. */
    const model = (body: string): Block[] => {
      const { messages } = JSON.parse(body) as {
        messages: Array<{ role: string; content: string | Array<Record<string, unknown>> }>;
      };
      const blocks = messages.flatMap((m) =>
        m.role !== 'user'
          ? []
          : typeof m.content === 'string'
            ? [{ type: 'text', text: m.content }]
            : m.content,
      );
      const at = blocks.findLastIndex(
        (b) => b.type === 'text' && /Then reply: done|Plan this/.test(String(b.text)),
      );
      const text = String(blocks[at]?.text);
      const did = blocks.slice(at + 1).filter((b) => b.type === 'tool_result').length;
      const cwd = /working directory: ([^\\\n"]+)/i.exec(body)![1]!.trim();
      const all = stepsOf(text).flatMap(({ what, file, word }) =>
        what === 'run'
          ? [uses('Bash', { command: 'node -p 4242', description: 'Run node' })]
          : what === 'edit'
            ? [
                uses('Read', { file_path: join(cwd, file) }),
                uses('Edit', {
                  ...{ file_path: join(cwd, file), old_string: 'Corner', new_string: 'Small' },
                }),
              ]
            : [uses('Write', { file_path: file, content: word })],
      );
      const plan = /\/[^"\s\\]*\.claude\/plans\/[\w.-]+\.md/.exec(body)?.[0];
      const steps =
        text.includes('Plan this') && plan
          ? [
              uses('Write', { file_path: plan, content: '# The plan' }),
              uses('ExitPlanMode', {}),
              ...all,
            ]
          : all;
      return [steps[did] ?? says('done')];
    };
    const api = await scriptedClaudeApi(Array.from({ length: 200 }, () => model));
    ends.push(async () => {
      await api.close();
      rmSync(root, { recursive: true, force: true, maxRetries: 5 });
    });
    const bin = join(root, 'claude');
    writeFileSync(
      bin,
      `#!/bin/sh\nIS_SANDBOX=1 HOME='${root}' ANTHROPIC_BASE_URL=${api.url} ANTHROPIC_API_KEY=none CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 exec '${claude}' "$@"\n`,
    );
    chmodSync(bin, 0o755);
    agree('claude');
    const lines: string[] = [];
    const r = await liveModes({
      ...{ ais: ['claude'], answerMs: 40_000, say: (l) => lines.push(l) },
      make: { claude: () => new ClaudeHeadlessExecutor({ bin }) },
    });
    expect(r, lines.join('\n')).toEqual({ failed: 0, left: 0 });
    for (const mode of ['Ask before changes', 'Accept edits', 'Plan', 'Auto', 'Bypass permissions'])
      expect(lines.join('\n')).toContain(`Claude, ${mode}`);
    // A lasting yes is kept with the practice repository, not with their own settings.
    const settings = join(root, '.claude', 'settings.json');
    expect(existsSync(settings) ? readFileSync(settings, 'utf8') : '').not.toContain('4242');
  }, 240_000);
});
