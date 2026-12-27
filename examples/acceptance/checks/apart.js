'use strict';
/**
 * Runs the work under check in processes of its own. Loaded into the process of the checks, it could
 * change `assert`, the test runner or what they print, and so decide about itself. `runHiddenChecks`
 * puts this file beside the checks, with modules in `src/` that lead here in place of the real ones.
 *
 * `apart.json`: `work`, the folder of the work; `command`, what starts Node there, inside the sandbox;
 * `tmp`, the only folder it may write to. `ORDERS` in the command stands for the folder in which the
 * checks put the orders they make up.
 */
const { spawnSync } = require('node:child_process');
const { realpathSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { command, work, tmp } = require('./apart.json');

function start(args, options) {
  const [program, ...first] = command.map((word) =>
    word.replaceAll('/ORDERS', realpathSync(tmpdir())),
  );
  return spawnSync(program, [...first, ...args], {
    cwd: work,
    env: { ...process.env, TMPDIR: tmp },
    timeout: 20_000,
    killSignal: 'SIGKILL',
    ...options,
  });
}

/**
 * Calls one function there. What it returns comes back apart from what the program prints. A value
 * that JSON would drop or change is named instead, so that it is not taken for another one.
 */
const CALL = `
const { readFileSync, writeSync } = require('node:fs');
const [file, name] = process.argv.slice(1);
const written = [];
const given = JSON.parse(readFileSync(0, 'utf8')).map((x) => {
  if (!x || !x.sink) return x;
  const sink = { text: '', write: (t) => (sink.text += t) };
  written.push(sink);
  return sink;
});
const odd = (v) =>
  v === undefined || typeof v === 'function' || typeof v === 'symbol' || Object.is(v, -0) ||
  (typeof v === 'number' && !Number.isFinite(v));
let answer;
try {
  answer = { value: require(file)[name](...given), written: written.map((s) => s.text) };
} catch (e) {
  answer = { error: String(e) };
}
writeSync(3, JSON.stringify(answer, (_, v) => (odd(v) ? { odd: String(v) } : v)));
`;
const SINK = { sink: true };

function call(module, name, args) {
  const r = start(['-e', CALL, join(work, module), name], {
    input: JSON.stringify(args),
    stdio: ['pipe', 'pipe', 'pipe', 'pipe'],
    encoding: 'utf8',
  });
  let answer;
  try {
    answer = JSON.parse(r.output[3]);
  } catch {
    throw new Error(`${module} gave no answer (status ${r.status}): ${r.stderr}`);
  }
  if (answer.error !== undefined) throw new Error(`${module}, ${name}: ${answer.error}`);
  return answer;
}

/** The functions of a module, whatever it has: one that is not there fails when it is called. */
exports.functionsOf = (module) =>
  new Proxy(
    {},
    {
      get:
        (_, name) =>
        (...args) =>
          call(module, String(name), args).value,
    },
  );

/** `main(argv, out, err)` of the program, which writes to what it is given. */
exports.mainOf =
  (module) =>
  (argv, out = process.stdout, err = process.stderr) => {
    const { value, written } = call(module, 'main', [argv, SINK, SINK]);
    out.write(written[0]);
    err.write(written[1]);
    return value;
  };

/** The program itself, in the place of this process. */
exports.become = (module) => {
  const r = start([join(work, module), ...process.argv.slice(2)], { stdio: 'inherit' });
  process.exitCode = r.status ?? 70;
};
