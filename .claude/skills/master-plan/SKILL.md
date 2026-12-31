---
name: master-plan
description: "Researched, technically exact Master Plan the user confirms before any work starts. Use when the user invokes master-plan or asks for a master plan. Offer it in one line before building a new feature, app, project, idea, UI, page, or screen."
license: MIT
compatibility: "Any Agent Skills client. Best with web search, subagents, and a question tool; works without them."
---

The user's prompt is the **seed**. Grow it into the **Master Plan**: the prompt rewritten so that an agent reading only the plan builds the task right the first time.

- **Grounded**: every claim comes from the user's references, the inspected project, a cited primary source, or a decision the user made.
- **Complete, then compact**: everything the implementer needs, each thing stated once. Tables and IDs over prose.
- **Gated**: implementation starts only when the user says so.

Work the steps in order, in **batches**: every reply re-reads the whole conversation, so the reply count sets the cost and the wait. Send every tool call you can foresee together.

Where your agent lacks a tool, take the step's fallback.

## Effort

The user picks how hard to work on the plan: the **effort**. Settle it before step 1.

- **Named in the prompt** (`high: <seed>`, "effort low", "full throttle"): use it, say so in one line, and leave it out of the seed. The word has to be about the plan: "low-latency chat" and "high score table" name no effort.
- **Not named**: ask one question in the question format (step 3), header "Effort", with all four levels as options, Medium recommended. Where the tool caps options at 3, leave out Full Throttle and say in the question that it can be typed.
- **No way to get an answer**: Medium, recorded under Assumptions.

Medium runs the steps exactly as written. Low changes only this:

- **Research** (step 4): 1 batch at any tier, yourself. Mark what it leaves open `UNVERIFIED (low effort)`.
- **Grill** (steps 3, 5): one round in total, for the decisions that change what gets built. The rest go under Assumptions.
- **Draft** (step 6): Tier S sections plus Unverified. Edge cases only where data is lost, security breaks, or a requirement or existing user breaks. Stack Verdict: Fit and the strongest rival.

**High and Full Throttle** do more in most steps and write **session skills**, which the user keeps or removes at the end. Once the level is set, read `references/high-effort.md` in this skill's folder and apply it on top of the steps. If it is missing, say so and run Medium.

The tier measures the task; the effort is the user's choice and holds at any tier. Every level stays grounded, gated, and bound by each "Done when". A change mid-run applies from the current step on; raised after the draft, do what the new level adds to the earlier steps, then edit the plan.

## 1. Read the references

**References** are everything supplied beside the seed: images, files, links. Read each in full and number them R1, R2, ... Turn each into citable facts:

- **Images**: layout and hierarchy, every component, visible copy, colors (hex where readable), typography, spacing, icons, every state shown. Then list what it leaves out (hover, focus, loading, empty, error, other viewports) for the edge cases and the grill.
- **Files and links**: requirements, constraints, data shapes, decisions.

A reference named but not supplied ("like Linear's inbox") is researched in step 4. Report one you cannot open. A conflict with the seed, another reference, or the codebase becomes a grill question.

Done when every reference is cited by the facts it contributed or noted as not relevant, with the reason.

## 2. Inspect and size

If the working directory holds a project, read what bears on the seed, in one batch to list and one to read. Go far enough to name every file the plan will touch, including where new UI, strings, and tests go:

- Manifests and lockfiles for the real stack and versions; build, lint, CI, env, and deploy config.
- Entry points, layout, the code the seed touches, and its tests.
- `README`, agent instructions (`AGENTS.md`, `CLAUDE.md`, rules folders), ADRs, recent `git log`.
- Earlier plans in `master-plans/` (and a legacy root `MASTER-PLAN.md`) that touch the seed: build on their decisions or name the departure. A plan still marked DRAFT decided nothing.

Use read-only subagents, one per area, only when the relevant code will not fit in two batches.

Then pick the **tier**, the higher one when torn:

| Tier | The task | Research budget |
|---|---|---|
| S | Up to 3 files, no new dependency, no data-model change | 1 batch, yourself |
| M | A feature across modules, a data-model change, or one new dependency | 3 batches, yourself |
| L | A new project or platform, or several new dependencies | up to 3 subagents at once, each taking a group of related topics, 3 batches each |

