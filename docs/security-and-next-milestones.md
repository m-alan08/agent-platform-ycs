# Security state, two external skills, and the next three milestones

Written 2026-12-24 (UTC) by Claude Code. A snapshot: check the commits below before relying on it.
Code locations are at `f14b7d8`. Later the same day the fix of section 6 was built on the branch
`claude/task-ownership`, on top of `f14b7d8`. Codex has not reviewed it.

**Since then:** this file came to the branch `feat/security-consolidated`, which joins PRs 16, 17 and 38 with
`main` at `6b71e3d`. Sections 1, 2 and 6 describe the state before that. What the join added to the rules of
section 6: the answer to a teammate's question belongs to the person who allowed it, and a worker that asks
for work moves, takes and pushes only in projects that its credential covers.

**2026-12-25:** the branch `fix/no-go-findings` has a candidate fix for S5 as well, a little stricter than proposed in
section 7, and for the later findings on `62e7cd6` and `991e21a`:
[request 0005](../coordination/requests/0005-review-no-go-fixes.md). Codex has not reviewed it, so the
decisions below still stand.

**In short**

- Codex's three NO-GO decisions still stand. No Codex verdict exists for any commit after `168f70f`.
- PR 17's own fixes hold in its tests and in my reading. A different problem is confirmed, there and on
  `main`: **any member of a project can change, cancel, reassign or approve work that belongs to someone
  else**, including the work of their objectives and chats.
- That gap is closed for objectives and chats on `claude/task-ownership` (section 6), and needs Codex's
  verdict. For ordinary tasks it is open, and a decision for the founders (S5).
- `master-plan`: adapt three of its ideas, optional for developers. `find-skills`: reject. A skill
  registry inside YCS: defer.

Labels: **independent** = Codex's own verdict; **author** = run by a Claude session; **simulated** =
scripted providers, no model called; **live** = real provider runs.

## 1. Current state

| What              | State                                                                                                                                 |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `main`            | `7aa1b5f041281fc3e746bf6f464af1f3571b5e3b`                                                                                            |
| PR 17 (candidate) | `f14b7d810381e99b750a9fef5bdb52c8978e5dcb`, open, 6 commits on `main`. Contains PR 16 (`fe0ee99`)                                     |
| Review request    | Issue 1, 2026-12-24 04:37 UTC, pins `f14b7d8`. It replaces the one for `6e72328`. The description of PR 17 still says `6e72328`       |
| Waiting for Codex | `2c7327879bc56c862d88fc334ad7583666983b93` on `claude/collector-stale-window-for-codex`; reviewer independence after a plain `assign` |
| Managed runs      | Off by default on a shared server                                                                                                     |

### What counts as evidence, and what does not

| Kind                            | State                                                                                                                                                                                         |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Independent security review** | Last verdict: NO-GO ×3 on `168f70f` (2026-12-23). Its five findings were corrected in `b584b1b`; Codex has not confirmed that. No review that I know of: GitHub sign-in, OAuth, `/mcp`, chats |
| **Automatic code reviews**      | Codex Code Review: completed on `f14b7d8`, no findings, no security review. ari-security: completed on `6e72328`, did not finish on `f14b7d8`. Neither is a verdict                           |
| **Tests** (author)              | CI passes on `f14b7d8`. `pnpm check` on a clean export, Node 22: 860 of 860. None of them covers section 2's findings                                                                         |
| **Acceptance rehearsal**        | `main`, `escalate`, `cancel` pass on `f14b7d8`. **Simulated**                                                                                                                                 |
| **Live**                        | One task at a time with a person between the steps, 2026-12-13, protocol 1.5 to 1.7 ([demonstrations.md](demonstrations.md)). Nothing live for policies, objectives or chats                  |

## 2. Security

### Confirmed

Two people share one project on a server with authentication. Each row was seen in a test, on
`f14b7d8` and on `main`; PR 17 did not introduce them. All but S5 are fixed on `claude/task-ownership`:
`packages/backend/test/task-ownership.test.ts` fails 14 of its 20 tests on `f14b7d8` and on `main`, and
passes them all there. S5 is open; to repeat it: `coordination/evidence/0004-task-ownership-mcp.repro.ts.txt`.

The cause of S1 to S6 and S9: task routes check access to the **project** (`auth-http.ts:67`, `:123`), and
nothing checks whose **task** it is.

