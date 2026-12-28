/**
 * node build.mjs bundle             into dist/, to start with Electron from here
 * node build.mjs package [--linux] [--for-tests]  the app itself, into release/ (macOS: .dmg, Apple silicon)
 * With the .dmg comes Agentycs.zip, the same app for the button "Update"; sign-update.mjs signs it.
 *
 * AGENTYCS_SERVER is the address of the server that the app is for.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..');
const dist = join(here, 'dist');
const [what = 'bundle', ...flags] = process.argv.slice(2);
const linux = flags.includes('--linux');
/** The same app, except that a test may drive it. Never for people. */
const forTests = linux || flags.includes('--for-tests');
const server = process.env.AGENTYCS_SERVER ?? (what === 'bundle' ? 'http://127.0.0.1:8080' : '');
if (!server) throw new Error('AGENTYCS_SERVER: which server is this app for?');

/** The version that everything here is tested with. From https://nodejs.org/dist/v…/SHASUMS256.txt */
const NODE = '22.23.5';
const NODE_SHA256 = 'e7131995759b61a0170b646010d2ad35a5d37b4cb0d471f3e8317eac6f742f3d';

rmSync(dist, { recursive: true, force: true });
const run = join(dist, 'run');

const common = { bundle: true, platform: 'node', logLevel: 'warning', legalComments: 'none' };
await Promise.all([
  build({
    ...common,
    entryPoints: [join(here, 'src/main.ts')],
    outfile: join(dist, 'app/main.cjs'),
    format: 'cjs',
    target: 'node22',
    external: ['electron'],
    // CommonJS has no import.meta, and only what the worker does looks at it.
    define: {
      BUILT_FOR: JSON.stringify(server),
      FOR_TESTS: String(forTests || what === 'bundle'),
      'import.meta.url': '"file:///"',
    },
  }),
  build({
    ...common,
    entryPoints: [join(here, 'src/preload.ts')],
    outfile: join(dist, 'app/preload.cjs'),
    format: 'cjs',
    external: ['electron'],
  }),
  // Where runtime/sandbox.ts looks for the libraries of the code tool, four folders up.
  build({
    ...common,
    entryPoints: [join(here, 'src/worker.ts')],
    outfile: join(run, 'packages/client/src/runtime/worker.mjs'),
    format: 'esm',
    target: 'node22',
    banner: {
      js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);",
    },
  }),
]);
cpSync(join(here, 'pages'), join(dist, 'pages'), { recursive: true });

// The libraries for office files, as real files and not as pnpm's links.
const toolkit = join(run, 'packages', 'toolkit');
execFileSync(
  'corepack',
  [
    'pnpm',
    '--filter',
    '@ycs/toolkit',
    '--prod',
    '--legacy',
    'deploy',
    '--config.node-linker=hoisted',
    toolkit,
  ],
  { cwd: root, stdio: ['ignore', 'ignore', 'inherit'] },
);
// pnpm's own note: it names the home folder of whoever built the app.
rmSync(join(toolkit, 'node_modules', '.modules.yaml'), { force: true });

// Node of its own: the workers run on it, and so does what an AI writes for a chat.
const bin = join(run, 'node', 'bin', 'node');
mkdirSync(dirname(bin), { recursive: true });
if (what === 'package' && !linux) {
  const name = `node-v${NODE}-darwin-arm64`;
  const cache = join(here, '.cache', `${name}.tar.gz`);
  if (!existsSync(cache)) {
    const r = await fetch(`https://nodejs.org/dist/v${NODE}/${name}.tar.gz`);
    if (!r.ok) throw new Error(`Node: ${r.status}`);
    mkdirSync(dirname(cache), { recursive: true });
    writeFileSync(cache, globalThis.Buffer.from(await r.arrayBuffer()));
  }
  const sum = createHash('sha256').update(readFileSync(cache)).digest('hex');
  if (sum !== NODE_SHA256) {
    rmSync(cache);
    throw new Error('Node: this is not the file that was expected');
  }
  execFileSync('tar', [
    '-xzf',
    cache,
    '-C',
    join(run, 'node'),
    '--strip-components=1',
    `${name}/bin/node`,
    `${name}/LICENSE`,
  ]);
} else cpSync(process.execPath, bin);

// Speech into words. Only a Mac has what it needs; without it there is no microphone in the box.
if (process.platform === 'darwin')
  execFileSync(
    'swiftc',
    [
      ...['-parse-as-library', '-swift-version', '5', '-O', '-target', 'arm64-apple-macos13.0'],
      ...[join(here, 'speech/dictate.swift'), '-o', join(run, 'dictate')],
    ],
    { stdio: ['ignore', 'inherit', 'inherit'] },
  );

if (what === 'package') {
  const builder = createRequire(import.meta.url)('electron-builder');
  const { version } = JSON.parse(readFileSync(join(here, 'package.json'), 'utf8'));
  const { devDependencies } = JSON.parse(readFileSync(join(here, 'package.json'), 'utf8'));
  await builder.build({
    projectDir: here,
    targets: linux
      ? builder.Platform.LINUX.createTarget('dir')
      : builder.Platform.MAC.createTarget(forTests ? 'dir' : 'dmg', builder.Arch.arm64),
    publish: 'never',
    config: {
      appId: 'com.agentycs.app',
      productName: 'Agentycs',
      executableName: linux ? 'agentycs' : 'Agentycs',
      electronVersion: devDependencies.electron,
      buildVersion: version,
      directories: {
        output: forTests && !linux ? 'release/for-tests' : 'release',
        buildResources: 'icons',
      },
      // Everything is in the bundles: no dependency of ours goes along.
      files: ['dist/app/**', 'dist/pages/**', 'package.json', '!node_modules'],
      extraResources: [{ from: 'dist/run', to: 'run', filter: ['**/*'] }],
      npmRebuild: false,
      asar: true,
      protocols: [{ name: 'Agentycs', schemes: ['agentycs'] }],
      // Nobody makes a Node of our app, or puts code beside it.
      electronFuses: {
        runAsNode: false,
        enableNodeOptionsEnvironmentVariable: false,
        enableNodeCliInspectArguments: forTests,
        onlyLoadAppFromAsar: true,
      },
      artifactName: 'Agentycs.${ext}',
      mac: {
        category: 'public.app-category.developer-tools',
        icon: 'icons/icon.png',
        // No Apple account yet: a signature of nobody, without which Apple silicon starts nothing.
        identity: '-',
        hardenedRuntime: false,
        gatekeeperAssess: false,
        minimumSystemVersion: '13.0',
        extendInfo: {
          NSHumanReadableCopyright: '',
          NSMicrophoneUsageDescription:
            'To write down what you dictate. The sound stays on this Mac.',
        },
      },
      dmg: { title: 'Agentycs' },
      linux: { icon: 'icons/icon.png', category: 'Development' },
    },
  });
  if (!forTests) {
    // Apple's own packer keeps the signature. That it does is looked at here, and not at people's.
    const zip = join(here, 'release', 'Agentycs.zip');
    const look = join(here, 'release', 'look');
    for (const old of [zip, `${zip}.sig`, look]) rmSync(old, { recursive: true, force: true });
    const app = join(here, 'release', 'mac-arm64', 'Agentycs.app');
    execFileSync('/usr/bin/ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', app, zip]);
    execFileSync('/usr/bin/ditto', ['-x', '-k', zip, look]);
    execFileSync(
      '/usr/bin/codesign',
      ['--verify', '--deep', '--strict', join(look, 'Agentycs.app')],
      { stdio: 'inherit' },
    );
    rmSync(look, { recursive: true });
  }
}
