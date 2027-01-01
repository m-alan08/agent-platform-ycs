/**
 * Stands in for `codex app-server`: writes down what it is told, and asks what it is given to ask.
 * FAKE_CODEX names a folder with `state.json`: { agent, config, origins, requirements, asks }.
 */
import { appendFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

const dir = process.env.FAKE_CODEX;
const state = JSON.parse(readFileSync(join(dir, 'state.json'), 'utf8'));
const say = (m) => process.stdout.write(`${JSON.stringify(m)}\n`);
const note = (m) => appendFileSync(join(dir, 'told.jsonl'), `${JSON.stringify(m)}\n`);
const thread = { id: 'T' };
let turns = 0;
let waiting;

const begin = async (id) => {
  const turn = { id: `turn${++turns}` };
  say({ id, result: { turn } });
  say({ method: 'turn/started', params: { threadId: 'T', turn } });
  for (const [n, { method, params, item }] of (state.asks ?? []).entries()) {
    if (item) say({ method: 'item/started', params: { threadId: 'T', item } });
    say({ id: `q${turns}-${n}`, method, params: { threadId: 'T', turnId: turn.id, ...params } });
    note({ answer: await new Promise((r) => (waiting = r)) });
  }
  say({
    method: 'turn/completed',
    params: { threadId: 'T', turn: { ...turn, status: 'completed' } },
  });
};
/** Its own folder is the one where no repository has a say. */
const config = ({ cwd }) =>
  state.mine && cwd.endsWith('scratch') ? state.mine : (state.config ?? {});
const answers = {
  initialize: () => ({ userAgent: state.agent ?? 'agentycs/0.180.0 (Mac OS 26.1; arm64)' }),
  'config/read': (p) => ({ config: config(p), origins: state.origins ?? {} }),
  'configRequirements/read': () => ({ requirements: state.requirements ?? null }),
  'skills/list': () => ({ data: [] }),
  'account/read': () => ({ requiresOpenaiAuth: false }),
  'thread/start': () => ({ thread, model: 'm', reasoningEffort: null }),
  'thread/resume': () => ({ thread, model: 'm', reasoningEffort: null }),
};
createInterface({ input: process.stdin }).on('line', (line) => {
  const m = JSON.parse(line);
  if (!m.method) return waiting?.(m.result ?? m.error);
  note({ method: m.method, params: m.params });
  if (m.id === undefined) return;
  if (m.method === 'turn/start' || m.method === 'review/start') return void begin(m.id);
  say({ id: m.id, result: answers[m.method]?.(m.params) ?? {} });
});
