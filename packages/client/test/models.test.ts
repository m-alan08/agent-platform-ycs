import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { LiveAnswer, Run } from '@ycs/protocol';
import {
  AnswerSoFar,
  ClaudeHeadlessExecutor,
  CodexExecExecutor,
  fit,
  isModelLimitText,
  isModelWindow,
  isUnknownModel,
  isUnknownOption,
  liveReporter,
  modelsFromClaude,
  modelsFromCodex,
  replySoFar,
  usageFromClaudeEvent,
  withDefault,
} from '../src/runtime';

// What the two apps answered on 2026-12-24, shortened. The names are samples, not a list we keep.
const CLAUDE = [
  {
    value: 'default',
    resolvedModel: 'claude-sonnet-5-6',
    displayName: 'Default (recommended)',
    description: 'Sonnet 5.6 · Most efficient for simpler tasks',
    supportsEffort: true,
    supportedEffortLevels: ['low', 'medium', 'high'],
  },
  {
    value: 'fable',
    resolvedModel: 'claude-fable-5-2',
    displayName: 'Fable',
    description: 'Fable 5.2 · Requires usage credits',
  },
  { value: 'opus', resolvedModel: 'claude-opus-5-6', displayName: 'Opus', description: 'Opus 5.6' },
];
const codex = (id: string, more: object = {}) => ({
  id,
  model: id,
  displayName: id.toUpperCase(),
  description: 'd',
  hidden: false,
  supportedReasoningEfforts: [{ reasoningEffort: 'low', description: '' }],
  defaultReasoningEffort: 'low',
  isDefault: false,
  ...more,
});

describe('the models an app lists', () => {
  it('Claude Code', () => {
    expect(modelsFromClaude({ models: CLAUDE })).toMatchObject([
      { id: 'default', isDefault: true, efforts: ['low', 'medium', 'high'], extraCost: false },
      { id: 'fable', isDefault: false, extraCost: true, efforts: [] },
      { id: 'opus', resolved: 'claude-opus-5-6', name: 'Opus', extraCost: false },
    ]);
  });

  it('Codex, without the hidden ones', () => {
    expect(
      modelsFromCodex([codex('a', { isDefault: true }), codex('b', { hidden: true })]),
    ).toEqual([
      {
        id: 'a',
        name: 'A',
        description: 'd',
        efforts: ['low'],
        defaultEffort: 'low',
        isDefault: true,
        extraCost: false,
      },
    ]);
  });

  it('leaves out what is no model: options, spaces, repeats, nonsense; and keeps to bounds', () => {
    const odd = [null, 3, {}, { value: '--resume' }, { value: 'a b' }, { value: 'x' }];
    expect(modelsFromClaude({ models: [...odd, { value: 'x' }] }).map((m) => m.id)).toEqual(['x']);
    for (const v of [null, {}, { models: 'x' }]) expect(modelsFromClaude(v)).toEqual([]);
    const many = Array.from({ length: 80 }, (_, i) =>
      codex(`m${i}`, { displayName: 'n'.repeat(500) }),
    );
    expect(modelsFromCodex(many)).toHaveLength(50);
    expect(modelsFromCodex(many)[0]!.name).toHaveLength(80);
  });

  it('a worker’s own --model is what "nothing chosen" means', () => {
    const list = withDefault(modelsFromClaude({ models: CLAUDE }), 'claude-opus-5-6');
    expect(list.map((m) => [m.id, m.isDefault])).toEqual([
      ['fable', false],
      ['opus', true],
    ]);
    const all = modelsFromClaude({ models: CLAUDE });
    expect(withDefault(all, 'unknown')).toEqual(all);
    expect(withDefault(all, undefined)).toEqual(all);
  });
});

describe('a limit of one model', () => {
  it('is told apart only when the name says so', () => {
    expect(isModelWindow('seven_day_opus', 'claude-opus-5-6')).toBe(true);
    expect(isModelWindow('seven_day_opus', 'claude-sonnet-5-6')).toBe(false);
    for (const w of ['seven_day', 'five_hour', 'overage', undefined, 'seven_day_opus'])
      expect(isModelWindow(w, undefined)).toBe(false);
    expect(isModelLimitText("You've reached your Opus limit", 'claude-opus-5-6')).toBe(true);
    expect(isModelLimitText("You've hit your usage limit", 'claude-opus-5-6')).toBe(false);
    expect(isModelLimitText('weekly limit reached', 'claude-opus-5-6')).toBe(false);
  });
  it('does not count as usage of the plan', () => {
    const ev = {
      type: 'rate_limit_event',
      rate_limit_info: { rateLimitType: 'seven_day_opus', utilization: 0.99 },
    };
    expect(usageFromClaudeEvent(ev, 'claude-opus-5-6')).toBeNull();
    expect(usageFromClaudeEvent(ev)).toMatchObject({ usedPercent: 99 });
  });
});