The tier bounds breadth, never rigor: past the budget, keep going until the "Done when" holds (at Low, by marking). Re-tier when an answer changes the scope.

Done when every statement about the project cites a `path:line` or command output, you can name the conventions (style, patterns, tests) to follow, and the tier is set.

## 3. Grill: round 1

The user owns **decisions**; **facts** are yours to find. Every run grills at least one round, here or in step 5.

The decisions that need no research: scope, tier if it was close, target users, platforms, scale, budget, hosting, deadline, existing accounts, quality bar, conflicts between references.

- **Tier L**: ask the open ones now, so the answers shrink step 4. Where your agent has background subagents, first launch the research no answer can change.
- **Tiers S and M**: carry them into step 5 and ask everything together. Ask now only when an answer could make the research pointless.

### Question format

Ask through your **question tool**, the built-in one that shows clickable choices (`AskUserQuestion`, `request_user_input`, `ask_user`, ...). Only the main agent asks. Write every question so it works on any such tool:

- **Per call**: as many questions as the tool allows, 3 when unknown.
- **Question**: one self-contained sentence, at most 200 characters, ending in "?".
- **Header**: a unique label of at most 12 characters.
- **Options**: 2–3 mutually exclusive choices, single-select, labels of 1–5 words that make sense alone. Recommended first, its label ending in "(Recommended)". Add a one-sentence trade-off where the tool allows. The tool adds free-text entry itself.

**Fallback**: with no question tool, or when it errors or returns a skipped or canned answer ("user not available"), ask the round as numbered plain-text questions, each with a recommended answer that "yes" accepts. A skipped or canned answer is never consent: record that decision under Assumptions.

Done when each of these is answered, recorded under Assumptions, or carried to step 5.

## 4. Research

List the claims the plan will rest on: each technology, API, protocol, platform, and domain constraint in play, plus references named but not supplied. Settle each one:

- **Project facts** come from step 2; cite the `path:line`.
- **Primary sources** settle the rest: official docs, release notes, changelogs, specs, source code. Check versions as of today; model memory lags.
- **Field knowledge**: for every new or upgraded dependency, at least one search for known issues, regressions, limits, and migration notes.

Put the whole claim list into the first batch; later batches cover what it left open. Accept a snippet that answers the claim; when you open a page, ask for the passage that answers it, and open each page once. When only running code settles some claims, test them all in one script, in one of these batches. When a web tool fails or runs out of credits, switch to another. Without web access, mark each unchecked claim `UNVERIFIED (no web access)`.

**Subagent brief**: the claims to settle, what is known, the batch budget, and the reply format: one line per claim, `claim | source URL | gotcha`, at most 300 words. Use a faster model for them where your agent allows; judgment (grill, Stack Verdict, writing) stays with you.

Done when every claim carries a source link, a `path:line`, or an UNVERIFIED mark, and you have collected the gotchas that would bite this task.

## 5. Grill: remaining rounds

Ask what step 3 carried over and what research opened: stack choices, trade-offs, and edge-case behavior that is a product choice (what a sync conflict keeps, what happens at a quota). Work in **rounds**: each asks every decision whose prerequisites are settled, so a later round holds only what an earlier answer opened. When an answer opens a new claim, settle it in one batch. If no round has been asked and nothing is open, confirm the riskiest assumptions and the biggest stack choices.

Done when no decision is silently assumed: each is answered by the user, or listed under Assumptions with your recommended default.

## 6. Write the draft

After the last answer, sweep the edge cases (below) and settle any claim still open, then write the plan once, in one call, straight to `master-plans/YYYY-MM-DD-<slug>.md` in the project root (or working directory): today's date, a slug of 2–5 lowercase hyphenated words, `-2`, `-3` appended when taken. Leave existing plans as they are.

State each fact in the section that owns it and point to it by ID elsewhere. Drop a section that has no content for this task. **Tier S** uses only Objective, Context, Requirements, Edge Cases, Implementation Phases, Verification, and Assumptions, plus any other section that holds something the implementer would otherwise miss.

