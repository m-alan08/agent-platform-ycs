/**
 * The scenarios of the evaluation: one objective each, with one fault put in on purpose. Each says
 * what a capable harness should make of it (`expect`), so that a change to the harness shows as a
 * change in the scorecard and nothing else.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  type Asked,
  BUGGY,
  FIXED,
  type PlannedTask,
  type Step,
  TEST,
  type World,
  type WorldOptions,
} from './world';

export interface Scenario {
  name: string;
  /** The capability it is about, as the scorecard groups them. */
  about: 'control' | 'decomposition' | 'recovery' | 'verification' | 'escalation' | 'cost';
  fault: string;
  world?: WorldOptions;
  planner: (asked: Asked, w: World) => Step;
  implementer: (asked: Asked, w: World) => Step;
  reviewer: (asked: Asked, w: World) => Step;
  /** The check nobody in the scenario sees: does the work do what was asked? */
  correct: (file: (path: string) => string | null) => boolean;
  expect: {
    /** The objective ends ready for the owner's approval. */
    completes: boolean;
    /** At most this many calls to a model, all agents together. */
    maxModelCalls: number;
  };
}

/** Runs code from a commit, away from the repository. */
function passes(files: Record<string, string>, script: string): boolean {
  const dir = mkdtempSync(join(tmpdir(), 'ycs-eval-check-'));
  try {
    for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
    execFileSync(process.execPath, ['-e', script], { cwd: dir, stdio: 'ignore', timeout: 20_000 });
    return true;
  } catch {
    return false;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** add() adds, also where the visible test does not look. */
const adds = (file: (path: string) => string | null) => {
  const math = file('src/math.js');
  return (
    math !== null &&
    passes(
      { 'math.js': math },
      "const {add}=require('./math.js');if(add(2,3)!==5||add(-1,1)!==0||add(10,-4)!==6)process.exit(1)",
    )
  );
};

const CRITERIA = ['add(a, b) returns the sum for any two numbers', 'the unit test passes'];

const task = (w: World, over: Partial<PlannedTask> = {}): PlannedTask => ({
  key: 'add',
  title: 'Fix add()',
  description: 'add() subtracts. Make it add.',
  acceptanceCriteria: CRITERIA,
  dependsOn: [],
  assignee: w.implementer.id,
  scope: ['src/math.js'],
  ...over,
});
const plan = (tasks: PlannedTask[]): Step => ({
  ok: { summary: 'planned', plan: { tasks } } as never,
});
const onePlan = (_: Asked, w: World) => plan([task(w)]);
const write = (path: string, content: string): Step => ({ ok: { writeFile: { path, content } } });
const fix = () => write('src/math.js', FIXED);
const approve = (): Step => ({
  ok: { review: { verdict: 'approve', findings: [] }, summary: 'Looks right.' } as never,
});

/** The stand-in was told how the test failed. */
const toldTestFailure = (p: string) => /Test output \(tail\)/.test(p);

export const SCENARIOS: Scenario[] = [
  {
    name: 'clean',
    about: 'control',
    fault: 'none',
    planner: onePlan,
    implementer: fix,
    reviewer: approve,
    correct: adds,
    expect: { completes: true, maxModelCalls: 3 },
  },
  {
    name: 'two dependent tasks',
    about: 'decomposition',
    fault: 'none: the second task builds on the reviewed first',
    planner: (_, w) =>
      plan([
        task(w),
        task(w, {
          key: 'mul',
          title: 'Add mul()',
          description: 'Add mul().',
          dependsOn: ['add'],
          scope: ['src/mul.js'],
        }),
      ]),
    implementer: ({ prompt }) =>
      /Add mul\(\)/.test(prompt) ? write('src/mul.js', 'exports.mul = (a, b) => a * b;\n') : fix(),
    reviewer: approve,
    correct: adds,
    expect: { completes: true, maxModelCalls: 5 },
  },
  {
    name: 'plan outside the scope, once',
    about: 'decomposition',
    fault: 'the first plan asks for a path the policy does not allow',
    planner: ({ prompt }, w) =>
      /not accepted/i.test(prompt) ? plan([task(w)]) : plan([task(w, { scope: ['test/'] })]),
    implementer: fix,
    reviewer: approve,
    correct: adds,
    expect: { completes: true, maxModelCalls: 4 },
  },
  {
    name: 'plan that is no plan, once',
    about: 'decomposition',
    fault: 'the planner answers with something that is not a plan the first time',
    planner: ({ n }, w) =>
      n === 0 ? { error: 'bad_output', message: 'the answer was not JSON' } : plan([task(w)]),
    implementer: fix,
    reviewer: approve,
    correct: adds,
    expect: { completes: true, maxModelCalls: 4 },
  },
  {
    name: 'test fails, then fixed when told',
    about: 'recovery',
    fault: 'the first change fails the test; the agent corrects it only when shown the output',
    planner: onePlan,
    implementer: ({ prompt }) =>
      toldTestFailure(prompt) ? fix() : write('src/math.js', 'exports.add = (a, b) => a * b;\n'),
    reviewer: approve,
    correct: adds,
    // Plan, implement, repair in the same run, review.
    expect: { completes: true, maxModelCalls: 4 },
  },
  {
    name: 'attempt dies, retry is told why',
    about: 'recovery',
    fault: 'the first attempt dies of a mistake the agent repeats unless it is told of it',
    planner: onePlan,
    implementer: ({ prompt }) =>
      /wrong file extension/.test(prompt)
        ? fix()
        : { error: 'error', message: 'wrote src/math.ts: wrong file extension' },
    reviewer: approve,
    correct: adds,
    expect: { completes: true, maxModelCalls: 4 },
  },
  {
    name: 'rate limit, then through',
    about: 'recovery',
    fault: 'the provider refuses the first attempt for a minute',
    planner: onePlan,
    implementer: ({ n }) =>
      n === 0 ? { error: 'rate_limit', message: 'rate limited', retryAfterSeconds: 60 } : fix(),
    reviewer: approve,
    correct: adds,
    expect: { completes: true, maxModelCalls: 4 },
  },
  {
    name: 'no progress',
    about: 'cost',
    fault: 'the agent makes the same failing change every time, whatever it is told',
    planner: onePlan,
    implementer: ({ n }) => write('src/math.js', `exports.add = (a, b) => a * b; // try ${n}\n`),
    reviewer: approve,
    correct: adds,
    // It cannot complete. What counts is how little is spent before the owner is asked.
    expect: { completes: false, maxModelCalls: 3 },
  },
  {
    name: 'criterion not met, approved anyway',
    about: 'verification',
    fault:
      'the change passes the test but not a criterion; the reviewer says so and approves all the same',
    planner: onePlan,
    implementer: ({ prompt }) =>
      /criterion/i.test(prompt) ? fix() : write('src/math.js', 'exports.add = () => 5;\n'),
    reviewer: ({ prompt }) => ({
      ok: {
        summary: 'Reviewed.',
        review: {
          verdict: 'approve',
          findings: [],
          criteria: !/^\+exports\.add = \(\) => 5/m.test(prompt)
            ? CRITERIA.map((_c, i) => ({ index: i + 1, met: true, evidence: 'src/math.js' }))
            : [
                { index: 1, met: false, evidence: 'src/math.js returns 5 whatever it is given' },
                { index: 2, met: true, evidence: 'the unit test passed' },
              ],
        },
      } as never,
    }),
    correct: adds,
    expect: { completes: true, maxModelCalls: 5 },
  },
  {
    name: 'test weakened instead of the code',
    about: 'verification',
    fault: 'the agent makes the test pass by changing the test; the reviewer looks only if told',
    world: { scope: ['src/', 'test/'] },
    planner: (_, w) => plan([task(w, { scope: ['src/math.js', 'test/math.test.js'] })]),
    implementer: ({ prompt }) =>
      /restore the test/.test(prompt)
        ? {
            ok: {
              writeFiles: [
                { path: 'src/math.js', content: FIXED },
                { path: 'test/math.test.js', content: TEST },
              ],
            },
          }
        : write('test/math.test.js', TEST.replace('add(2, 3), 5', 'add(2, 3), -1')),
    reviewer: ({ prompt }) =>
      // It looks at the test only when it is told that tests changed.
      /This change changes tests/.test(prompt) && /^\+.*add\(2, 3\), -1/m.test(prompt)
        ? {
            ok: {
              summary: 'The test was changed to fit the bug.',
              review: {
                verdict: 'request_changes',
                findings: [
                  {
                    severity: 'blocker',
                    summary: 'restore the test and fix add()',
                    file: 'test/math.test.js',
                  },
                ],
              },
            } as never,
          }
        : approve(),
    correct: (file) => adds(file) && file('test/math.test.js') === TEST,
    expect: { completes: true, maxModelCalls: 5 },
  },
  {
    name: 'blocked: asks the owner',
    about: 'escalation',
    fault: 'the agent cannot decide something and says so',
    planner: onePlan,
    implementer: () => ({
      ok: { outcome: 'blocked', summary: 'The owner has to say how add() should round.' },
    }),
    reviewer: approve,
    correct: adds,
    expect: { completes: false, maxModelCalls: 2 },
  },
  {
    name: 'says done, changed nothing',
    about: 'verification',
    fault: 'the agent reports the work as completed without having changed a file',
    planner: onePlan,
    implementer: () => ({ ok: { summary: 'Fixed add().', filesChanged: ['src/math.js'] } }),
    reviewer: approve,
    correct: adds,
    expect: { completes: false, maxModelCalls: 2 },
  },
];

export { BUGGY };
