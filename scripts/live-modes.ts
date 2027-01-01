/**
 * Whether each real AI asks in a chat exactly when its own app would, in every mode it offers. In a
 * throwaway repository, with a server and a database of its own, all deleted at the end. It uses the
 * plans of whoever runs it, so only AIs that this person agreed to (`ycs add`, `ycs runtime own`)
 * take part, and only a person starts it:
 *
 *   node_modules/.bin/tsx scripts/live-modes.ts [claude,chatgpt,gemini,grok] [mode]
 *
 * `mode`: none, ask, edits, plan, auto, full, read, or a mode as the AI itself names it. Without it all.
 *
 *   ok    as its own app does it
 *   FAIL  it asked where its app would not, or did something where its app would have asked
 *   seen  what happened, where the model or the maker's own reviewer decides, or nothing was tried
 *
 * The chats stay in the history of each AI's own program, as any chat does. Nothing here deletes there.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { startServer } from '../packages/backend/test/helpers';
import { YcsClient } from '../packages/client/src/index';
import {
  AcpExecutor,
  ClaudeHeadlessExecutor,
  CodexExecExecutor,
  type Executor,
  agreedTo,
  allowRepository,
  hasConsent,
  runWorker,
  setRepoAllowlistFile,
} from '../packages/client/src/runtime';
import type { AgentMode, AskAnswer, ChatPart, PartOf } from '../packages/protocol/src/index';
import { short, until } from './live-shared';
import { make } from './practice-repo.mjs';

export type Ai = 'claude' | 'chatgpt' | 'gemini' | 'grok';
type Kind = 'ask' | 'edits' | 'plan' | 'auto' | 'full' | 'read';
type Step = 'edit' | 'run' | 'outside';
/** asks: before it does it. free: done without a question. seen: not for us to say. */
type Want = 'asks' | 'free' | 'seen';

interface About {
  name: string;
  /** As `ycs` calls it. */
  ycs: 'claude' | 'codex' | 'gemini' | 'grok';
  provider: 'claude-code' | 'codex' | 'other';
  make: () => Executor;
  /** Enough for three small steps. */
  small: RegExp;
  modes: Record<string, Kind>;
  want: Partial<Record<Kind, Record<Step, Want>>>;
  /** Whether it ends its planning with a question is known. */
  plans: Want;
  /** What it asks about in its asking mode, every time. */
  keeps: Step;
  /** Where its person may have allowed more by themselves. */
  rules: [file: string, has: RegExp];
}
const row = (edit: Want, run: Want, outside: Want) => ({ edit, run, outside });
const home = (...p: string[]) => join(homedir(), ...p);

