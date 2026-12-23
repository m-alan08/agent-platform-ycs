# Stabilization log and merge plan

Branch `integration/stabilize`, from `feat/autonomy-hardening` (`0eb7799`). Started 2026-12-22,
updated 2026-12-23. Open as a pull request into `main`; not merged.

Labels: **independent** = checked by Codex in its own checkout, reported on the coordination issue;
**author** = run by Claude Code, which wrote most of the code; **simulated** = scripted
providers, no model called; **live** = real provider runs. There are no live results in this log.

## State

| Question                                | Answer                                                                                                         |
| --------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Every local and remote branch included? | Yes, at `d512b3b`, with history preserved (merge commits, no rewrites)                                         |
| Protocol                                | 1.9.4 (two additive fields; changelog in [protocol.md](protocol.md))                                           |
| Codex's verdict                         | **NO-GO** at `168f70f` for all three uses; its five findings are fixed in `b584b1b`, not yet reviewed by Codex |
| Live provider run                       | Not started                                                                                                    |

## Changes

| Commit               | Change                                                                                                                                                                                                                                                                                                                       | Proof                                                                                                                                                                                                                                                                                   |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `e185e9e`, `c10a20f` | **Approval freshness (request 0003).** Evidence is ordered by the server's receipt, never the client's `occurredAt`, also when the server clock steps back.                                                                                                                                                                  | **Independent:** Codex ran 19 of 19 at `affdf4d`; 6 fail at the parent `e185e9e`                                                                                                                                                                                                        |
| `295099d`            | A failed login no longer writes the trust list. Tests cannot touch real user files; a guard fails the run if one does.                                                                                                                                                                                                       | Author: the guard was triggered on purpose                                                                                                                                                                                                                                              |
| `5b3e1ee`            | Project isolation applies before writes, claims, deliveries and list limits, not only to responses.                                                                                                                                                                                                                          | Author: 7 tests, all failing without the fix                                                                                                                                                                                                                                            |
| `ee199c1`            | Managed-run tests speak only for the tested commit; timeouts, cancellation and leftover processes are handled; replays name the real provider.                                                                                                                                                                               | Author: 9 tests, all failing without the fix; 1 more added                                                                                                                                                                                                                              |
| `2e06960`            | CLI, onboarding, dashboard and metrics findings; a credential command for adopted members; acceptance preflight and run record.                                                                                                                                                                                              | Author: 7 tests, all failing without the fixes. The dashboard changes have no test of their own                                                                                                                                                                                         |
| `d512b3b`            | **Restore (Codex, High).** The intent file is published whole, by rename. **Plan schema (Codex, Medium)** and **Node 24 reporter (Codex, Low)** fixed.                                                                                                                                                                       | Author: tests for a kill at each point of the write; 450 real kills in 3 runs, no lost or corrupt database. Node 24 itself was not run                                                                                                                                                  |
| `5993385`            | **File identity (found by Linux CI).** Linux reuses a deleted file's inode number, so a replaced lock or restore file could pass for the original. Locks now carry a random token; restore files are also matched by creation time.                                                                                          | CI: 3 failures at `8807f6c`, none after. Author: 2 tests that force the reuse on any system fail without the fix                                                                                                                                                                        |
| `c4ad0ac`            | **Codex's automatic PR review (2 P1, 4 P2):** policy bound to its project, pinned reviews for objectives, lease confirmed before a commit, task cancellation ends runs, objective paths guarded, no branch across repositories. Also: a stop during a claim was lost, and a run an agent requested itself failed at the end. | Author: 11 test cases, all failing without the fixes. One old test let a worker commit during an endless outage; it is now two: an outage that ends succeeds, one that lasts commits nothing                                                                                            |
| `539c8ab`            | **Codex's second automatic review (2 P2):** a review run that fails for good blocks the task and tells the owner; browsers may use `PUT` to set a policy.                                                                                                                                                                    | Author: 3 tests failing without the fixes, 2 that guard against stopping too often                                                                                                                                                                                                      |
| `82ecd40`            | **Test evidence (found by another Claude session's review of `539c8ab`).** Tests ran in the agent's worktree, so ignored files or a nested repository could make a commit pass that fails when checked out. They now run in a fresh checkout of the commit.                                                                  | Author: 2 tests, both failing without the fix                                                                                                                                                                                                                                           |
| `ced9c08`            | An unauthenticated `GET //` ended the backend.                                                                                                                                                                                                                                                                               | Author: 3 tests failing without the fix; a real process                                                                                                                                                                                                                                 |
| `2869f22`…`168f70f`  | **Pull request 5:** stale reviews, private-key redaction, prompt framing, CLI and dashboard resilience.                                                                                                                                                                                                                      | Author, reviewed by a second Claude session. **Independent:** Codex ran 11 focused suites at `168f70f`                                                                                                                                                                                  |
| `b584b1b`            | **Codex's NO-GO on `168f70f` (2 High, 3 Medium):** a cancelled run stays cancelled until the owner decides; provider schemas are generated from the protocol; only the policy's own test counts; blocked or declined work is not reviewed; reviewers get the task description.                                               | Author: `tests/loop-authority.test.ts`, `packages/client/test/provider-schema.test.ts`, 3 cases in `tests/objectives.test.ts`, 1 in `cancel-lost-worker.test.ts`; they fail on `168f70f`. One assertion of `tests/stale-review.test.ts` demanded the refused behaviour and was reversed |
| `2abf402`            | **Codex's automatic review of `b584b1b` (2 P2):** an objective reopens when changes are requested late; a comment does not hide a decision.                                                                                                                                                                                  | Author: 5 tests failing without the fix                                                                                                                                                                                                                                                 |
| `e2b9fa4`            | **A second Claude session's audit of `2abf402` (High, Medium, Low):** self-approval by naming another implementer; members locking out a project's owner; agents renaming their developer.                                                                                                                                   | Author: that session, 8 tests failing without the fix. Reviewed by this one, which reproduced the High                                                                                                                                                                                  |
| after `e2b9fa4`      | **Review of `e2b9fa4` (High, Medium, Low):** only the policy's reviewer or a person approves an objective's work; a step that cannot be requested stops for the owner; authorship is not decided by a short sha.                                                                                                             | Author: 6 tests failing without the fix                                                                                                                                                                                                                                                 |
| 9 merges             | `feat/adam-onboarding`, `fix/restore-wal-safety`, the 1.9.3 stack, `feat/agent-integrations`, two docs branches, the coordination folder and the fixes above                                                                                                                                                                 | `fix/backup-verify`, `feat/pilot` and `feat/autonomy` were already contained                                                                                                                                                                                                            |

## Checks on `d512b3b` (author)

| Check                                                | Result                                                 |
| ---------------------------------------------------- | ------------------------------------------------------ |
| `pnpm check`                                         | exit 0; 41 files, 372 of 372 tests                     |
| `pnpm acceptance:rehearse`                           | main, escalate, cancel: PASS. **Simulated**            |
| `pnpm smoke --shared`                                | exit 0, loopback. **Simulated** participants           |
| `scripts/pilot-rehearsal.sh d512b3b`                 | 58 of 58, loopback. **Simulated** participants         |
| `scripts/restore-kill-rehearsal.mts 150 60`, 3 times | PASS; 107 of 450 were killed mid-swap and recovered    |
| `pnpm test:e2e`, `pnpm test:e2e:runs` (Chrome, demo) | 9 pages and all run controls pass                      |
| `pnpm check:deps`                                    | No known vulnerabilities; release-age policy satisfied |

An earlier full check failed 3 timing-sensitive tests on a loaded machine; their time limits are
now realistic. Two others exited 1 because the user-state guard saw `~/.codex/config.toml` change.
The Codex app's helpers started in the same second, so the tests are not the likely cause. Expect
this while that app is in use.

## Checks on `539c8ab` (author)

Run in a fresh clone on macOS, Node 22. The other checks above were not repeated on this commit.

| Check                      | Result                                      |
| -------------------------- | ------------------------------------------- |
| `pnpm check`               | exit 0; 41 files, 390 of 390 tests          |
| `pnpm acceptance:rehearse` | main, escalate, cancel: PASS. **Simulated** |

## Autonomous engineering readiness

| Capability                                         | Evidence                                                                                                                                                           | Level     |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------- |
| Decomposition: limits, scopes, protected paths     | `tests/objectives.test.ts`; a violating plan stops the objective                                                                                                   | Simulated |
| Dependencies: a task starts from the reviewed base | `tests/objectives.test.ts`; rehearsal `main` (4 dependent tasks)                                                                                                   | Simulated |
| Implement, test, review, correct                   | `tests/autonomy.test.ts`; rehearsal `main` (one real defect, one fix round)                                                                                        | Simulated |
| Evidence integrity                                 | `evidence`, `runtime-integrity` and `approval-timestamps` tests. The server cannot see the repository, so a compromised worker could still report a consistent lie | Tested    |
| Crash recovery (worker, backend, restore)          | `tests/runtime-crash.test.ts` (real processes killed); rehearsal `main`                                                                                            | Tested    |
| Escalation and cancellation                        | Rehearsals `escalate` and `cancel`                                                                                                                                 | Simulated |

Limits to know before the experiment:

- A task may depend on one earlier task. Tasks that do not depend on each other end on separate
  branches, each reviewed and tested alone. **Nobody tests them combined**; that happens when a
  person merges. Prefer objectives that form one chain.
- Quality of a real planner, implementer and reviewer is unknown: only scripts have played them.

### What blocks the live experiment

1. **Independent review of this build.** Codex's NO-GO on `168f70f` stands until it clears a later commit.
   It also has to cover 1.9.0 objectives (`rvw_01M9S691NYDW8QVGBMEFD03FZQ`) and the 1.8.1 fix.
2. **Provider terms.** The founder approved internal tests on their own Claude login
   (2026-12-13). No such decision is recorded for unattended Codex runs. The questions to both
   providers are open ([provider-compliance.md](provider-compliance.md)).
3. **The owner's authorization**, typed at the terminal.

To repeat: Codex reported that `codex exec --output-schema` accepts the plan and review schemas, but
they are generated since, with path patterns that call has not seen.

Settled: both
CLIs are installed and offer the options the executors use. Claude's `--restricted` mode is
documented to confine file tools to the working directory; this was not tested.

### The experiment

[acceptance.md](acceptance.md) has the commands: write one objective file, run `preflight` (it calls
no model), then `live`. The preflight passes on this machine at `d512b3b`.

## Merge plan

1. Open one PR from `integration/stabilize` into `main`. It replaces PRs 2 and 3, whose commits it
   contains. Approved by the owner on 2026-12-23.
2. Codex reviews that exact head. Fixes go on the same branch, then the checks above run again.
3. CI passes on the PR.
4. The owner approves, and the PR is merged with a **merge commit** (not squashed or rebased), so
   the reviewed commits keep their ids. **Needs the owner's approval.**
5. Close PRs 2 and 3 as contained. Keep their branches until the owner agrees to delete them.
6. Upgrade the coordination backend separately: stop it, take and verify a backup, then start the
   merged build. It migrates the database from schema 4; older builds may not open it afterwards.
   **Needs the owner's approval.**

If something goes wrong after step 4, revert the merge commit. After step 6, restore the backup and
run the previous build.

## Decisions for the owner

1. After Codex's approval: merge into `main` (step 4) and upgrade the backend (step 6).
2. Whether unattended Codex runs on your own login are acceptable for an internal test.
3. After all of these: authorize the live experiment.