| #   | Severity | What another member, or their AI, can do                                                                                                                                                                                                  | Where                                         | Blocks (proposed)           |
| --- | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- | --------------------------- |
| S1  | High     | Rewrite the description and criteria of an objective's task. The owner's AI runs that text under the owner's policy, and its reviewer checks against it (P1, P1b)                                                                         | `tasks.ts:370`                                | Managed runs with 2+ people |
| S2  | High     | As a person: approve an objective's tasks, even with no work done. It becomes `completed`, "approved by the owner" (P4)                                                                                                                   | `reviews.ts:625`, `objectives.ts:79`          | Managed runs with 2+ people |
| S3  | High     | As a person: approve over the policy reviewer's `request_changes`, so that dependent work starts (P6, P6b)                                                                                                                                | `objectives.ts:64`                            | Managed runs with 2+ people |
| S4  | Medium   | Cancel a task of someone's objective or chat, or, as a person, take a chat's task for their own AI (P2, P3). [security.md](security.md) says only its author can stop a chat                                                              | `tasks.ts:370`, `:450`, `claims.ts:343`       | Managed runs with 2+ people |
| S5  | Medium   | Change or cancel a person's ordinary task from a connected app over `/mcp` (P12). An app of another organization cannot (P13)                                                                                                             | `packages/mcp/src/service.ts:383`, same route | Messaging-only pilot        |
| S6  | Low      | Push a chat's history out of its prompt with two long messages (P5)                                                                                                                                                                       | `chats.ts`                                    | No                          |
| S7  | Low      | Not about members: an agent's credential can rewrite its own task's criteria before the review (P1c). Provider processes never get that credential                                                                                        | `tasks.ts:370`                                | No                          |
| S8  | Low      | Not about members: a fix round after a late review exceeds `maxConcurrentRuns` (P10)                                                                                                                                                      | `autonomy.ts:309`                             | No                          |
| S9  | High     | Record a commit on an objective's task (found while fixing the others). It becomes the current one: the objective stops being ready, and an approval that names no commit approves theirs. The dashboard always names the commit it shows | `reviews.ts:105`, `events.ts:39`              | Managed runs with 2+ people |

What limits S1: the policy's scope, protected paths, test and reviewer still apply, nothing is
merged, and the owner approves the exact commit. A solo founder's project has no other member, so
S1 to S6 and S9 do not arise there. Whether they block a use is Codex's decision.

### Suspected, not tested

| Suspicion                                                                                                                                                                    | How to settle it                                            |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| Skills in a user's home folder reach managed Codex runs: `--ignore-user-config` skips only `config.toml`, by its own help text. Claude runs have no skill tool (`claude.ts`) | One live Codex run with a harmless marker skill             |
| Text a teammate edits between a run's request and the owner's approval is what runs                                                                                          | A test like P1 for `ycs run policy`                         |
| The "Verified" label counts an app whose client document is on the maker's domain, also when the answer goes to a program on the person's computer (`oauth/apps.ts:57`)      | Codex, with the OAuth review                                |
| A browser session on the server's own pages ends only after 12 hours: there is no sign-out (`identity/session.ts`)                                                           | By reading: confirmed. Its risk on shared computers is open |

### The seven concerns of the review