describe('an answer that is still being written', () => {
  it('is read from unfinished JSON at every point of it', () => {
    const reply = 'Say "hi" \\ to\n| a | b |\n— é 😀 `x`';
    const json = JSON.stringify({ summary: 'the "reply": "no"', reply, z: 1 }).replace(
      '😀',
      '\\ud83d\\ude00',
    );
    for (let i = 0; i <= json.length; i++) {
      const got = replySoFar(json.slice(0, i));
      expect(reply.startsWith(got)).toBe(true);
    }
    expect(replySoFar(json)).toBe(reply);
    expect(replySoFar('')).toBe('');
  });

  it('starts again when the provider does, and keeps the thinking in blocks', () => {
    const a = new AnswerSoFar();
    a.think('One');
    a.think(' more', true);
    a.think('Two');
    a.answer('{"reply":"Bad');
    a.startAnswer();
    expect(a.now().text).toBe('');
    a.answer('{"reply":"Good');
    expect(a.now()).toMatchObject({ text: 'Good', thinking: 'One more\n\nTwo' });
  });

  it('says the newest step also when there are more than fit, without credentials', () => {
    const a = new AnswerSoFar();
    for (let i = 0; i < 100; i++) a.step('file', `f${i}.txt`);
    expect(a.now().now).toBeUndefined();
    const key = `ghp_${'a1B2'.repeat(9)}`;
    a.step('code', `curl -H ${key} ${'x '.repeat(200)}`);
    const f = fit(a.now());
    expect(f.steps).toHaveLength(100);
    expect(f.now!.text).toMatch(/^curl -H /);
    expect(f.now!.text).not.toContain(key);
    expect(f.now!.text.length).toBeLessThanOrEqual(200);
  });

  it('is cut to its bounds: the start of the answer, the end of the thinking', () => {
    const f = fit({
      text: 'word '.repeat(9000),
      thinking: `${'old '.repeat(20_000)}newest`,
      thinkingSeconds: 1,
    });
    expect(f.text.length).toBeLessThanOrEqual(20_000);
    expect(f.thinking.length).toBeLessThanOrEqual(40_000);
    expect(f.thinking).toMatch(/^\[truncated\][\s\S]*newest$/);
  });

  it('is sent every 150 ms at most, never with half a word, and never harms the run', async () => {
    const sent: Array<[LiveAnswer, number]> = [];
    let fail = true;
    const r = liveReporter((a, seq) => {
      sent.push([a, seq]);
      if (fail) {
        fail = false;
        return Promise.reject(new Error('offline'));
      }
      return Promise.resolve(true);
    });
    const start = Date.now();
    let text = '';
    while (Date.now() - start < 1700) {
      text += 'word ghp_a1';
      const now = text;
      r.update(() => ({ text: now, thinking: '', thinkingSeconds: 0 }));
      await new Promise((f) => setTimeout(f, 10));
    }
    r.stop();
    // 1.7 s of writing: more often than twice a second, never more often than every 150 ms.
    expect(sent.length).toBeGreaterThanOrEqual(5);
    expect(sent.length).toBeLessThanOrEqual(12);
    expect(sent.map(([, seq]) => seq)).toEqual(sent.map((_, i) => i + 1));
    for (const [a] of sent) expect(a.text).toMatch(/word $/);
    expect(r.last()!.text).toBe(text);
  });

  it('is not sent again to a server that does not know it', async () => {
    let n = 0;
    const r = liveReporter(() => (n++, Promise.resolve(false)));
    for (let i = 0; i < 12; i++) {
      r.update(() => ({ text: `${i} `, thinking: '', thinkingSeconds: 0 }));
      await new Promise((f) => setTimeout(f, 100));
    }
    r.stop();
    expect(n).toBe(1);
  });
});

describe('what an app says when it does not know something', () => {
  it.each([
    "There's an issue with the selected model (x). It may not exist or you may not have access to it.",
    "The 'x' model is not supported when using Codex with a ChatGPT account.",
    'The model `gpt-9.9` does not exist or you do not have access to it.',
  ])('a model: %s', (t) => expect(isUnknownModel(t)).toBe(true));
  it.each([
    "error: unknown option '--thinking-display'",
    "error: unexpected argument '-c' found",
    'Error loading config.toml: unknown variant `max`, expected one of `low`',
  ])('an option: %s', (t) => expect(isUnknownOption(t)).toBe(true));
  it('and nothing else', () => {
    for (const t of ['usage limit reached', 'exited with code 1', 'the model is overloaded']) {
      expect(isUnknownModel(t)).toBe(false);
      expect(isUnknownOption(t)).toBe(false);
    }
  });
});

