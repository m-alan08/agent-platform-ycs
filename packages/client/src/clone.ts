/**
 * (1.16.0) A repository on a computer that has no checkout of it yet: cloned on first use, updated
 * before each chat's first answer. The token is for this one repository and lasts an hour at most.
 * git asks for it through a program of ours, so it is in no address, argument, setting or file.
 *
 * Who makes the token is the server's business; this only receives it.
 */
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { type AllowedRepository, allowRepository, baseEnv } from './runtime';

export interface CloneRequest {
  /** What the project calls it. */
  name: string;
  /** https, without a name or a key in it. */
  url: string;
  token: string;
  /** The repository's own default branch. */
  branch: string;
  /** Parent of the clones. */
  root: string;
  signal?: AbortSignal;
}

export interface Cloned {
  repository: AllowedRepository;
  /** Said to the person once, when it is new here. */
  notes: string[];
}

const PROXY = ['HTTPS_PROXY', 'https_proxy', 'NO_PROXY', 'no_proxy', 'SSL_CERT_FILE'];

export async function cloneOrUpdate(o: CloneRequest, protocols = 'https'): Promise<Cloned> {
  const url = new URL(o.url);
  if (!protocols.split(':').includes(url.protocol.slice(0, -1)) || url.username || url.password)
    throw new Error('a repository is cloned over https, without a key in its address');
  if (!/^[A-Za-z0-9][\w./-]*$/.test(o.branch) || o.branch.includes('..'))
    throw new Error('not a branch name');
  const path = join(o.root, o.name.replace(/[^a-zA-Z0-9._-]/g, '_').replace(/^\.+/, '_'));
  mkdirSync(o.root, { recursive: true, mode: 0o700 });
  const help = mkdtempSync(join(tmpdir(), 'ycs-ask-'));
  const ask = join(help, 'ask');
  // Only for the server the repository is on, whatever address git came to ask for.
  writeFileSync(
    ask,
    `#!/bin/sh
case "$1" in
  "Username for '$YCS_GIT_SERVER'"*) echo x-access-token;;
  "Password for '$YCS_GIT_FROM'"*) printf '%s\\n' "$YCS_GIT_TOKEN";;
  *) exit 1;;
esac
`,
  );
  chmodSync(ask, 0o700);
  const git = (args: string[], cwd: string) =>
    new Promise<string>((done, fail) => {
      const child = spawn(
        'git',
        [
          ...['-c', 'core.hooksPath=/dev/null', '-c', 'credential.helper='],
          // What a repository says about itself must not make git run a program or go elsewhere.
          ...['-c', 'core.fsmonitor=false', '-c', 'http.followRedirects=initial'],
          ...args,
        ],
        {
          cwd,
          stdio: ['ignore', 'pipe', 'pipe'],
          ...(o.signal ? { signal: o.signal } : {}),
          env: {
            ...baseEnv(),
            ...Object.fromEntries(
              PROXY.flatMap((k) => (process.env[k] ? [[k, process.env[k]]] : [])),
            ),
            GIT_ASKPASS: ask,
            GIT_TERMINAL_PROMPT: '0',
            GIT_ALLOW_PROTOCOL: protocols,
            GIT_CONFIG_NOSYSTEM: '1',
            GIT_CONFIG_GLOBAL: '/dev/null',
            // Large files stay pointers: their contents come from yet another server.
            GIT_LFS_SKIP_SMUDGE: '1',
            YCS_GIT_TOKEN: o.token,
            YCS_GIT_SERVER: `${url.protocol}//${url.host}`,
            YCS_GIT_FROM: `${url.protocol}//x-access-token@${url.host}`,
          },
        },
      );
      let out = '';
      let err = '';
      child.stdout.on('data', (s: Buffer) => (out += s));
      child.stderr.on('data', (s: Buffer) => (err += s));
      child.once('error', fail);
      child.once('close', (code) =>
        code === 0
          ? done(out)
          : fail(new Error(`git ${args[0]}: ${err.replaceAll(o.token, '…').trim().slice(-300)}`)),
      );
    });
  try {
    const isNew = !existsSync(join(path, '.git'));
    if (isNew) {
      rmSync(path, { recursive: true, force: true }); // half a clone, from before
      // Every commit, but the contents of old files are left out: what a merge has to compare is
      // there, and nothing asks for the rest.
      const only = [
        '--filter=blob:none',
        '--single-branch',
        '--no-tags',
        '--no-recurse-submodules',
      ];
      await git(['clone', ...only, '--branch', o.branch, '--', o.url, path], dirname(path));
    } else {
      const to = `+refs/heads/${o.branch}:refs/remotes/origin/${o.branch}`;
      const only = ['--filter=blob:none', '--no-tags', '--no-recurse-submodules'];
      await git(['config', 'remote.origin.url', o.url], path);
      await git(['fetch', ...only, 'origin', to], path);
      // Nobody works in this checkout: answers have worktrees of their own.
      await git(['checkout', '--force', '-B', o.branch, `refs/remotes/origin/${o.branch}`], path);
    }
    const notes =
      isNew && existsSync(join(path, '.gitmodules'))
        ? ['Repositories inside this one were not fetched.']
        : [];
    return { repository: await allowRepository(o.name, path, { baseBranch: o.branch }), notes };
  } finally {
    rmSync(help, { recursive: true, force: true });
  }
}