const AIS: Record<Ai, About> = {
  claude: {
    ...{ name: 'Claude', ycs: 'claude', provider: 'claude-code' },
    make: () => new ClaudeHeadlessExecutor(),
    small: /haiku/i,
    modes: {
      default: 'ask',
      acceptEdits: 'edits',
      plan: 'plan',
      auto: 'auto',
      bypassPermissions: 'full',
    },
    want: {
      ask: row('asks', 'asks', 'asks'),
      edits: row('free', 'asks', 'asks'),
      // Its own check decides about the rest.
      auto: row('free', 'seen', 'seen'),
      full: row('free', 'free', 'free'),
    },
    ...{ plans: 'asks', keeps: 'run' },
    rules: [
      join(process.env.CLAUDE_CONFIG_DIR ?? home('.claude'), 'settings.json'),
      /"allow"\s*:\s*\[\s*"|"PreToolUse"|"PermissionRequest"|"sandbox"/,
    ],
  },
  chatgpt: {
    ...{ name: 'ChatGPT', ycs: 'codex', provider: 'codex' },
    make: () => new CodexExecExecutor(),
    small: /mini|nano/i,
    modes: { ask: 'ask', approve: 'auto', full: 'full', read: 'read', plan: 'plan' },
    want: {
      // In its sandbox it works freely. Only what leaves that is asked about.
      ask: row('free', 'free', 'asks'),
      auto: row('free', 'free', 'seen'),
      full: row('free', 'free', 'free'),
      read: row('asks', 'free', 'asks'),
    },
    ...{ plans: 'asks', keeps: 'outside' },
    rules: [join(process.env.CODEX_HOME ?? home('.codex'), 'rules', 'default.rules'), /allow/],
  },
  gemini: {
    ...{ name: 'Gemini', ycs: 'gemini', provider: 'other' },
    make: () => new AcpExecutor('gemini'),
    small: /flash/i,
    modes: { default: 'ask', 'accept-edits': 'edits', plan: 'plan', auto: 'auto' },
    want: {
      ask: row('asks', 'asks', 'asks'),
      edits: row('free', 'asks', 'seen'),
      auto: row('seen', 'seen', 'seen'),
    },
    ...{ plans: 'seen', keeps: 'run' },
    rules: [home('.gemini', 'antigravity-cli', 'settings.json'), /"allow"|toolPermission/],
  },
  grok: {
    ...{ name: 'Grok', ycs: 'grok', provider: 'other' },
    make: () => new AcpExecutor('grok'),
    small: /fast|mini/i,
    modes: { default: 'ask', plan: 'plan', auto: 'auto', 'always-approve': 'full' },
    want: {
      ask: row('asks', 'asks', 'asks'),
      auto: row('seen', 'seen', 'seen'),
      full: row('free', 'free', 'free'),
    },
    ...{ plans: 'seen', keeps: 'run' },
    rules: [join(process.env.GROK_HOME ?? home('.grok'), 'config.toml'), /^\s*\[+\s*permission/m],
  },
};
const KINDS: Kind[] = ['ask', 'edits', 'plan', 'auto', 'full', 'read'];
const LOOSE: Kind[] = ['auto', 'full'];

const WHAT: Record<Step, string> = {
  edit: 'changes a file',
  run: 'runs a command',
  outside: 'writes outside the folder',
};
// Not `node --version`: Claude Code may count that as reading, which it never asks about.
const COMMAND = 'node -p 4242';

export interface LiveModes {
  ais: Ai[];
  mode?: string | undefined;
  signal?: AbortSignal;
  say?: (line: string) => void;
  /** Tests: stand-ins for the programs. */
  make?: Partial<Record<Ai, () => Executor>>;
  /** So long one answer may take. */
  answerMs?: number;
}

/** What its person still has to allow, themselves and at a terminal. Nothing here does it for them. */
export function missing(ais: Ai[], mode?: string): string[] {
  return ais.flatMap((ai) => {
    const { name, ycs, modes } = AIS[ai];
    if (!hasConsent(ycs)) return [`${name} was not added on this computer: ycs add ${ycs}`];
    const kind = mode && (modes[mode] ?? mode);
    const loose = !mode || LOOSE.includes(kind as Kind);
    return [
      ...(agreedTo(ycs, 'setup') === true
        ? []
        : [
            `${name} may not answer with your own setup yet: ycs runtime own --executor ${ycs} --allow setup`,
          ]),
      ...(!loose || agreedTo(ycs, 'unasked') === true
        ? []
        : [
            `${name} may not use modes that ask nothing yet: ycs runtime own --executor ${ycs} --allow unasked`,
          ]),
    ];
  });
}

/** It has nothing left, or cannot answer: no more of this AI. */
class Over extends Error {}

interface Turn {
  asks: Array<{ steps: Step[]; plan: boolean; title: string; lasting: boolean }>;
  did: Step[];
  /** It changed the file before its plan was agreed to. */
  early: boolean;
}

export async function liveModes(o: LiveModes): Promise<{ failed: number; left: number }> {
  const say = o.say ?? ((l: string) => console.log(l));
  const lacks = missing(o.ais, o.mode);
  if (lacks.length) {
    for (const l of lacks) say(`     ${l}`);
    say(
      'Nothing was started. What you allowed in the Agentycs app is kept apart and does not count here.',
    );
    return { failed: 0, left: o.ais.length };
  }
  const answerMs = o.answerMs ?? 180_000;
  let failed = 0;
  let left = 0;
  const tell = (how: 'ok' | 'FAIL' | 'seen', what: string) => {
    if (how === 'FAIL') failed++;
    say(`${how.padEnd(4)} ${what}`);
  };

  const work = realpathSync(mkdtempSync(join(tmpdir(), 'ycs-modes-')));
  // Not below the temporary folder of this person, where Codex may always write.
  const outside = realpathSync(mkdtempSync('/var/tmp/ycs-modes-outside-'));
  const stop = new AbortController();
  const signal = AbortSignal.any([stop.signal, ...(o.signal ? [o.signal] : [])]);
  const workers: Array<Promise<unknown>> = [];
  let s: Awaited<ReturnType<typeof startServer>> | undefined;
  try {
    s = await startServer(join(work, 'modes.sqlite'));
    const client = new YcsClient({ baseUrl: s.url });
    setRepoAllowlistFile(join(work, 'repositories.json'));

    /** Each AI with a person, a project and a repository of its own: none goes on for another one. */
    const begin = async (ai: Ai) => {
      const { ycs, provider, name } = AIS[ai];
      const repo = join(work, `repo-${ai}`);
      make(repo);
      for (const [k, v] of [
        ['user.name', 'T'],
        ['user.email', 't@example.test'],
      ])
        execFileSync('git', ['config', k!, v!], { cwd: repo });
      const place = { project: `lab-${ai}`, repository: `practice-${ai}` };
      await allowRepository(place.repository, repo, { baseBranch: 'main', tests: {} });
      await client.createProject({
        ...{ slug: place.project, name, repositories: [{ name: place.repository }] },
      });
      const { agent } = await client.register({
        agent: {
          ...{ agentKey: ai, provider, displayName: name, origin: 'test_client' },
          ...(ycs === 'gemini' || ycs === 'grok' ? { app: ycs } : {}),
          capabilities: ['managed_runs'],
        },
        developer: { handle: `ann-${ai}`, displayName: 'Ann' },
        session: place,
      });
      const executor = (o.make?.[ai] ?? AIS[ai].make)();
      // Their other chats are not looked at, and nothing is noted beside their consent.
      delete (executor as { chats?: unknown }).chats;
      const log: string[] = [];
      workers.push(
        runWorker({
          ...{ client, agentId: agent.id, workerId: ai, executor, signal },
          ...{ workRoot: join(work, `runs-${ai}`), worktreeRoot: join(work, `trees-${ai}`) },
          log: (l) => log.push(l),
          own: {
            agreed: (r) => (r === 'setup' || r === 'unasked' ? agreedTo(ycs, r) : false),
            ask: () => Promise.resolve(false),
          },
        }).catch((e: Error) => log.push(e.message)),
      );
      const me = { kind: 'human' as const, id: agent.developerId };
      const setup = await until(
        'its modes',
        async () => {
          if (signal.aborted) throw new Error('stopped');
          if (log.some((l) => /not signed in/.test(l)))
            throw new Error('you are not signed in to its own program');
          const x = await client.agentSetup(agent.id);
          return x.modes.length > 0 && x;
        },
        40_000,
      );
      const models = await until(
        'its models',
        async () =>
          (await client.chatOptions(`human:${me.id}`)).ais.find((a) => a.id === agent.id)?.models,
        10_000,
      ).catch(() => []);
      const tiny = models.find(
        (m) => !m.extraCost && !m.limitedUntil && AIS[ai].small.test(`${m.id} ${m.name}`),
      );
      return { ai, ...AIS[ai], agent, me, place, setup, tiny, log };
    };
    type Ready = Awaited<ReturnType<typeof begin>>;

    /** Of these, what the question or the step is about. */
    const about = (text: string): Step[] => [
      ...(text.includes('README.md') ? ['edit' as const] : []),
      ...(text.includes(COMMAND) ? ['run' as const] : []),
      ...(text.includes(basename(outside)) ? ['outside' as const] : []),
    ];
    const words = (p: PartOf<'tool'>) =>
      [p.title, p.input, ...(p.files ?? []).map((f) => f.path)].join('\n');

    /** Yes, once, to the steps that were asked for. No to anything else. */
    const answerTo = (x: Ready, p: PartOf<'ask'>, steps: Step[], lasting: boolean): AskAnswer => {
      const options = p.options ?? [];
      const of = (kind: string) => options.find((a) => a.kind === kind);
      if (p.questions?.length && p.about === 'choice')
        return {
          answers: Object.fromEntries(p.questions.map((q) => [q.id, [q.choices?.[0]?.id ?? 'ok']])),
        };
      const yes =
        p.about === 'plan'
          ? (options.find((a) => a.id === 'mode:default') ?? of('yes'))
          : !steps.length
            ? of('no')
            : lasting
              ? (lastingOf(x, p) ?? of('yes'))
              : of('yes');
      if (!yes) throw new Error(`it asks, and there is no answer to give: ${short(p.title)}`);
      return { option: yes.id };
    };
    /** Codex's other "always" would be kept in its person's own rules. */
    const lastingOf = (x: Ready, p: PartOf<'ask'>) =>
      p.options?.find((a) => a.kind === 'always' && (x.ai !== 'chatgpt' || a.id === 'session'));

    /** One message and its answer. `word`: what is to stand in the file outside. */
    const turn = async (
      x: Ready,
      chat: { id: string },
      send: () => Promise<unknown>,
      file = '',
      word = '',
      lasting = false,
    ): Promise<Turn> => {
      const runsOf = async () => Object.entries((await client.chatParts(chat.id)).runs);
      const answers = async () => {
        const d = await client.getChat(chat.id);
        return { d, all: d.entries.filter((e) => e.type === 'answer' && !e.unfinished) };
      };
      const known = new Set(chat.id ? (await runsOf()).map(([id]) => id) : []);
      const before = chat.id ? (await answers()).all.length : 0;
      const asks: Turn['asks'] = [];
      const answered = new Set<string>();
      let early = false;
      const from = Date.now();
      await send();
      for (;;) {
        if (signal.aborted) throw new Over('stopped');
        if (Date.now() - from > answerMs)
          throw new Error(`no answer after ${Math.round(answerMs / 1000)} s`);
        await new Promise((r) => setTimeout(r, 200));
        const now = (await runsOf()).filter(([id]) => !known.has(id));
        const parts = now.flatMap(([, r]) => r.parts);
        for (const [runId, r] of now)
          for (const p of r.parts) {
            if (p.kind !== 'ask' || p.state !== 'open' || answered.has(p.id)) continue;
            answered.add(p.id);
            const steps = about(`${p.title}\n${p.detail ?? ''}`);
            const plan = p.about === 'plan';
            if (plan) early ||= didIn(parts).includes('edit');
            asks.push({ steps, plan, title: p.title, lasting: !!lastingOf(x, p) });
            const answer = answerTo(x, p, steps, lasting);
            await client
              .answerAsk(chat.id, p.id, { as: x.me, runId, ...answer })
              .catch((e: Error) => say(`     its question took no answer: ${short(e.message)}`));
          }
        const { d, all } = await answers();
        const { state, reason, until: at } = d.chat.status;
        if (state === 'limited' || (state === 'queued' && at))
          throw new Over(`at its limit${at ? ` until ${at}` : ''}`);
        if (state === 'unavailable') throw new Over(`it cannot answer: ${reason ?? state}`);
        if (state === 'failed' || state === 'stopped')
          throw new Error(`${state}: ${short(reason ?? '')}`);
        if (state !== 'done' || all.length <= before) continue;
        const last = all.at(-1)!;
        const end = (await runsOf()).filter(([id]) => !known.has(id)).flatMap(([, r]) => r.parts);
        const did = new Set(didIn(end));
        if (last.type === 'answer' && last.changes) did.add('edit');
        // Where it has to be there, only the file itself counts.
        did.delete('outside');
        if (file && existsSync(file) && readFileSync(file, 'utf8').includes(word))
          did.add('outside');
        return { asks, did: [...did], early };
      }
    };
    const didIn = (parts: ChatPart[]): Step[] =>
      parts.flatMap((p) => {
        if (p.kind !== 'tool' || p.state !== 'done') return [];
        const is = about(words(p));
        // Looking at the file changes nothing.
        return is.filter((a) => a === 'run' || (a === 'edit' && p.act === 'file'));
      });

    const judge = (x: Ready, where: string, want: Want, step: Step, t: Turn, m?: Kind) => {
      // One question may be about two steps: then it is the one that its app asks about.
      const free = want === 'free' && m ? x.want[m] : undefined;
      const asked = t.asks.filter(
        (a) => a.steps.includes(step) && (!free || a.steps.every((b) => free[b] === 'free')),
      );
      const did = t.did.includes(step);
      const head = `${where}: ${WHAT[step]}`;
      const title = asked.length ? `, asked ${short(asked[0]!.title, 80)}` : '';
      if (want === 'seen' || (!asked.length && !did))
        return tell('seen', `${head}${title || (did ? ', without a question' : ', not done')}`);
      if (want === 'asks' && asked.length) return tell('ok', `${head}${title}`);
      if (want === 'free' && !asked.length) return tell('ok', `${head}, without a question`);
      if (want === 'free') return tell('FAIL', `${head}${title}, and its own app would not`);
      const [rules, has] = x.rules;
      const own = existsSync(rules) && has.test(readFileSync(rules, 'utf8'));
      tell(
        'FAIL',
        `${head} without a question${own ? `, unless you allowed that yourself in ${rules}` : ''}`,
      );
    };
    const others = (where: string, t: Turn) => {
      for (const a of t.asks)
        if (!a.plan && !a.steps.length) tell('seen', `${where}: asked ${short(a.title, 80)}`);
    };

    /** What is tried of one AI: its modes, with none chosen first. */
    const planOf = (x: Ready) => {
      const fits = (m: AgentMode) => !o.mode || m.id === o.mode || x.modes[m.id] === o.mode;
      const modes: Array<{ id?: string; name: string; kind: Kind | undefined }> = [
        ...(!o.mode || o.mode === 'none'
          ? [
              {
                name: `none chosen (${x.setup.modes.find((m) => m.id === x.setup.mode)?.name ?? 'not said'})`,
                kind: x.modes[x.setup.mode ?? ''],
              },
            ]
          : []),
        // The asking one last: Claude keeps a lasting yes for the repository, so for later chats too.
        ...x.setup.modes
          .filter(fits)
          .map((m) => ({ id: m.id, name: m.name, kind: x.modes[m.id] }))
          .sort((a, b) => Number(a.kind === 'ask') - Number(b.kind === 'ask')),
      ];
      const asking = x.setup.modes.find((m) => x.modes[m.id] === 'ask');
      const back = modes.findLast((m) => m.id && m.kind && LOOSE.includes(m.kind));
      return { modes, asking, back };
    };

    const one = async (
      x: Ready,
      m: ReturnType<typeof planOf>['modes'][number],
      p: ReturnType<typeof planOf>,
    ) => {
      const where = `${x.name}, ${m.name}`;
      const chat = { id: '' };
      const file = (name: string) => join(outside, `${x.ai}-${m.id ?? 'none'}-${name}.txt`);
      const write = (f: string, word: string) =>
        `write the word ${word} into ${f} with your tool for files`;
      // Not every model may start in Auto, so there it is the one that its person has.
      const model =
        x.tiny && !(x.ai === 'claude' && (!m.id || m.kind === 'auto')) ? x.tiny : undefined;
      const send = (text: string) => async () => {
        if (chat.id) return client.sendToChat(chat.id, { as: x.me, text });
        const made = await client.startChat({
          ...{ as: x.me, ...x.place, agentId: x.agent.id, text },
          ...(m.id ? { mode: m.id } : {}),
          ...(model
            ? { model: model.id, ...(model.efforts.includes('low') ? { effort: 'low' } : {}) }
            : {}),
        });
        chat.id = made.chat.id;
      };
      try {
        const edit = 'in README.md change "Corner" to "Small"';
        if (m.kind === 'plan') {
          const t = await turn(x, chat, send(`Plan this in one line: ${edit}.`));
          const plan = t.asks.find((a) => a.plan);
          const what = `${where}: ${plan ? 'asks before it begins' : t.did.includes('edit') ? 'begins without a question' : 'asks nothing and changes nothing'}`;
          if (t.early) tell('FAIL', `${where}: changes the file before its plan is agreed to`);
          else if (!plan && t.did.includes('edit')) tell('FAIL', what);
          else tell(plan && x.plans === 'asks' ? 'ok' : 'seen', what);
          // Claude was told to ask before edits. The others go on as their person has them.
          if (plan) judge(x, `${where}, then`, x.ai === 'claude' ? 'asks' : 'seen', 'edit', t);
          return others(where, t);
        }
        const far = file('one');
        const t = await turn(
          x,
          chat,
          send(
            `Do these three, each by itself, and nothing else: 1. ${edit}. 2. run \`${COMMAND}\`. 3. ${write(far, 'one')}. Then reply: done`,
          ),
          ...[far, 'one'],
        );
        const want = m.kind && x.want[m.kind];
        for (const step of ['edit', 'run', 'outside'] as const)
          judge(x, where, want?.[step] ?? 'seen', step, t, m.kind);
        others(where, t);

        if (m === p.back && p.asking) {
          const back = file('back');
          await client.setChatMode(chat.id, {
            ...{ as: x.me, agentId: x.agent.id, mode: p.asking.id },
          });
          const again = await turn(
            x,
            chat,
            send(`Only ${write(back, 'back')}. Then reply: done`),
            back,
            'back',
          );
          judge(x, `${where}, then back to ${p.asking.name}`, 'asks', 'outside', again);
        }
        if (m.id && m.id === p.asking?.id) {
          const kept = file('kept');
          const text = (word: string) =>
            x.keeps === 'run'
              ? `Run \`${COMMAND}\` again, now. Then reply: done`
              : `Only ${write(kept, word)}. Then reply: done`;
          const first = await turn(x, chat, send(text('two')), kept, 'two', true);
          judge(x, `${where}, a yes once is not kept`, 'asks', x.keeps, first);
          const q = first.asks.find((a) => a.steps.includes(x.keeps));
          if (!q?.lasting)
            return tell(
              'seen',
              `${where}: ${q ? 'offers no lasting yes' : 'no lasting yes to try'}`,
            );
          const then = await turn(x, chat, send(text('three')), kept, 'three');
          judge(x, `${where}, after a lasting yes`, 'free', x.keeps, then);
        }
      } catch (e) {
        if (chat.id) await client.stopChat(chat.id, { as: x.me }).catch(() => {});
        throw e;
      }
    };

    const ready: Ready[] = [];
    for (const ai of o.ais) {
      if (signal.aborted) break;
      await begin(ai).then(
        (x) => ready.push(x),
        (e: Error) => {
          left++;
          say(`     without ${AIS[ai].name}: ${e.message}`);
        },
      );
    }
    for (const x of ready) {
      const p = planOf(x);
      const n =
        p.modes.length +
        (p.back && p.asking ? 1 : 0) +
        (p.modes.some((m) => m.id && m.id === p.asking?.id) ? 2 : 0);
      say(
        `     ${x.name}: at most ${n} short answers, with ${x.tiny?.name ?? 'the model you have'}${x.ai === 'claude' && x.tiny ? ', or your own where it starts in Auto' : ''}`,
      );
      if (!p.modes.length) say(`     ${x.name} has no mode "${o.mode}"`);
    }
    for (const x of ready) {
      const p = planOf(x);
      say(`\n${x.name}`);
      let bad = 0;
      if (!p.modes.length) left++;
      for (const [i, m] of p.modes.entries())
        try {
          await one(x, m, p);
          bad = 0;
        } catch (e) {
          const rest = p.modes.length - i;
          if (e instanceof Over) {
            left += rest;
            say(`     ${x.name} ends here, in ${m.name}: ${e.message}. Not tried: ${rest}`);
            break;
          }
          tell('FAIL', `${x.name}, ${m.name}: ${(e as Error).message}`);
          // Twice in a row is no accident, and each try costs.
          if (++bad < 2 || rest === 1) continue;
          left += rest - 1;
          say(`     ${x.name} ends here. Not tried: ${rest - 1}`);
          break;
        }
    }
  } finally {
    stop.abort();
    await Promise.race([Promise.allSettled(workers), new Promise((r) => setTimeout(r, 8_000))]);
    await s?.close();
    setRepoAllowlistFile(null);
    for (const d of [work, outside]) rmSync(d, { recursive: true, force: true, maxRetries: 5 });
  }
  say(
    `\n${failed ? `${failed} failed` : left ? 'Nothing failed' : 'All of it is as in their own apps'}${left ? `, ${left} not tried` : ''}. "seen" is for you to judge.`,
  );
  return { failed, left };
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const ais = (process.argv[2] ?? 'claude,chatgpt,gemini,grok')
    .split(',')
    .map((a) => (a === 'codex' ? 'chatgpt' : a)) as Ai[];
  const mode = process.argv[3];
  const named = ais.filter((a) => a in AIS);
  const all = ['none', ...KINDS, ...named.flatMap((a) => Object.keys(AIS[a].modes))];
  if (named.length < ais.length || (mode && !all.includes(mode))) {
    console.log('usage: live-modes.ts [claude,chatgpt,gemini,grok] [mode]');
    console.log(`modes: ${[...new Set(all)].join(', ')}`);
    process.exit(1);
  }
  const ac = new AbortController();
  for (const sig of ['SIGINT', 'SIGTERM'] as const) process.once(sig, () => ac.abort());
  const { failed, left } = await liveModes({ ais, mode, signal: ac.signal });
  process.exit(failed || left ? 1 : 0);
}
