/**
 * The JSON Schema a provider is given and the protocol its answer is parsed with must agree
 * (Codex's finding on 168f70f: the schema admitted a scope of "src/*.ts", which ClaimPath refuses,
 * so an answer that followed the schema ended the run as bad output). No provider is called.
 */
import { describe, expect, it } from 'vitest';
import { ClaimPath, ObjectivePlan, RepoPath, RunOutput, newId } from '@ycs/protocol';
import {
  OUTPUT_JSON_SCHEMA,
  PLAN_OUTPUT_JSON_SCHEMA,
  REVIEW_OUTPUT_JSON_SCHEMA,
  STRICT_OUTPUT_JSON_SCHEMA,
  parseOutput,
} from '../src/runtime';

type S = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const KEYWORDS = [
  ...['type', 'properties', 'required', 'additionalProperties', 'items', 'enum', 'pattern'],
  ...['minLength', 'maxLength', 'minItems', 'maxItems', 'minimum', 'maximum'],
];
/** What a provider enforcing the schema would admit: exactly the keywords the schemas use. */
function admits(s: S, v: unknown): boolean {
  for (const k of Object.keys(s)) if (!KEYWORDS.includes(k)) throw new Error(`keyword ${k}`);
  if (s.enum) return s.enum.includes(v);
  if (s.type === 'boolean') return typeof v === 'boolean';
  if (s.type === 'integer')
    return Number.isInteger(v) && (v as number) >= s.minimum && (v as number) <= s.maximum;
  if (s.type === 'string') {
    if (typeof v !== 'string') return false;
    const n = [...v].length;
    if (n < (s.minLength ?? 0) || n > (s.maxLength ?? Infinity)) return false;
    return !s.pattern || new RegExp(s.pattern).test(v);
  }
  if (s.type === 'array')
    return (
      Array.isArray(v) &&
      v.length >= (s.minItems ?? 0) &&
      v.length <= (s.maxItems ?? Infinity) &&
      v.every((x) => admits(s.items, x))
    );
  if (s.type !== 'object') throw new Error(`type ${s.type}`);
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const o = v as Record<string, unknown>;
  return (
    s.required.every((k: string) => k in o) &&
    Object.keys(o).every((k) => k in s.properties && admits(s.properties[k], o[k]))
  );
}
const parses = (v: unknown) => {
  try {
    parseOutput(structuredClone(v));
    return true;
  } catch {
    return false;
  }
};

const plan = () => ({
  acknowledged: true,
  outcome: 'completed',
  summary: 'Planned.',
  plan: {
    tasks: [
      {
        key: 'a',
        title: 'Add mul()',
        description: '',
        acceptanceCriteria: ['the unit test passes'],
        dependsOn: ['b'],
        assignee: newId('agent'),
        scope: ['src/math.js', 'test/'],
      },
    ],
  },
});
const review = () => ({
  acknowledged: true,
  outcome: 'completed',
  summary: 'Reviewed.',
  review: {
    verdict: 'request_changes',
    findings: [{ severity: 'major', summary: 'Wrong.', file: 'src/app/[id]/page.tsx', line: 3 }],
    criteria: [{ index: 1, met: false, evidence: 'src/app/[id]/page.tsx:3' }],
  },
});
const work = () => ({
  acknowledged: true,
  outcome: 'completed',
  summary: 'Done.',
  reply: 'ok',
  needsPicture: false,
  filesChanged: ['src/math.js'],
  remember: ['Lives in Leeds'],
  proposal: 'Tax rounding lives in src/tax.ts',
  teamMessages: [{ chatId: newId('chat'), text: 'Moved.', files: ['a.pdf'] }],
  questions: [{ chatId: newId('chat'), text: 'Which port?' }],
});

const PATHS = {
  good: [
    ...['src/', 'src/math.js', 'package.json', '.github/workflows/ci.yml', '.', './src', 'a/./b'],
    ...['..a/b', '...', 'a/..b', 'a..b', 'docs/été.md', 'with space/x', '@scope/pkg/', 'a~b', '-x'],
  ],
  bad: [
    ...['src/*.ts', 'src/**', 'src/{a,b}.ts', 'src/[ab].ts', 'a?', '', '/etc/passwd', '~/x', '..'],
    ...['../x', 'src/../../x', 'a/..', 'C:/x', 'C:\\x', '..\\x', 'a\\..\\b'],
  ],
};

