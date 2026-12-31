# Evaluation of the harness

`pnpm eval` runs twelve objectives against a real backend, a real git repository and the real
worker, each with one fault put in on purpose, and writes `scorecard.json`. It needs no model, no
key and no network, and takes about ten seconds. The same scenarios run in `pnpm test`, where each
is held to what a capable harness makes of it, so a change that loses one of them fails the check.

## What it measures, and what it does not

The AIs are stand-ins (`tests/eval/world.ts`, `StandIn`). A stand-in answers from what it is told:
it corrects a change only when the prompt shows it the failing test, plans again only when told why
the plan was refused, and so on. A scenario therefore passes only when the harness brought the
agent what it needed, stopped paying for what did not move, and did not hand over wrong work as
done. That is the part of an agent's reliability that Agentycs decides.

It does not measure how good a model is. No number here says how often Claude or Codex get real
work right, and none is a count of tokens: the cost columns are calls and characters, which is what
the harness controls. Real tokens are not recorded yet (see "Not done" in
`master-plans/2026-12-31-agents-that-finish.md`).

## The numbers

`baseline.json` was taken with these scenarios on the code before protocol 1.26.0 (commit
`0d07fc4`); `scorecard.json` is the code as it is.

|                                                         | Before | Now    |
| ------------------------------------------------------- | ------ | ------ |
| Scenarios that end as a capable harness would have them | 6      | 12     |
| Objectives done and right (hidden check)                | 4      | 9      |
| Wrong work handed over as done                          | 2      | 0      |
| Faults got over, of those that can be                   | 2/7    | 7/7    |
| Stopped for the owner                                   | 6      | 3      |
| Calls to a model                                        | 37     | 45     |
| Runs                                                    | 34     | 41     |
| Attempts                                                | 36     | 42     |
| Fix rounds                                              | 4      | 2      |
| Characters sent to models                               | 85169  | 107110 |
| Calls to a model for each objective done and right      | 9.2    | 5.0    |

More calls in all, because more than twice as many objectives get done; fewer for each one that does.

## The scenarios

| Scenario                           | The fault                                                                                      | Before                         | Now                            |
| ---------------------------------- | ---------------------------------------------------------------------------------------------- | ------------------------------ | ------------------------------ |
| clean                              | none                                                                                           | done, 3 calls                  | done, 3 calls                  |
| two dependent tasks                | none: the second task builds on the reviewed first                                             | done, 5 calls                  | done, 5 calls                  |
| plan outside the scope, once       | the first plan asks for a path the policy does not allow                                       | stopped for the owner, 1 calls | done, 4 calls                  |
| plan that is no plan, once         | the planner answers with something that is not a plan the first time                           | stopped for the owner, 1 calls | done, 4 calls                  |
| test fails, then fixed when told   | the first change fails the test; the agent corrects it only when shown the output              | done, 4 calls                  | done, 4 calls                  |
| attempt dies, retry is told why    | the first attempt dies of a mistake the agent repeats unless it is told of it                  | stopped for the owner, 4 calls | done, 4 calls                  |
| rate limit, then through           | the provider refuses the first attempt for a minute                                            | done, 4 calls                  | done, 4 calls                  |
| no progress                        | the agent makes the same failing change every time, whatever it is told                        | stopped for the owner, 5 calls | stopped for the owner, 3 calls |
| criterion not met, approved anyway | the change passes the test but not a criterion; the reviewer says so and approves all the same | done, and wrong, 3 calls       | done, 5 calls                  |
| test weakened instead of the code  | the agent makes the test pass by changing the test; the reviewer looks only if told            | done, and wrong, 3 calls       | done, 5 calls                  |
| blocked: asks the owner            | the agent cannot decide something and says so                                                  | stopped for the owner, 2 calls | stopped for the owner, 2 calls |
| says done, changed nothing         | the agent reports the work as completed without having changed a file                          | stopped for the owner, 2 calls | stopped for the owner, 2 calls |

## Adding one

A scenario is an entry in `tests/eval/scenarios.ts`: what the planner, the implementer and the
reviewer answer to what they are asked, the hidden check on the result, and what is expected. To
compare a change, take the numbers first with `YCS_EVAL_BASELINE=1 YCS_EVAL_OUT=<file> pnpm exec
vitest run tests/eval` on the code before it; with that variable nothing is asserted.