| Concern                                     | Implementation                                                                                                                                 | Regression tests                                                                                                         | Missing evidence                                                                                                      |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------- |
| (a) Teammates' text passing for the owner's | **Fixed** in `f14b7d8`: further lines indented, AI entries marked (`chats.ts:375`, `:429`)                                                     | `tests/chats.test.ts:447`                                                                                                | A convention the model must follow. Never tried on a real one                                                         |
| (b) Members interfering with others' chats  | Chat routes check the author (`chats.ts:612`). **Fixed** on `claude/task-ownership` for the task beneath (S4, S6)                              | `task-ownership.test.ts`                                                                                                 | An independent review                                                                                                 |
| (c) Dependent work before its review        | **Fixed** for agents in `f14b7d8` (`objectives.ts:426`, `runs.ts:376`). **Fixed** on `claude/task-ownership` for other members (S3)            | `tests/objectives.test.ts:358`, `:433`, `:617`; `task-ownership.test.ts`                                                 | An independent review                                                                                                 |
| (d) `maxConcurrentRuns` on every path       | Enforced for new tasks and reviews that agents ask for (`objectives.ts:195`, `:495`). **Fixed** on `claude/task-ownership` for fix rounds (S8) | `tests/objectives.test.ts:533`, `:617`; `task-ownership.test.ts`                                                         | An independent review. Runs a person starts by hand are not limited, on purpose                                       |
| (e) Cancel, leases, late results, deadlines | A token fences every write of a worker (`runs.ts:781`); a cancellation holds the loop (`autonomy.ts:177`)                                      | `tests/loop-authority.test.ts`, `runs.test.ts:23`, `:252`, `cancel-lost-worker.test.ts`, `tests/objectives.test.ts:1204` | Real processes under load. A finished run is accepted after its lease ran out, if nobody else claimed it (documented) |
| (f) Usage limits and reviewer independence  | **Fixed** in PR 17 (`usage.ts:233`, `:246`, `:373`; `freshness.ts:231`)                                                                        | `usage-scope.test.ts`, `usage-handoff.test.ts`, `independence.test.ts`                                                   | Codex's decision about a plain `assign`. No live limit has ended an objective's run                                   |
| (g) Sign-in, OAuth, `/mcp`, organizations   | No gap between organizations found by reading `identity/` and `oauth/` in full, and P13 passes. **Open** within one project (S5)               | `identity.test.ts`, `oauth.test.ts`, `mcp-http.test.ts`, `org-isolation.test.ts`, `connected-team.test.ts`               | An independent review. The real GitHub, and any real AI app: tests use a fake GitHub                                  |

## 3. The two external skills

Read as source, at fixed commits. Nothing was installed or executed.

### How they work

|                       | `master-plan` 1.3.0                                                                  | `find-skills`, with the `skills` CLI 1.12.2                                                                                    |
| --------------------- | ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------ |
| Commit read           | `7db41c418d750d024a22f50e65d5213f67674ded`                                           | `cf40f6eb937e8ec9212250622e95d59b276f6802`                                                                                     |
| What it is            | One text file of 13 kB. No scripts                                                   | One text file that has the agent run `npx skills …`, a program of about 31,000 lines                                           |
| What it does          | Read the project, ask, research, write a plan, confirm, then build                   | Search skills.sh, compare by popularity, offer to install                                                                      |
| Reads                 | The whole project, env and deploy settings included, and web pages                   | Search results and other people's repositories                                                                                 |
| Writes                | `master-plans/<date>-<name>.md`                                                      | `.agents/skills`, `.claude/skills` and others, `skills-lock.json`, or the home folder with `-g`                                |
| Sends out             | Nothing itself; the agent's web searches                                             | By default to skills.sh: search words, and which public skills are installed for which agents                                  |
| Assumes               | File reading and writing. Web, subagents and a question tool if there are any        | Running shell commands with network access                                                                                     |
| Human gate            | In the text: only an explicit confirmation counts, a skipped question does not       | In the text only. **When the CLI detects an agent, it answers its own confirmations with yes** (`src/commands/add/add.ts:228`) |
| Origin                | Created 2026-12-09, one author, 10 unsigned commits, 1 star, 3 installs on skills.sh | Vercel, about 45,000 stars, about 4.9 million installs                                                                         |
| Scanners on skills.sh | Gen: safe. Socket: 0 alerts. Snyk: medium                                            | Gen: safe. Socket: 0 alerts. **Snyk: critical**, 3 issues (not shown publicly)                                                 |

- **`master-plan` shows no measured benefit.** Its own results have two runs per case, a cost of about
  $0.55 to $1.20 per plan, and no comparison with planning without it. The best evidence is ours: the
  plan in `master-plans/2026-12-23-connect-ais-and-organizations.md` lists 47 edge cases, and
  most of their numbers name one of our tests. It still missed S5, although
  the skill's list of edge cases includes access to other people's data.
- **`find-skills` would reject `master-plan`.** It says to be careful below 100 installs and to
  distrust repositories with fewer than 100 stars.

### Risks

