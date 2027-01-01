/**
 * Stands in for agy and grok: a program that speaks the Agent Client Protocol and does what a test
 * wrote down, one list of steps for each prompt. Its messages have the shapes of agy 1.6.4 and grok
 * 1.0.116. What it did and was told stands in a folder, so that a new start goes on from there.
 */
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

const { ACP_DIR: dir, ACP_APP: app } = process.env;
const file = (name) => join(dir, name);
const read = (name, or) =>
  existsSync(file(name)) ? JSON.parse(readFileSync(file(name), 'utf8')) : or;
const log = (o) => appendFileSync(file('log'), `${JSON.stringify(o)}\n`);
const send = (m) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`);
const keys = ['GROK_FOLDER_TRUST', 'GROK_AUTH_PATH', 'XAI_API_KEY', 'GEMINI_API_KEY'];
log({
  start: process.argv.slice(2),
  env: Object.fromEntries(keys.flatMap((k) => (k in process.env ? [[k, process.env[k]]] : []))),
});

const select = (id, category, currentValue, values) => ({
  ...{ id, name: id, category, type: 'select', currentValue },
  options: values.map((value) => ({ value, name: value })),
});
const options = [
  select('model', 'model', 'one', ['one', 'two']),
  select(app === 'grok' ? 'reasoning_effort' : 'thought_level', 'thought_level', 'high', [
    'low',
    'high',
  ]),
];
const mode = { id: read('settings', {}).mode ?? 'default', name: 'Default' };
const modes = {
  currentModeId: mode.id,
  availableModes: (read('settings', {}).modes ?? ['default', 'accept-edits', 'plan', 'auto']).map(
    (id) => ({ id, name: id }),
  ),
};
const commands = [
  { name: 'compact', description: 'Compress it', input: null },
  ...(app === 'grok'
    ? [{ name: 'always-approve', description: 'Toggle it', input: { hint: 'on|off' } }]
    : []),
  { name: 'greet', description: 'Says hello', input: { hint: 'whom' } },
];

const waits = new Map();
let asks = 0;
let cancelled = () => {};
let isCancelled = false;

async function prompt(m) {
  const { sessionId } = m.params;
  const turns = read('turns', []);
  const n = read('done', 0);
  writeFileSync(file('done'), JSON.stringify(n + 1));
  isCancelled = false;
  const gone = new Promise((r) => (cancelled = () => r((isCancelled = true))));
  const update = (u, more = {}) =>
    send({ method: 'session/update', params: { sessionId, update: u, ...more } });
  let stopReason = 'end_turn';
  for (const [what, a, b] of turns[n] ?? [['say', 'All done.']]) {
    if (isCancelled) break;
    if (what === 'say')
      update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: a } });
    if (what === 'update') update(a, b);
    if (what === 'notify') send({ method: a, params: { sessionId, ...b } });
    if (what === 'ask') {
      const id = app === 'grok' ? asks++ : String(++asks);
      const reply = new Promise((r) => waits.set(id, r));
      send({ id, method: a, params: { sessionId, ...b } });
      log({ reply: await reply });
    }
    if (what === 'end') stopReason = a;
    if (what === 'sleep') await new Promise((r) => setTimeout(r, a));
    if (what === 'hang') await gone;
    if (what === 'error') return send({ id: m.id, error: a });
    if (what === 'exit') {
      process.stderr.write(a);
      process.exit(3);
    }
    if (what === 'later') {
      send({ id: m.id, result: { stopReason } });
      m = null;
    }
  }
  if (m) send({ id: m.id, result: { stopReason: isCancelled ? 'cancelled' : stopReason } });
}

createInterface({ input: process.stdin })
  .on('line', (line) => {
    const m = JSON.parse(line);
    if (!m.method) {
      waits.get(m.id)?.(m.result ?? { error: m.error });
      return;
    }
    log({ method: m.method, params: m.params });
    const reply = (result) => send({ id: m.id, result });
    const opened = (sessionId) => {
      reply({
        ...{ sessionId, configOptions: options },
        ...(app === 'grok' ? { modes: null } : { modes }),
      });
      send({
        method: 'session/update',
        params: {
          sessionId,
          update: { sessionUpdate: 'available_commands_update', availableCommands: commands },
        },
      });
    };
    const settings = read('settings', {});
    switch (m.method) {
      case 'initialize':
        return reply({
          protocolVersion: 1,
          agentCapabilities: {
            loadSession: true,
            sessionCapabilities: {
              ...(settings.loads ? {} : { resume: {} }),
              ...(app === 'grok' ? {} : { additionalDirectories: {} }),
            },
          },
          _meta: settings.signedOut ? {} : { defaultAuthMethodId: 'cached_token' },
        });
      case 'session/new': {
        const all = read('sessions', []);
        const id = `ses-${all.length + 1}`;
        writeFileSync(file('sessions'), JSON.stringify([...all, id]));
        return opened(id);
      }
      case 'session/load':
      case 'session/resume':
        if (!read('sessions', []).includes(m.params.sessionId))
          return send({ id: m.id, error: { code: -32603, message: 'Path not found.' } });
        if (m.method === 'session/load')
          send({
            method: 'session/update',
            params: {
              sessionId: m.params.sessionId,
              update: {
                sessionUpdate: 'agent_message_chunk',
                content: { type: 'text', text: 'What it said long ago.' },
              },
            },
          });
        return opened(m.params.sessionId);
      case 'session/set_mode':
        if (settings.refuses === m.params.modeId)
          return send({ id: m.id, error: { code: -32602, message: 'Not available.' } });
        reply({});
        return send({
          method: 'session/update',
          params: {
            sessionId: m.params.sessionId,
            update: { sessionUpdate: 'current_mode_update', currentModeId: m.params.modeId },
          },
        });
      case 'session/set_config_option':
        for (const o of options) if (o.id === m.params.configId) o.currentValue = m.params.value;
        return reply({ configOptions: options });
      case 'session/prompt':
        return void prompt(m);
      case 'session/cancel':
        return cancelled();
      default:
        return reply({});
    }
  })
  .on('close', () => process.exit(0));