```markdown
> **DRAFT: not confirmed. Do not implement.**

# Master Plan: <name>

## Unverified
Each UNVERIFIED claim and what would verify it.
## Objective
What changes, for whom, the observable outcome that marks it done. Tier and effort.
## References
R1, R2, ...: what each contributed and where the plan uses it.
## Context
Current state (path:line), constraints, conventions to follow. Greenfield says so.
## Requirements
F1, F2, ... functional, each testable, citing its reference. N1, N2, ... non-functional (performance, security, accessibility, scale, offline, compliance), with numbers.
## Edge Cases
Table: ID (E1, ...) | requirements | case | expected behavior | test that proves it. A case shared by several requirements is one row. A requirement with none says "none" and why.
## Tech Stack
Table: layer | choice | pinned version | requirement it serves. Then the Stack Verdict.
## Architecture
Components, data model, data flow, interfaces and API contracts, state, error handling. A diagram where the shape is non-trivial.
## Implementation Phases
Ordered. Each: concrete steps, files touched, requirement IDs, a checkable completion criterion.
## Pitfalls
Gotchas for this stack and task, each with source and countermeasure.
## Verification
The commands to run, manual checks, and how each F and N is proven where no Edge Cases test covers it.
## Risks
Risk | likelihood | impact | mitigation.
## Out of Scope
## Assumptions
Every decision and behavior change the user did not confirm, with the default taken.
## Sources
S1, S2, ...: each link once; the plan cites [S1].
```

### Stack Verdict

Show with merciless accuracy that the stack fits this project best. Each choice that is new, changed, or a close call gets:

1. **Fit**: the requirements it satisfies, and how (feature, benchmark, ecosystem fact), with sources.
2. **Rivals**: the serious alternatives, each with its concrete disqualifier here. "More popular" is none; "no SSR streaming, which F4 needs" is.
3. **Cost**: its real weaknesses for this project and why they are acceptable.
4. **Existing stack**: the tool already in use is the baseline; a switch names the requirement it fails and the migration cost.

A tool the project keeps gets one line: its `path:line` and the requirements it serves. State a close call plainly, with the deciding factor. A justification that would hold for any project has failed: rewrite it until it names this project's requirements.

### Edge case sweep

Sweep every requirement against each class and record every case that applies. Where a case would break a requirement, change the design until it holds; only the user can accept the break. Each test names how it runs, including any helper it needs. Then walk the design through every row in the order the code will run: it must produce the expected behavior.

- **Input**: empty, missing, invalid, duplicate, malicious, boundary values (zero, one, max, over max), very long text.
- **First run and empty state**: no data, no account, nothing configured.
- **Existing users**: every setting, env var, and path the project documents, at a non-default value; every input accepted today. All keep working unless the user decided otherwise.
- **Time and order**: slow network, loading, timeouts, retries, double submit, out-of-order events, concurrent edits, timezones and DST.
- **Failure**: network down, server error, third-party outage, partial failure, offline, quota or rate limit reached.
- **Access**: signed out, session expired, insufficient permissions, another user's data.
- **Presentation**: every viewport and orientation, long or translated text, RTL, keyboard and screen reader, reduced motion, dark mode.
- **Data lifecycle**: damaged or hand-edited data, existing data under a new schema, leftovers and backups from an earlier run, deletion, very large datasets, import and export.

Done when every section is filled, every reference is cited or noted, every requirement has its edge cases or an explicit "none", every phase has a completion criterion, every stack choice survives its Stack Verdict, and, at High and Full Throttle, the review is done.

## 7. Confirm

Reply with the **summary**: file path, objective, tier, effort, what the review changed and the session skills (if any), one line per stack choice with its deciding factor, phase names, counts of requirements and edge cases, then Unverified and Assumptions in full. Then ask one question in the question format, with these options:

- "Confirm and start": build it now, here. Recommended for tiers S and M.
- "Confirm only": keep the plan for later. Recommended for tier L.
- "Request changes".

For tier L, also give the line that starts a fresh session, `Implement <plan path>, phase 1`.

On a change, edit the affected sections in the file, reply with what changed, and ask again. Print the whole plan only on request.

Only an explicit confirmation counts. On it, remove the DRAFT line and keep any edits the user made to the file. After "Confirm and start", build phase by phase, each to its completion criterion. If the plan lists session skills, follow that section through to its closing question. After "Confirm only", or a bare "yes" where no question card showed the options, name the path and stop.

**Fallbacks**: when you cannot write files, put the full plan in your reply. With no way to get an answer (a headless run), give the summary and stop; the file stays a DRAFT.