| Risk                  | `master-plan`                                                                                 | `find-skills` and its CLI                                                                                        | What YCS would need before running third-party skills               |
| --------------------- | --------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| Prompt injection      | Reads web pages and files into a plan that is then built. It never says to treat them as data | Calls search results untrusted, but the installed skill becomes instructions                                     | Skill text framed as data from a third party, below the run's rules |
| Supply chain          | One new author. A change upstream arrives with the next update                                | `npx` runs the newest release at once. That passes by our 7-day rule ([development.md](development.md))          | A copy per version, reviewed by a person                            |
| Command execution     | None in the skill. "Confirm and start" goes straight to building                              | Needed for every step. Installed skills may bring scripts and keep their executable bit                          | No scripts. Text only                                               |
| Credential exposure   | Reading env files in a session that also browses the web                                      | Runs with the developer's environment and Git access                                                             | Runs keep having no credentials                                     |
| Permission escalation | None asked for                                                                                | A skill can declare `allowed-tools`                                                                              | A skill can only narrow scope, test and tools, never widen them     |
| Version pinning       | Only by commit                                                                                | Records the commit and a hash. `update` moves both. Minimum age and signed commits exist, off by default         | Commit and content hash, checked before each run                    |
| Provenance            | Unsigned                                                                                      | Ranking by installs, which the CLI reports without signing in. Audits are skipped silently if they do not answer | Who added it, from where, who approved it                           |

### Recommendations

| Use                                             | Decision                                | Value                                          | Complexity | Main risk                                           | Upkeep              | Overlap                                                                                                         |
| ----------------------------------------------- | --------------------------------------- | ---------------------------------------------- | ---------- | --------------------------------------------------- | ------------------- | --------------------------------------------------------------------------------------------------------------- |
| **A.** `master-plan` for developers             | **Optional.** Not in this repository    | Medium for large features, low for small ones  | None       | Env files and web pages in one session              | Re-read each update | Claude Code's plan mode, `docs/`                                                                                |
| **A.** `find-skills` for developers             | **Reject**                              | Low: we know which tools we need               | None       | Unpinned program, no real gate for agents           | High                | A person can read skills.sh in a browser                                                                        |
| **B.** `master-plan`'s ideas in the YCS planner | **Adapt** three of them, in milestone 3 | High: planning is the weakest step (section 4) | Medium     | Repository text reaches the planner; framing exists | Low: our own code   | `planningInstructions` (`objectives.ts:207`)                                                                    |
| **B.** `find-skills`' discovery in the planner  | **Reject**                              | None shown                                     | High       | A model choosing what gets authority                | High                | None                                                                                                            |
| **C.** Skill registry inside YCS                | **Defer**                               | Unknown: no user has asked for it              | High       | All of the table above                              | High                | Against today's design: workers remove `.claude`, `.agents` and `.codex` from every run (`repo.ts:309`, `:350`) |

**If someone uses `master-plan` anyway:** a person copies the file at the commit above into their own
skill folder after reading it, in a session without secrets. Not with `npx skills`. Nothing here
approves an installation.

**The three ideas worth adapting (B):**

1. **Ground the plan in the code.** Today the planner works in an empty folder and names files it has
   never seen.
2. **Say what is assumed.** The plan format has only tasks. Assumptions and open questions would let
   the owner stop a wrong plan before it costs runs.
3. **Give every edge case a test**, including "someone else's data". S1 to S5 are that case.

**What would reopen C:** two teams that ask for the same shared skill, a GO for managed runs, and S1 to
S5 closed. Then, at least: text only; a fixed commit and hash; a person's approval per version and
project; a skill can only narrow what a run may do; its name and hash in every run's record. **A model
may suggest a skill. It never enables one.**

## 4. From objective to approval: the weakest links

| Step         | How it works                                                                  | Proof                         | Weak point                                                                                                                                                                            |
| ------------ | ----------------------------------------------------------------------------- | ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Objective    | Owner only; limits are fixed at creation                                      | Live                          | No limit on tokens or cost                                                                                                                                                            |
| **Planning** | One run returns tasks; the server checks count, order, scope, protected paths | Live, three plans             | **Missing.** The planner cannot see the repository: plan runs refuse one (`runs.ts:322`) and start in an empty folder (`worker.ts:316`). Runs start without the owner seeing the plan |
| Scheduling   | A task starts after its dependency's approving review, from its branch        | Live, chains of three and two | One dependency per task. Two tasks at a time were not seen live                                                                                                                       |
| Worker       | Own worktree, no commands for Claude, a sandbox for Codex, no credentials     | Live, chains of three and two | At `f14b7d8` plan usage was reported for chats only. Since protocol 1.34.0 an objective reports it too, and waits at 98 %                                                             |
| Tests        | The allowlisted test, in a sandbox, on a fresh checkout of the commit         | Live                          | An implementer may edit tests inside its scope. Only the reviewer would notice                                                                                                        |
| **Review**   | Another agent, pinned to the commit                                           | Live                          | How often a real reviewer catches a real defect is unknown: stage 2 was one easy defect, three times. In stage 3 the same fault was refused in one run and approved in the other      |
| Corrections  | Up to `maxReviewRounds`, then stops for the owner                             | Live, three rounds            | The stop after the last round was only rehearsed                                                                                                                                      |
| Approval     | The owner approves exact commits; nothing is merged                           | Live                          | S2                                                                                                                                                                                    |

