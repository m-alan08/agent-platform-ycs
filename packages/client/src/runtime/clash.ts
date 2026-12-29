/**
 * What two branches do to each other, before either is merged. A list of changed files misses much of
 * it: a renamed function that the other one still calls, the same helper written twice, two database
 * steps with one number. And it says too much: two far ends of a long file do not disturb each other.
 *
 * Reads commits only, changes nothing, and runs nothing from the repository. What it finds in names
 * and lines is a guess (`sure: false`); what git itself refuses to merge is not.
 */
import { git, noMergeDrivers } from './repo';

export type ClashKind =
  /** Both changed the same lines. */
  | 'lines'
  /** One changed a file that the other one removed. */
  | 'removed_file'
  /** Both made a file of the same name. */
  | 'same_new_file'
  /** Names that differ only in capital letters: one file on a Mac or Windows. */
  | 'letter_case'
  /** Both wrote the same thing. It merges by itself, so nothing else says that work was done twice. */
  | 'same_change'
  /** Both made something of the same name in different places. */
  | 'same_name'
  /** One took a name away, or changed it, and the other one began to use it. */
  | 'gone_name'
  | 'changed_name'
  /** Both took the next number, or go on from the same database step. */
  | 'same_number'
  /** Two versions of one package. */
  | 'dependency'
  /** One moved a file that the other one changed. */
  | 'moved_file'
  /** The same file in different places: worth a look, no more. */
  | 'same_file';

export interface Clash {
  kind: ClashKind;
  /** In the first branch, or in both. */
  path: string;
  /** In the second one, where it differs. */
  other?: string;
  /** The function, package, address or number. */
  name?: string;
  sure: boolean;
}

const MAX_FILES = 2_000;
const MAX_TEXT = 4_000_000;
const MAX_CLASHES = 50;

interface Change {
  /** A, D, M, R or T, as git calls them. */
  how: string;
  path: string;
  /** Its name before, of a file that was moved. */
  from: string;
  blob: string;
}
interface Side {
  start: string;
  tip: string;
  changes: Change[];
  /** Lines by file, as they were added and taken away. */
  added: Map<string, string[]>;
  removed: Map<string, string[]>;
}

/** Made by a program. Two of them always differ, and are made anew after the merge. */
const GENERATED =
  /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|Cargo\.lock|poetry\.lock|uv\.lock|Pipfile\.lock|Gemfile\.lock|composer\.lock|go\.sum|flake\.lock|Podfile\.lock|Package\.resolved)$|(^|\/)(dist|build|node_modules|vendor|__snapshots__)\/|\.(min\.(js|css)|map|snap)$/;
const CODE =
  /\.([cm]?[jt]sx?|vue|svelte|py|go|rs|rb|java|kts?|swift|cs|php|scala|c|cc|cpp|h|hpp|sql|graphql|proto)$/;
const TEST = /(^|\/)(tests?|__tests__|spec|fixtures|e2e|mocks?)\/|[._-](test|spec)\.\w+$/;

/** What a line gives a name to, at the start of it: a name inside a function is nobody else's. */
const DEFINES = [
  /^(?:export\s+)?(?:default\s+)?(?:declare\s+)?(?:abstract\s+)?(?:async\s+)?(?:function\*?|class|interface|type|enum|const|let|var|namespace)\s+([A-Za-z_$][\w$]*)/,
  /^(?:async\s+)?(?:def|class)\s+([A-Za-z_]\w*)/,
  /^func\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)/,
  /^(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?(?:fn|struct|enum|trait|type|const|static)\s+([A-Za-z_]\w*)/,
  /^(?:public|internal|open|private|protected|static|final|sealed|data|\s)*(?:class|interface|enum|record|object|protocol|struct|fun|func)\s+([A-Za-z_]\w*)/,
  /^(?:message|service|input|type|enum)\s+([A-Za-z_]\w*)/,
];
/** Said in so many places that it means nothing. */
const COMMON = new Set(
  'main setup default index handler props state config options params context result data item items value values init start stop render test tests root schema logger client server router route routes page layout metadata constructor toString equals clone create update remove delete get set run load save close open'.split(
    ' ',
  ),
);
const telling = (name: string) => name.length >= 4 && !COMMON.has(name) && !/^[A-Z]$/.test(name);

