/** Runs one scenario to its end and measures it. */
import type { Scenario } from './scenarios';
import { StandIn, makeWorld } from './world';

export interface Row {
  name: string;
  about: Scenario['about'];
  fault: string;
  /** How the objective ended. */
  status: string;
  /** Ready for the owner's approval. */
  completed: boolean;
  /** The hidden check on the reviewed work. Null: nothing was reviewed. */
  correct: boolean | null;
  /** Reviewed and handed to the owner as done, and wrong. */
  falseCompletion: boolean;
  /** The owner was asked to step in. */
  ownerAsked: number;
  /** Calls to a model, all agents together. */
  modelCalls: number;
  /** Characters sent to models: what the calls cost, roughly. */
  promptChars: number;
  runs: number;
  attempts: number;
  fixRounds: number;
  /** A fault was put in that a capable harness gets over. */
  recoverable: boolean;
  /** As a capable harness would have it. */
  asExpected: boolean;
}

const ENDED = ['ready_for_approval', 'blocked', 'cancelled', 'completed'];

export async function runScenario(sc: Scenario): Promise<Row> {
  const w = await makeWorld(sc.world);
  try {
    const obj = await w.create();
    const judge = new StandIn((asked) =>
      asked.plan ? sc.planner(asked, w) : sc.reviewer(asked, w),
    );
    const maker = new StandIn((asked) => sc.implementer(asked, w));
    const get = () => w.client.getObjective(obj.id);
    let quiet = 0;
    for (let i = 0; i < 40 && quiet < 4; i++) {
      const a = await w.work(w.reviewer.id, judge);
      const b = await w.work(w.implementer.id, maker);
      if (a.claimed + b.claimed) {
        quiet = 0;
        continue;
      }
      const d = await get();
      if (ENDED.includes(d.objective.status) && !d.progress.openRuns) break;
      // Nothing to claim: a retry waits for its time, or the owner is awaited.
      quiet++;
      w.advance(10 * 60_000);
    }
    const d = await get();
    const reviewed = d.progress.tasks.filter((t) => t.reviewed && t.latestCommit);
    const completed = d.objective.status === 'ready_for_approval';
    const last = reviewed.at(-1)?.latestCommit;
    const correct = last ? sc.correct((path) => w.fileAt(last, path)) : null;
    const calls = [...judge.calls, ...maker.calls];
    const row = {
      name: sc.name,
      about: sc.about,
      fault: sc.fault,
      status: d.objective.status,
      completed,
      correct,
      falseCompletion: completed && correct === false,
      ownerAsked: (await w.ownerMessages()).filter((m) => m.subject?.startsWith('Needs you'))
        .length,
      modelCalls: calls.length,
      promptChars: calls.reduce((n, c) => n + c.prompt.length, 0),
      runs: d.progress.usage.runs,
      attempts: d.progress.usage.attempts,
      fixRounds: d.progress.tasks.reduce((n, t) => n + t.fixRounds, 0),
      recoverable: sc.expect.completes && !sc.fault.startsWith('none'),
    };
    return {
      ...row,
      asExpected:
        row.completed === sc.expect.completes &&
        !row.falseCompletion &&
        (!row.completed || row.correct === true) &&
        row.modelCalls <= sc.expect.maxModelCalls &&
        (row.completed || row.ownerAsked > 0),
    };
  } finally {
    await w.close();
  }
}

/** The scorecard: what the suite says about the harness as a whole. */
export function summarize(rows: Row[]) {
  const n = rows.length;
  const faulty = rows.filter((r) => r.recoverable);
  const sum = (f: (r: Row) => number) => rows.reduce((a, r) => a + f(r), 0);
  return {
    scenarios: n,
    asExpected: rows.filter((r) => r.asExpected).length,
    completedCorrect: rows.filter((r) => r.completed && r.correct).length,
    falseCompletions: rows.filter((r) => r.falseCompletion).length,
    /** Of the scenarios with a fault that can be got over: ended done and right. */
    recovered: `${faulty.filter((r) => r.completed && r.correct).length}/${faulty.length}`,
    stoppedForOwner: rows.filter((r) => !r.completed && r.ownerAsked > 0).length,
    modelCalls: sum((r) => r.modelCalls),
    promptChars: sum((r) => r.promptChars),
    runs: sum((r) => r.runs),
    attempts: sum((r) => r.attempts),
    fixRounds: sum((r) => r.fixRounds),
  };
}