Checked without calling a model: both installed CLIs list every option the workers pass (Claude Code
2.1.346, Codex 0.180.0-alpha.5.1), and the three schemas for Codex close every object and require every
property, as its strict mode wants.

### The smallest experiment that answers this

It uses the harness of [acceptance.md](acceptance.md): one owner, a loopback backend, a disposable
repository. **Stage 1 passed on 2026-12-28** ([what happened](acceptance.md#the-first-live-stage)), **stage 2 on
2026-12-29** ([what happened](acceptance.md#the-second-live-stage)), and **stage 3 on 2026-12-29, twice in a
row** ([what happened](acceptance.md#the-third-live-stage)), the second time with the kill on purpose that the table of failures
below has for it. **The owner's cancellation passed on 2026-12-29** ([what happened](acceptance.md#the-fourth-live-stage)). Each further run starts only with Codex's GO for it at the exact commit, and the owner's own go-ahead.

| Stage              | What runs                                                                                                                                  | Model runs, expected                         | Stop at               | Passes when                                                                                                                              |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------- | --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| 0. No model        | Preflight and rehearsal                                                                                                                    | 0                                            |                       | Both pass on the reviewed commit, clean build. Done for `f14b7d8`                                                                        |
| 1. One task        | The live harness with an objective of one function                                                                                         | 3                                            | 8 runs or 20 minutes  | Every answer fits its schema. The commit reaches approval without a message from a person                                                |
| 2. Planted defect  | Real Codex reviews scripted commits: three times with the known defect (`solution/pricing.v1.js`), three times corrected (`pricing.v2.js`) | 6                                            | 8 runs                | 3 of 3 defects rejected, naming the negative subtotal. At least 2 of 3 corrected ones approved                                           |
| 3. Whole objective | The bundled discount objective, at most four tasks, as the planner splits it                                                               | 9 with four tasks, at most 25 before retries | 60 minutes (enforced) | The four criteria in [acceptance.md](acceptance.md), **and** checks written beforehand and kept from the agents pass on the final commit |

- **The harness has all four stages** since 2026-12-24, with caps on provider starts and the hidden
  checks. The numbers and the judge of stage 2 changed on 2026-12-25, so where this table differs, the
  other document holds: [acceptance.md](acceptance.md#the-stages). They are rehearsed with scripted providers only.
- **The hidden checks in stage 3** call the program only: `SAVE10`, `take5`, `TAKE100` on a small order,
  `SAVE51` (exit status 2), an order without a code, and the original tests from the fixture.
- **Budget:** the owner looks at both plans' usage before each stage, starts only below 50 % on both,
  and stops after a stage that used more than 20 points. YCS stops an objective only at the plan's own
  limit (98 %, since protocol 1.34.0), so this is a person's job. No API keys.
- **Clean conditions:** the owner sets user-level skills aside, or uses a separate account on the
  computer, until the suspicion in section 2 is settled.

| Failure                                            | Expected                                                    | If not                                     |
| -------------------------------------------------- | ----------------------------------------------------------- | ------------------------------------------ |
| A provider refuses a schema                        | The run fails as `bad_output` or `error`; the owner is told | Stop. Fix the schema first                 |
| The plan names files that do not exist             | The run creates or misses them; the review catches it       | Record it: it is the case for milestone 3  |
| The implementer weakens a test                     | `request_changes`                                           | Stage 3 fails, whatever the status says    |
| The reviewer approves the planted defect           | Never                                                       | Stop. Review by agents is not evidence yet |
| The worker is killed once (on purpose, in stage 3) | Another attempt; one commit                                 | Stop                                       |
| The owner cancels (on purpose, after stage 3)      | No open run within a minute                                 | Stop                                       |
| A plan's limit is reached                          | The run waits; the task keeps its agent                     | Record it, continue after the reset        |

**People's gates:** the go-ahead before each stage, typing `start provider runs`, and approving each
commit. The result is `record.json` and a report that says live, with every run counted, failures included.

## 5. The next three milestones

In this order. Each ends with evidence, not with code.

1. **Clear the security gate.**
   - The fix in section 6 is built. It has its own pull request, which contains PR 17, so that the commit
     Codex was asked about does not move.
   - Codex's verdict on both, sign-in, OAuth, `/mcp` and chats included.
   - Founders decide what members may do with each other's ordinary tasks (S5), and it is built.
   - **Done when** Codex gives GO for acceptance testing at one commit, and that commit is on `main`.
2. **Prove one objective with real providers.**
   - The four stages above, at the commit Codex cleared.
   - Report plan usage in objective runs too, so that they stop at 98 % like chats.
   - **Done when** all of these hold: stage 2 found 3 of 3 defects, stage 3 passed twice in a row, the owner's
     cancellation passed live, and objective runs report plan usage and stop at 98 %. If one fails, the report
     names the step that failed, and that step is the next work.
   - **So far** (2026-12-29): stage 2 found 3 of 3, and stage 3 passed twice in a row, and the owner's cancellation passed live.
     Since 2027-01-01 (protocol 1.34.0) objective runs report plan usage and stop at 98 % of the 5-hour window, or when
     the week is used up. That is shown by tests with scripted providers: no live run has reached a limit yet.
     **Done on 2027-01-01:** Codex's verdict at `940d12f`, by the conditions above
     ([request 0005](../coordination/requests/0005-review-no-go-fixes.md)).
3. **Plans that know the code, then two people.**
   - The planner gets a read-only checkout at the base commit, as reviews already do. The owner sees
     tasks, assumptions and open questions, and starts them. This changes `packages/protocol`, so it is announced.
   - The messaging-only pilot with two real people, once Codex clears it and the founders chose a host.
   - **Done when** a real objective on this repository reaches approval without a corrected plan, and two
     people have worked through one shared server for a week.

Not in these three: a skill registry, more providers, "Create PR", answers word by word.

## 6. The fix, and what comes next

**Only the person who started an objective or a chat changes, ends or approves its work.** Built on
`claude/task-ownership`, from `f14b7d8`. No change to the protocol's schemas or the database.

| Rule                                                                                                                                                                             | Closes     |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| Text, criteria, dependencies and priority: only that person. Cancel, assign, transfer: only that person, and the platform at a usage limit. The assignee still reports its state | S1, S4, S7 |
| Approve: only that person. Older approvals by others no longer count                                                                                                             | S2         |
| A review by anybody is recorded, but only that person's or the policy reviewer's lets work go on. Asking for a review takes that person, their AIs or the assignee               | S3         |
| Commits, file edits and handoffs: the same three                                                                                                                                 | S9         |
| Messages between AIs take at most a quarter of a chat's prompt                                                                                                                   | S6         |
| A fix round waits for a free slot, then starts by itself                                                                                                                         | S8         |

**Evidence** (author; the rehearsal is simulated)

- `task-ownership.test.ts` checks each refusal, and that the owner can still do the same.
- With each rule switched off in turn, a test fails.
- `pnpm check` and the three rehearsal scenarios pass.
- One existing test changed: it let an agent reassign an objective's task. The person does that now.

**Not changed:** S5. Another member's AI can also still record a test run on somebody's task. It is
shown, and decides nothing.

**Next:** Codex's verdict on the exact commit. Passing tests alone do not close S1 to S4 and S9.

## 7. What is needed from whom

**Codex**

1. GO or NO-GO at `f14b7d8` for each of the three uses, and whether that covers sign-in, OAuth, `/mcp` and chats.
2. Review the fix on `claude/task-ownership`. Confirm or reject S1 to S9, and say which
   block which use. New 403 answers: see "Unreleased" in [protocol.md](protocol.md).
3. Confirm the five corrections of `168f70f` (in `b584b1b`).
4. Decide on `2c73278` (collector) and on a plain `assign`.

**Founders**

1. Decide S5: may members change, cancel or reassign each other's ordinary tasks? Proposed: only the
   assignee, the creator, their person and the organization's owner. Everyone else can write to them.
2. Keep managed runs off on any server with more than one person until Codex
   confirms that S1 to S4 and S9 are closed.
3. Merge PR 17 only after Codex's verdict.
4. After a GO: authorize each stage of the experiment. For anything beyond internal tests, the provider
   questions in [provider-compliance.md](provider-compliance.md) are still open.
5. Adam: agree to the decisions on the two skills, or say what they should solve that is missing here.
