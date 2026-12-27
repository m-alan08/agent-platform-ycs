#!/usr/bin/env node
// A stand-in for the `docker` program, for as much of it as computers/docker.ts uses. A "container" is
// the computer's own program as a process here, a "volume" a folder. It isolates nothing: what that is
// about is tested with Docker itself (computers-docker.test.ts). Its folder is FAKE_DOCKER's stand-in:
// the directory this file was copied to. Files there steer it: no-image, broken, hang.
import { spawn, spawnSync } from 'node:child_process';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';

const root = dirname(process.argv[1]);
const client = readFileSync(join(root, 'client'), 'utf8');
const ownHome = join(client, '../../tests/setup/own-home.ts');
const [cmd, ...args] = process.argv.slice(2);
appendFileSync(join(root, 'calls'), `${JSON.stringify([cmd, ...args])}\n`);
const on = (name) => existsSync(join(root, name));
const volumes = join(root, 'volumes');
const running = join(root, 'running');
for (const d of [volumes, running]) mkdirSync(d, { recursive: true });
const flag = (name) => args[args.indexOf(name) + 1];
const env = (name) => ({
  HOME: join(volumes, name, 'me'),
  PATH: `${root}:${process.env.PATH}`,
});
const pidOf = (name) => {
  try {
    const pid = Number(readFileSync(join(running, name), 'utf8'));
    process.kill(pid, 0);
    // Not one that has ended and waits to be collected. Only Linux has /proc; a Mac always has ps.
    const state =
      process.platform === 'linux'
        ? /^State:\s+(\S)/m.exec(readFileSync(`/proc/${pid}/status`, 'utf8'))[1]
        : spawnSync('ps', ['-o', 'state=', '-p', String(pid)], { encoding: 'utf8' }).stdout.trim();
    return !state || state.startsWith('Z') ? 0 : pid;
  } catch {
    return 0;
  }
};
const kill = (name, signal) => {
  const pid = pidOf(name);
  if (pid) process.kill(-pid, signal);
};
const fail = (why) => {
  console.error(why);
  process.exit(1);
};

if (cmd === 'image') process.exit(on('no-image') ? 1 : 0);
else if (cmd === 'volume' && args[0] === 'create')
  mkdirSync(join(volumes, args.at(-1), 'me'), { recursive: true });
else if (cmd === 'volume' && args[0] === 'rm')
  rmSync(join(volumes, args.at(-1)), { recursive: true, force: true });
else if (cmd === 'volume' && args[0] === 'ls') {
  const name = /^name=\^(.*)\$$/.exec(args.at(-1))[1];
  if (readdirSync(volumes).includes(name)) console.log(name);
} else if (cmd === 'ps') {
  const name = /^name=\^\/(.*)\$$/.exec(flag('--filter'))[1];
  if (pidOf(name)) console.log(name);
} else if (cmd === 'run' && args.includes('--entrypoint')) fail('no lock in this stand-in');
else if (cmd === 'run') {
  if (on('broken')) fail('no space left on device');
  const name = flag('--name');
  const src = args.find((a) => a.startsWith('type=bind')).match(/src=([^,]*)/)[1];
  const log = openSync(join(root, 'log'), 'a');
  const what = on('hang')
    ? ['-e', 'setInterval(() => {}, 1000)']
    : [
        ...['--import', 'tsx', '--import', ownHome, 'src/computer.ts'],
        ...[src, '0', '0', join(root, 'claude')],
      ];
  const child = spawn(process.execPath, what, {
    cwd: client,
    env: env(name),
    detached: true,
    stdio: ['ignore', log, log],
  });
  writeFileSync(join(running, name), String(child.pid));
  child.unref();
} else if (cmd === 'stop') {
  kill(args.at(-1), 'SIGTERM');
  for (let i = 0; i < 50 && pidOf(args.at(-1)); i++) spawnSync('sleep', ['0.1']);
} else if (cmd === 'rm') {
  kill(args.at(-1), 'SIGKILL');
  rmSync(join(running, args.at(-1)), { force: true });
} else if (cmd === 'exec') {
  const rest = args[0] === '--interactive' ? args.slice(1) : args;
  const [name, bin, ...more] = rest;
  if (bin === 'pkill') process.exit(0);
  if (!pidOf(name)) fail('container is not running');
  if (bin !== 'claude') fail(`the stand-in runs no ${bin}`);
  const r = spawn(join(root, 'claude'), more, { env: env(name), stdio: 'inherit' });
  r.once('exit', (code) => process.exit(code ?? 1));
} else fail(`the stand-in does not know: ${cmd}`);
