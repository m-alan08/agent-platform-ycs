# Master Plan: overlap before a pull request

Tier M. The person who asked was away and gave the go-ahead in advance, so what they did not confirm stands under Assumptions.

## Objective

Two people whose AIs work in one repository learn that they are about to collide before either opens a pull request.
Done when the [test on two Macs](../docs/two-macs.md) passes: seen by both in rounds 1 to 4, quiet in 5 and 6.

## Context

- An AI hears of other chats only when its own message is sent: `besideOf`, `packages/backend/src/services/chats.ts:949`.
- Tasks have claims (`packages/backend/src/services/claims.ts`), chats do not. Requests are compared by two shared words
  (`claims.ts:156`).
- A patch, `overlap-before-pr.patch`, is said to add live claims for chats, warnings to both sides, a hint for similar
  requests and a tool `plan_files`. **It was not attached, and is on no branch.** It is to be reviewed, not rebuilt.
- `packages/{backend,client,protocol,storage}` are held back from `main` until Codex has judged `62e7cd6`. No verdict was
  posted by 2026-12-26. So all of this stays on `claude/modest-bohr-0t3ycz`.

## Requirements

| ID  | What                                                                     | State                                       |
| --- | ------------------------------------------------------------------------ | ------------------------------------------- |
| F1  | Both people and both AIs hear of changes to the same files while working | Patch                                       |
| F2  | Collisions that a list of files cannot show are found                    | Built: `runtime/clash.ts`                   |
| F3  | Certain and possible are kept apart                                      | Built: `sure`                               |
| F4  | Quiet for unrelated, merged, stacked and generated work                  | Built, tested                               |
| F5  | Requests with one goal and other files are noticed                       | Measured; the AI should judge (phase 3)     |
| F6  | An AI that ignores a warning is handled                                  | Options in [overlap.md](../docs/overlap.md) |
| F7  | The founder's team page shows overlaps                                   | Phase 3                                     |
| N1  | One pair is compared in under a second                                   | 0.12 s at most in this repository           |
| N2  | Nothing from a repository is run, nothing is changed                     | Built: git reads only                       |

Every case, with its test or its gap: [overlap.md](../docs/overlap.md).

## Phases

1. **Done: compare two branches.** Check, tests, `ycs repo clash`, practice repository, a run with real Claude.
2. **Waiting for the patch: live warnings.** Read it critically, apply it to the branch, look at it at 360 and 1280 px, light and
   dark. Done when round 1 warns both.
3. **After 2: join the two.** The worker compares its branch with those of the chats beside it when an answer ends, and
   hands in what it found (additive protocol, announced on issue 1). Codex is told in the middle of its work
   (`turn/steer`), the others with the answer of a tool. The AI judges whether two requests mean the same. The team page
   shows open overlaps. Done when rounds 1 to 6 are right with Claude on one side and ChatGPT on the other.
4. **People: the test on two Macs**, then the [demo](../docs/demo.md) and its recording.

## Between us and a team that uses it

| What                                                       | State          | Evidence                                                                                                      |
| ---------------------------------------------------------- | -------------- | ------------------------------------------------------------------------------------------------------------- |
| A server that others can reach, with sign-in               | **Done**       | `/v1/health` of the Railway server: `auth: required`, 1.19.0; GitHub sign-in from a phone on 2026-12-26       |
| Copies of its data elsewhere                               | **Missing**    | Nightly copies lie on the same disk ([hosting.md](../docs/hosting.md))                                        |
| The app, published                                         | **Partly**     | 0.2.0 works on one Mac; its release is a draft, so `/download` leads to a page that is not there              |
| The app on a Mac without repository, Node or an AI program | **Not proven** | Built for it, tried only on a Mac that has them                                                               |
| ChatGPT answers in a chat on a real plan                   | **Missing**    | The plan was used up at each try                                                                              |
| Anthropic's and OpenAI's written answers                   | **Missing**    | Letters are ready: [provider-compliance.md](../docs/provider-compliance.md), section 4                        |
| A security review                                          | **Missing**    | Last verdict was NO-GO; none for `62e7cd6`, none for the server, app, mirror and phone pages built since      |
| `tests/runtime-integrity.test.ts`                          | **Done**       | Passed on a Mac (18) and in CI. In this container two failed: a dead process was counted as alive. Test fixed |
| Docs and public page say what is true                      | **Partly**     | Corrected on this branch. Left: the download button, until the release is published                           |
| A licence                                                  | **Missing**    | The repository is public and has none                                                                         |

## Assumptions

- Certain clashes may one day pause an AI, possible ones never.
- Lock files are not reported; two versions of one package in `package.json` are.
- The consent text for Claude and Codex said "only in a scratch directory", which is not so for repositories. It is
  corrected, and by the rule in `consent.ts` everybody is asked once more after the update.

## Out of scope

Price and buyers, other people's machines, overlaps between two repositories, running the tests on both changes together.