describe('with stand-ins for the CLIs', () => {
  let dir: string;
  beforeEach(() => (dir = mkdtempSync(join(tmpdir(), 'ycs-models-'))));
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  const bin = (body: string) => {
    const f = join(dir, 'cli');
    writeFileSync(
      f,
      `#!${process.execPath}
require('node:fs').appendFileSync(${JSON.stringify(join(dir, 'args'))}, JSON.stringify(process.argv.slice(2)) + '\\n');
const say = (m) => console.log(JSON.stringify(m));
const on = (f) => require('node:readline').createInterface({ input: process.stdin }).on('line', (l) => f(JSON.parse(l)));
${body}`,
    );
    chmodSync(f, 0o755);
    return f;
  };
  const args = () =>
    readFileSync(join(dir, 'args'), 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as string[]);
  const signal = () => new AbortController().signal;
  const output = { acknowledged: true, outcome: 'completed', summary: 'ok', reply: 'Hello you' };
  const run = (more: object = {}) => {
    const live: LiveAnswer[] = [];
    const models: string[] = [];
    return {
      live,
      models,
      input: {
        run: { id: 'run_1' } as Run,
        prompt: 'p',
        workdir: dir,
        signal: signal(),
        onLive: (now: () => LiveAnswer) => void live.push(now()),
        onModel: (m: string) => void models.push(m),
        ...more,
      },
    };
  };

  it('reads both lists, Codex’s page by page', async () => {
    const claude =
      bin(`on((m) => m.request.subtype === 'initialize' && say({ type: 'control_response',
      response: { response: { account: { email: 'x@example.test' }, models: ${JSON.stringify(CLAUDE)} } } }));`);
    const list = await new ClaudeHeadlessExecutor({ bin: claude }).models(signal());
    expect(list!.map((m) => m.id)).toEqual(['default', 'fable', 'opus']);
    expect(JSON.stringify(list)).not.toContain('example.test');
    expect(args()[0]).not.toContain('--model');
    const cx = bin(`on((m) => {
      if (m.method === 'initialize') say({ id: m.id, result: {} });
      if (m.method === 'model/list') say({ id: m.id, result: m.params.cursor
        ? { data: [${JSON.stringify(codex('b'))}], nextCursor: null }
        : { data: [${JSON.stringify(codex('a'))}], nextCursor: 'n' } });
    });`);
    const own = await new CodexExecExecutor({ bin: cx, model: 'b' }).models(signal());
    expect(own!.map((m) => [m.id, m.isDefault])).toEqual([
      ['a', false],
      ['b', true],
    ]);
  });

  it('no list when the app is missing, ends, or talks nonsense', async () => {
    for (const b of [
      join(dir, 'missing'),
      bin('process.exit(1)'),
      bin(`console.log('?'); say({ type: 'control_response' }); process.exit(0)`),
    ])
      expect(await new ClaudeHeadlessExecutor({ bin: b }).models(signal())).toBeNull();
    const ac = new AbortController();
    const waiting = new CodexExecExecutor({ bin: bin('setInterval(() => {}, 1000)') }).models(
      ac.signal,
    );
    ac.abort();
    expect(await waiting).toBeNull();
  });

  const part = (event: object, more: object = {}) => ({ type: 'stream_event', event, ...more });
  const delta = (d: object) => part({ type: 'content_block_delta', delta: d });
  const tool = (name: string) =>
    part({ type: 'content_block_start', content_block: { type: 'tool_use', name } });
  const thinkingStart = part({
    type: 'content_block_start',
    content_block: { type: 'thinking' },
  });
  const done = { type: 'result', structured_output: output };

  it('Claude Code: thinking and answer as they come, the real model, no other tool', async () => {
    const cli = bin(
      `${JSON.stringify([
        thinkingStart,
        delta({ type: 'thinking_delta', thinking: 'First ' }),
        delta({ type: 'thinking_delta', thinking: 'this.' }),
        tool('Read'),
        delta({ type: 'input_json_delta', partial_json: '{"reply":"not this"}' }),
        { type: 'assistant', message: { model: 'claude-real-1', content: [] } },
        { type: 'assistant', message: { model: '<synthetic>', content: [] } },
        { type: 'assistant', parent_tool_use_id: 't', message: { model: 'claude-helper-1' } },
        tool('StructuredOutput'),
        delta({ type: 'input_json_delta', partial_json: '{"summary":"s","reply":"Wro' }),
        tool('StructuredOutput'),
        delta({ type: 'input_json_delta', partial_json: '{"summary":"s","reply":"Hello' }),
        delta({ type: 'input_json_delta', partial_json: ' you"}' }),
        done,
      ])}.forEach(say)`,
    );
    const r = run({ model: 'opus', effort: 'high' });
    await new ClaudeHeadlessExecutor({ bin: cli, model: 'haiku' }).execute(r.input);
    expect(r.live.at(-1)).toMatchObject({ thinking: 'First this.', text: 'Hello you' });
    expect(r.live.map((l) => l.text)).toEqual(['', '', '', 'Wro', 'Hello', 'Hello you']);
    expect(r.models).toEqual(['claude-real-1']);
    const a = args()[0]!;
    expect(a[a.indexOf('--model') + 1]).toBe('opus');
    expect(a[a.indexOf('--effort') + 1]).toBe('high');
    expect(a[a.indexOf('--thinking-display') + 1]).toBe('summarized');
  });

  it('Claude Code without live parts still gives the thinking of its messages', async () => {
    const cli = bin(
      `${JSON.stringify([
        { type: 'assistant', message: { content: [{ type: 'thinking', thinking: 'Whole.' }] } },
        { type: 'assistant', message: { content: [{ type: 'thinking', thinking: '' }] } },
        done,
      ])}.forEach(say)`,
    );
    const r = run();
    await new ClaudeHeadlessExecutor({ bin: cli }).execute(r.input);
    expect(r.live.at(-1)!.thinking).toBe('Whole.');
    expect(args()[0]).not.toContain('--model');
  });

  it('an older version runs without the new options, and is asked only once', async () => {
    const old = (option: string, say: string) =>
      bin(`if (process.argv.includes('${option}')) { console.error("error: unknown option '${option}'"); process.exit(1); }
${say}`);
    const claude = new ClaudeHeadlessExecutor({
      bin: old('--thinking-display', `say(${JSON.stringify(done)})`),
    });
    for (let i = 0; i < 2; i++)
      expect((await claude.execute(run({ effort: 'low' }).input)).output.reply).toBe('Hello you');
    expect(args().map((a) => a.includes('--effort'))).toEqual([true, false, false]);
    const item = {
      type: 'item.completed',
      item: { type: 'agent_message', text: JSON.stringify(output) },
    };
    const cx = new CodexExecExecutor({ bin: old('-c', `say(${JSON.stringify(item)})`) });
    expect((await cx.execute(run({ effort: 'low' }).input)).output.reply).toBe('Hello you');
  });

  it('Codex: a step of thinking at a time, with the chosen model and effort', async () => {
    const cli = bin(
      `${JSON.stringify([
        { type: 'item.completed', item: { type: 'reasoning', text: '**Reading**' } },
        { type: 'item.completed', item: { type: 'reasoning', text: 'Then writing' } },
        { type: 'item.completed', item: { type: 'agent_message', text: JSON.stringify(output) } },
      ])}.forEach(say)`,
    );
    const r = run({ model: 'gpt-x', effort: 'xhigh' });
    await new CodexExecExecutor({ bin: cli }).execute(r.input);
    expect(r.live.at(-1)!.thinking).toBe('**Reading**\n\nThen writing');
    expect(r.models).toEqual(['gpt-x']);
    const a = args()[0]!;
    expect(a[a.indexOf('-m') + 1]).toBe('gpt-x');
    expect(a).toContain('model_reasoning_effort="xhigh"');
    expect(a).toContain('model_reasoning_summary="auto"');
  });

  it('says which limit it was, and when the model is unknown', async () => {
    const fails = async (events: object[], more: object = { model: 'opus' }) => {
      const cli = bin(`${JSON.stringify(events)}.forEach(say); process.exitCode = 1;`);
      return new ClaudeHeadlessExecutor({ bin: cli })
        .execute(run(more).input)
        .then(() => null)
        .catch((e: unknown) => e);
    };
    const error = (result: string) => ({ type: 'result', is_error: true, result });
    const rejected = (rateLimitType: string) => ({
      type: 'rate_limit_event',
      rate_limit_info: { status: 'rejected', rateLimitType },
    });
    const hit = error("You've hit your limit · usage limit reached");
    expect(await fails([rejected('seven_day_opus'), hit])).toMatchObject({
      kind: 'usage_limit',
      model: 'limit',
    });
    expect(await fails([rejected('five_hour'), hit])).toMatchObject({
      kind: 'usage_limit',
      model: undefined,
    });
    const gone = error("There's an issue with the selected model (opus). It may not exist.");
    expect(await fails([gone])).toMatchObject({ kind: 'error', model: 'unknown' });
    expect(await fails([gone], {})).toMatchObject({ kind: 'error', model: undefined });
  });
});