describe('the schemas given to providers', () => {
  it('a scope with a glob is refused by the schema, not only by the protocol', () => {
    const v = plan();
    expect(admits(PLAN_OUTPUT_JSON_SCHEMA, v)).toBe(true);
    expect(ObjectivePlan.safeParse(v.plan).success).toBe(true);
    v.plan.tasks[0]!.scope = ['src/*.ts'];
    expect(ObjectivePlan.safeParse(v.plan).success).toBe(false); // the contract is unchanged
    expect(admits(PLAN_OUTPUT_JSON_SCHEMA, v)).toBe(false);
  });

  it('paths: useful ones are admitted, and none the protocol refuses', () => {
    const scope = (p: string) => {
      const v = plan();
      v.plan.tasks[0]!.scope = [p];
      return admits(PLAN_OUTPUT_JSON_SCHEMA, v);
    };
    const file = (p: string) => {
      const v = review();
      v.review.findings[0]!.file = p;
      return admits(REVIEW_OUTPUT_JSON_SCHEMA, v);
    };
    for (const p of PATHS.good) expect([p, scope(p), file(p)]).toEqual([p, true, true]);
    for (const p of PATHS.bad) expect([p, scope(p)]).toEqual([p, false]);
    expect(file('src/[id]/page.tsx')).toBe(true); // a finding may name a file with brackets
    expect(file('')).toBe(true); // "no file"

    // Every string of up to five of the characters that matter, and longer random ones.
    const chars = ['/', '.', 'a', '~', ':', '\\', '*', '['];
    let seed = 7;
    const next = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    const check = (p: string) => {
      if (scope(p) && !ClaimPath.safeParse(p).success) throw new Error(`scope ${p}`);
      if (p && file(p) && !RepoPath.safeParse(p).success) throw new Error(`file ${p}`);
    };
    const all = (prefix: string, left: number) => {
      check(prefix);
      if (left) for (const c of chars) all(prefix + c, left - 1);
    };
    all('', 5);
    for (let i = 0; i < 20_000; i++)
      check(Array.from({ length: 6 + next(12) }, () => chars[next(chars.length)]).join(''));
  });

  it('whatever the schema admits, the protocol accepts: every field, with awkward values', () => {
    const awkward: unknown[] = [
      ...['', ' ', '\n', '\t x', 'x\n', '..', '/', 'a/*', 'x'.repeat(200), 'x'.repeat(201)],
      ...['x'.repeat(280), 'x'.repeat(281), 'x'.repeat(400), 'x'.repeat(401), 'x'.repeat(4001)],
      ...['codex', 'approve', 'completed', '\ufeff', newId('agent'), newId('task')],
      ...[null, true, -1, 0, 1, 1.5, 2 ** 53, 1e300, [], {}, [''], [' '], ['a/*'], ['a', 'b']],
      ...[Array(21).fill('a'), Array(101).fill('a')],
    ];
    let admitted = 0;
    /** Replace each value inside `v` in turn, and add an unknown key to each object. */
    const mutate = (root: () => unknown, schema: S) => {
      const at = (path: (string | number)[], node: unknown) => {
        for (const a of awkward) {
          const v = { root: root() } as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
          const parent = ['root', ...path].slice(0, -1).reduce((o, k) => o[k], v);
          parent[['root', ...path].at(-1)!] = a;
          if (admits(schema, v.root)) {
            admitted++;
            expect([path.join('.'), a, parses(v.root)]).toEqual([path.join('.'), a, true]);
          }
        }
        if (node && typeof node === 'object')
          for (const [k, x] of Object.entries(node)) at([...path, k], x);
      };
      expect(admits(schema, root())).toBe(true);
      expect(parses(root())).toBe(true);
      at([], root());
    };
    mutate(plan, PLAN_OUTPUT_JSON_SCHEMA);
    mutate(review, REVIEW_OUTPUT_JSON_SCHEMA);
    mutate(work, OUTPUT_JSON_SCHEMA);
    mutate(work, STRICT_OUTPUT_JSON_SCHEMA);
    expect(admitted).toBeGreaterThan(80);
  });

  it("the values that stand for 'absent' are removed, not stored", () => {
    const v = review();
    Object.assign(v.review.findings[0]!, { file: '', line: 0 });
    expect(admits(REVIEW_OUTPUT_JSON_SCHEMA, v)).toBe(true);
    expect(parseOutput(v).review!.findings).toEqual([{ severity: 'major', summary: 'Wrong.' }]);
  });

  it.each([
    ['work', STRICT_OUTPUT_JSON_SCHEMA],
    ['review', REVIEW_OUTPUT_JSON_SCHEMA],
    ['plan', PLAN_OUTPUT_JSON_SCHEMA],
  ])('%s: fits the rules of strict structured output', (_name, schema) => {
    const walk = (s: S, depth: number) => {
      expect(Object.keys(s).filter((k) => !KEYWORDS.includes(k))).toEqual([]);
      expect(depth).toBeLessThanOrEqual(10);
      if (s.pattern) {
        expect(s.pattern).not.toMatch(/\(\?[=!<]/); // no lookaround
        expect(s.pattern).toMatch(/^\^.*\$$/);
      }
      if (s.items) walk(s.items, depth + 1);
      if (s.type !== 'object') return;
      expect(s.additionalProperties).toBe(false);
      expect([...s.required].sort()).toEqual(Object.keys(s.properties).sort());
      for (const x of Object.values(s.properties)) walk(x as S, depth + 1);
    };
    walk(schema, 1);
  });

  it('has every field of the contract, and no other', () => {
    expect(Object.keys(RunOutput.shape).sort()).toEqual(
      [
        ...new Set(
          [STRICT_OUTPUT_JSON_SCHEMA, REVIEW_OUTPUT_JSON_SCHEMA, PLAN_OUTPUT_JSON_SCHEMA].flatMap(
            (s: S) => Object.keys(s.properties),
          ),
        ),
      ].sort(),
    );
  });
});