function defined(line: string): string | null {
  for (const r of DEFINES) {
    const name = r.exec(line)?.[1];
    if (name) return telling(name) ? name : null;
  }
  return null;
}
/** Addresses and settings are agreements too: '/v1/users/:id', PAYMENT_API_KEY. */
const agreements = (line: string): string[] => [
  ...[...line.matchAll(/(['"`])(\/[\w:{}*.-]+(?:\/[\w:{}*.-]+)+)\1/g)].map((m) => m[2]!),
  ...[...line.matchAll(/\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b/g)].map((m) => m[0]),
];

const each = <T>(lines: Map<string, string[]>, read: (line: string) => T[], where = CODE) => {
  const out = new Map<T, { path: string; line: string }>();
  for (const [path, all] of lines)
    if (where.test(path) && !GENERATED.test(path))
      for (const line of all)
        for (const x of read(line)) if (!out.has(x)) out.set(x, { path, line });
  return out;
};

async function changesOf(cwd: string, start: string, tip: string): Promise<Change[]> {
  const raw = (
    await git(
      [
        ...['diff', '--raw', '--no-abbrev', '-M', '-z', '--no-ext-diff', '--no-textconv'],
        ...[start, tip],
      ],
      cwd,
    )
  ).split('\0');
  const out: Change[] = [];
  for (let i = 0; i < raw.length && raw[i]?.startsWith(':');) {
    const [, , , blob, status] = raw[i]!.split(' ');
    const from = raw[i + 1]!;
    const moved = /^[RC]/.test(status!);
    out.push({ how: status![0]!, from, path: moved ? raw[i + 2]! : from, blob: blob! });
    i += moved ? 3 : 2;
  }
  return out;
}

async function sideOf(cwd: string, start: string, tip: string): Promise<Side | null> {
  const changes = await changesOf(cwd, start, tip);
  // A sweep over everything is one clash of its own, and too much to read.
  if (!changes.length || changes.length > MAX_FILES) return null;
  const added = new Map<string, string[]>();
  const removed = new Map<string, string[]>();
  const text = await git(
    [
      ...['-c', 'core.quotePath=false', 'diff', '-U0', '-M', '--no-color', '--no-ext-diff'],
      ...['--no-textconv', '--src-prefix=a/', '--dst-prefix=b/', start, tip],
    ],
    cwd,
  );
  let a = '';
  let b = '';
  let inside = false;
  for (const line of text.slice(0, MAX_TEXT).split('\n')) {
    if (line.startsWith('diff --git ')) inside = false;
    else if (line.startsWith('@@ ')) inside = true;
    else if (!inside) {
      if (line.startsWith('--- a/')) a = line.slice(6).replace(/\t$/, '');
      if (line.startsWith('+++ b/')) b = line.slice(6).replace(/\t$/, '');
      if (line === '--- /dev/null') a = '';
      if (line === '+++ /dev/null') b = '';
    } else if (line[0] === '+' || line[0] === '-') {
      const [to, path] = line[0] === '+' ? [added, b || a] : [removed, a || b];
      const all = to.get(path);
      if (all) all.push(line.slice(1));
      else to.set(path, [line.slice(1)]);
    }
  }
  return { start, tip, changes, added, removed };
}

const commitOf = async (cwd: string, ref: string) =>
  (await git(['rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`], cwd)).trim();

/** Where the branch left the trunk. Null: it has nothing of its own, or what it had is in there. */
async function ownStart(
  cwd: string,
  trunk: string,
  tip: string,
  alone: string[],
): Promise<string | null> {
  const start = (await git(['merge-base', trunk, tip], cwd, { allowExit: [1] })).trim();
  if (!start || start === tip) return null;
  // Also after "squash and merge", which leaves other commits with the same contents.
  const [tree, own] = await Promise.all([
    git(['merge-tree', '--write-tree', '--no-messages', trunk, tip], cwd, {
      ...{ allowExit: [1], plain: alone },
    }),
    git(['rev-parse', `${trunk}^{tree}`], cwd),
  ]);
  return tree.trim() === own.trim() ? null : start;
}

/** What git cannot merge: which file, and whether both, one or none of them had it before. */
async function refused(cwd: string, a: string, b: string, alone: string[]) {
  const out = await git(['merge-tree', '--write-tree', '--no-messages', '-z', a, b], cwd, {
    ...{ allowExit: [1], plain: alone },
  });
  const stages = new Map<string, Set<string>>();
  for (const e of out.split('\0').slice(1)) {
    const m = /^\d+ \w+ ([123])\t([\s\S]*)$/.exec(e);
    if (!m) continue;
    // Where one made a folder and the other a file, git adds the branch to the name.
    const path = m[2]!.replace(/~[^/]*$/, '');
    stages.set(path, (stages.get(path) ?? new Set()).add(m[1]!));
  }
  return stages;
}

/** `package.json`: what each side made of the packages. */
async function packages(cwd: string, s: Side, path: string) {
  const read = async (commit: string) => {
    try {
      const j = JSON.parse(await git(['show', `${commit}:${path}`], cwd)) as Record<string, object>;
      return Object.assign({}, j.dependencies, j.devDependencies, j.peerDependencies) as Record<
        string,
        string
      >;
    } catch {
      return {};
    }
  };
  const [before, after] = await Promise.all([read(s.start), read(s.tip)]);
  return new Map(Object.entries(after).filter(([k, v]) => before[k] !== v));
}

/** `0042_add_users.sql`: its folder and number. A date with a time is nobody else's. */
const numbered = (path: string) => /^((?:.*\/)?)(\d{1,6})[_-][^/]*\.\w+$/.exec(path);

const plain = (line: string) => line.replace(/\s+/g, ' ').trim();
/** Lines that say something: no brackets, imports, or endings. */
const says = (line: string) =>
  plain(line).length >= 20 &&
  !/^(import|from|use|using|#include|\/\/|\/?\*|#|<\/)/.test(plain(line));

/**
 * What branch `a` and branch `b` do to each other. `trunk`: where both are to be merged.
 * Nothing when one goes on from the other, is merged already, or has no changes.
 */
export async function clashesBetween(
  cwd: string,
  o: { trunk: string; a: string; b: string },
): Promise<Clash[]> {
  const [alone, trunk, tipA, tipB] = await Promise.all([
    noMergeDrivers(cwd),
    commitOf(cwd, o.trunk),
    commitOf(cwd, o.a),
    commitOf(cwd, o.b),
  ]);
  const common = (await git(['merge-base', tipA, tipB], cwd, { allowExit: [1] })).trim();
  if (!common || common === tipA || common === tipB) return [];
  const [startA, startB] = await Promise.all([
    ownStart(cwd, trunk, tipA, alone),
    ownStart(cwd, trunk, tipB, alone),
  ]);
  if (!startA || !startB) return [];
  const [a, b] = await Promise.all([sideOf(cwd, startA, tipA), sideOf(cwd, startB, tipB)]);
  if (!a || !b) return [];

  const found = new Map<string, Clash>();
  const add = (c: Clash) => {
    const key = `${c.kind}:${c.path}:${c.name ?? ''}`;
    if (!found.has(key)) found.set(key, c);
  };
  /** Files about which something was said already, by the first one's name. */
  const told = new Set<string>();

  // --- files
  const byName = (s: Side) =>
    new Map(
      s.changes.flatMap(
        (c) =>
          [
            [c.from, c],
            [c.path, c],
          ] as const,
      ),
    );
  const [filesA, filesB] = [byName(a), byName(b)];
  const stages = await refused(cwd, tipA, tipB, alone);
  for (const [path, seen] of stages) {
    // Git names it as the one who moved it does.
    const x = filesA.get(path) ?? filesA.get(filesB.get(path)?.from ?? '');
    const y = filesB.get(path) ?? filesB.get(x?.from ?? '');
    // Else only one of them wrote it, and it disagrees with the trunk, not with the other one.
    if (!x || !y || GENERATED.test(path)) continue;
    told.add(x.path);
    const kind = !seen.has('1') ? 'same_new_file' : seen.size === 3 ? 'lines' : 'removed_file';
    add({ kind, path: x.path, ...(y.path === x.path ? {} : { other: y.path }), sure: true });
  }
  const same = new Map(
    b.changes.filter((c) => c.how !== 'D' && !GENERATED.test(c.path)).map((c) => [c.blob, c]),
  );
  for (const x of a.changes) {
    if (GENERATED.test(x.path) || told.has(x.path)) continue;
    const twin = x.how !== 'D' && x.how !== 'R' ? same.get(x.blob) : undefined;
    if (twin && twin.how !== 'R' && (twin.path === x.path || (x.how === 'A' && twin.how === 'A'))) {
      const empty = !(a.added.get(x.path) ?? []).some(says);
      if (!empty || twin.path === x.path)
        add({
          kind: 'same_change',
          path: x.path,
          ...(twin.path === x.path ? {} : { other: twin.path }),
          sure: true,
        });
      told.add(x.path);
      continue;
    }
    const y = filesB.get(x.from) ?? filesB.get(x.path);
    if (!y) continue;
    if (x.how === 'D' && y.how === 'D') continue;
    const mine = new Set((a.added.get(x.path) ?? []).filter(says).map(plain));
    const twice = (b.added.get(y.path) ?? []).filter((l) => says(l) && mine.has(plain(l)));
    const moved = (x.how === 'R') !== (y.how === 'R');
    add({
      kind: new Set(twice).size >= 3 ? 'same_change' : moved ? 'moved_file' : 'same_file',
      path: x.path,
      ...(y.path === x.path ? {} : { other: y.path }),
      sure: false,
    });
    told.add(x.path);
  }
  const lower = new Map(
    b.changes.filter((c) => c.how === 'A').map((c) => [c.path.toLowerCase(), c]),
  );
  for (const x of a.changes) {
    const y = x.how === 'A' ? lower.get(x.path.toLowerCase()) : undefined;
    if (y && y.path !== x.path)
      add({ kind: 'letter_case', path: x.path, other: y.path, sure: true });
  }

  // --- numbers
  const newOnes = (s: Side) => s.changes.filter((c) => c.how === 'A');
  for (const x of newOnes(a)) {
    const m = numbered(x.path);
    if (!m || TEST.test(x.path)) continue;
    const y = newOnes(b).find((c) => {
      const n = numbered(c.path);
      return n && n[1] === m[1] && Number(n[2]) === Number(m[2]) && c.path !== x.path;
    });
    if (y) add({ kind: 'same_number', path: x.path, other: y.path, name: m[2]!, sure: true });
  }
  // Alembic: each step names the one before it.
  const parent = (line: string) => {
    const m = /^down_revision\b[^=]*=\s*['"](\w+)['"]/.exec(line);
    return m ? [m[1]!] : [];
  };
  const parentsB = each(b.added, parent, /\.py$/);
  for (const [name, x] of each(a.added, parent, /\.py$/)) {
    const y = parentsB.get(name);
    if (y && y.path !== x.path)
      add({ kind: 'same_number', path: x.path, other: y.path, name, sure: true });
  }

  // --- packages
  for (const x of a.changes) {
    if (!/(^|\/)package\.json$/.test(x.path) || !filesB.has(x.path)) continue;
    const [pa, pb] = await Promise.all([packages(cwd, a, x.path), packages(cwd, b, x.path)]);
    for (const [name, v] of pa)
      if (pb.has(name) && pb.get(name) !== v)
        add({ kind: 'dependency', path: x.path, name, sure: true });
  }

  // --- names
  const def = (line: string) => {
    const n = defined(line);
    return n ? [n] : [];
  };
  const names = (s: Side) => ({ made: each(s.added, def), gone: each(s.removed, def) });
  const [na, nb] = [names(a), names(b)];
  for (const [name, x] of na.made) {
    const y = nb.made.get(name);
    if (!y || y.path === x.path || na.gone.has(name) || nb.gone.has(name)) continue;
    if (TEST.test(x.path) || TEST.test(y.path) || told.has(x.path)) continue;
    // In JavaScript a name without "export" is known in its own file only.
    if ([x, y].some((d) => /\.[cm]?[jt]sx?$/.test(d.path) && !d.line.startsWith('export')))
      continue;
    add({ kind: 'same_name', path: x.path, other: y.path, name, sure: false });
  }
  const uses = (s: Side, name: string, called = false) => {
    const word = new RegExp(
      `(?<![\\w$/-])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}${called ? '\\s*[(<]' : '(?![\\w$/-])'}`,
    );
    for (const [path, lines] of s.added)
      if (CODE.test(path) && !GENERATED.test(path))
        if (lines.some((l) => word.test(l) && !/^\s*(\/\/|\*|#)/.test(l))) return path;
    return null;
  };
  const shape = (line: string) => plain(line).replace(/\s*[{;]?\s*$/, '');
  for (const [from, to, n, theirs, turned] of [
    [a, b, na, nb, false],
    [b, a, nb, na, true],
  ] as const) {
    const say = (kind: ClashKind, path: string, other: string, name: string) =>
      path !== other &&
      add({ kind, path: turned ? other : path, other: turned ? path : other, name, sure: false });
    for (const [name, x] of n.gone) {
      const now = n.made.get(name);
      // Made anew by the one who uses it: then it is theirs.
      if (theirs.made.has(name)) continue;
      if (now && (now.path !== x.path || shape(now.line) === shape(x.line) || !/\(/.test(x.line)))
        continue;
      const used = uses(to, name, !!now);
      if (used) say(now ? 'changed_name' : 'gone_name', x.path, used, name);
    }
    const kept = each(from.added, agreements);
    const own = each(to.removed, agreements);
    for (const [name, x] of each(from.removed, agreements)) {
      if (own.has(name)) continue;
      // An address may still be there, and answer something else.
      if (kept.has(name) && (name[0] !== '/' || shape(kept.get(name)!.line) === shape(x.line)))
        continue;
      const used = each(to.added, agreements).get(name);
      if (used) say(kept.has(name) ? 'changed_name' : 'gone_name', x.path, used.path, name);
    }
  }
  const order: ClashKind[] = [
    ...(['lines', 'removed_file', 'same_new_file', 'same_number', 'letter_case'] as const),
    ...(['dependency', 'same_change', 'gone_name', 'changed_name', 'same_name'] as const),
    ...(['moved_file', 'same_file'] as const),
  ];
  return [...found.values()]
    .sort((x, y) => order.indexOf(x.kind) - order.indexOf(y.kind) || (x.path < y.path ? -1 : 1))
    .slice(0, MAX_CLASHES);
}

/** For a person, and for an AI. */
export function clashLine(c: Clash): string {
  const both = c.other && c.other !== c.path ? `${c.path} and ${c.other}` : c.path;
  switch (c.kind) {
    case 'lines':
      return `Both changed the same lines of ${both}.`;
    case 'removed_file':
      return `One changed ${c.path}, the other one removed it.`;
    case 'same_new_file':
      return `Both made a new ${c.path}.`;
    case 'letter_case':
      return `${both} are one file on a Mac or Windows.`;
    case 'same_change':
      return `Both made the same change in ${both}.`;
    case 'same_name':
      return `Both made ${c.name}: in ${both}.`;
    case 'gone_name':
      return `${c.name} was removed on one side and is newly used on the other: ${both}.`;
    case 'changed_name':
      return `${c.name} changed on one side and is newly used on the other: ${both}.`;
    case 'same_number':
      return `Both took ${c.name} as the next step: ${both}.`;
    case 'dependency':
      return `Two versions of ${c.name} in ${both}.`;
    case 'moved_file':
      return `One moved a file that the other one changed: ${both}.`;
    case 'same_file':
      return `Both changed ${both}, in different places.`;
  }
}
