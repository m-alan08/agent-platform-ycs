# Master Plan: usage beside the name

## Unverified

- Grok: how its own app words its limits. docs.x.ai cannot be opened from here; search summaries speak of one weekly
  pool. We show what its program reports (a weekly or monthly period) under "Weekly limit" or "Monthly limit".
- Claude: whether a limit of its own for Fable exists on every plan. We show whatever model limits Claude Code reports,
  under the name it gives, and nothing where it reports none.
- Gemini: its program's current `/stats` wording speaks of daily limits per model; ours reads the `/usage` list of
  families, of which only a made-up sample exists. A real sample would verify it.
- ChatGPT: limits of single models come from `rateLimitsByLimitId` as the published schema names it [S3]; no real
  answer with more than one limit was seen.

## Objective

A ring right beside the person's name, where Claude's own app has it [S1]. A press shows every limit of the AI in use:
for Claude the current session, the week and each model's own; for ChatGPT, Gemini and Grok theirs, in their own
words. Done when a person sees, without leaving the chat, how much of each limit is used and when it resets.
**Tier M**.

## References

- R1 The user, 2026-12-31: "right next to your name and then I click on it and I see how much usage I have [...] the
  5-hour limit, weekly limit, and the fable limit [...] for every single AI we have [...] exactly where Claude puts it".

## Context

- The limits of a plan were already read for all four (`packages/client/src/runtime/usage.ts`) and kept
  (`AgentUsage.windows`). A model's own limit was read and thrown away, as it must not hand work over.
- The sidebar's foot is one link to Settings with the name (`components/shell.tsx`).

## Sources

- S1 Claude Code desktop: a "usage ring [...] next to your name at the bottom of the sidebar".
  https://code.claude.com/docs/en/desktop#check-usage
- S2 Claude's words and report: "Current session", "Weekly limit · All models", rows of kind `weekly_scoped` with
  `scope.model.display_name`; "used", not "left". https://code.claude.com/docs/en/agent-sdk/typescript#sdkusagereport
- S3 Codex: "5h limit", "Weekly limit", "Monthly limit"; `rateLimitsByLimitId` with `limitName`.
  https://github.com/openai/codex/tree/main/codex-rs/app-server-protocol/schema/typescript/v2
- S4 Gemini's program warns from 80% used and calls 95% critical.
  https://github.com/google-gemini/gemini-cli/blob/main/packages/cli/src/ui/utils/displayUtils.ts

## Decisions

- D1 A ring beside the name; the gear stays at the right. The ring shows the fullest limit of the plan of the AI in
  use: the open chat's AI, else the first that has a reading.
- D2 One row for each limit: its name, "N% used", a thin bar, "Resets ...". Used everywhere, as Claude says it;
  ChatGPT's "left" is turned round.
- D3 Each service's own names (S2, S3). A model's own limit: "Weekly · Fable".
- D4 Amber from 80%, red from 95% (S4). A refusal no window shows is a row "Limit reached".
- D5 Several AIs: their names in a row at the top, the one in use chosen. No other text.
- D6 Model limits go beside the plan's and decide nothing (protocol 1.29.0).

## Not done

- N1 Credits and paid extra usage: no row. Nothing here spends them without the person having chosen it.
- N2 No reading on demand: the numbers are those of the last answer or check.

## Done when

- `apps/dashboard/test/usage.test.ts`, `packages/client/test/usage.test.ts`, `packages/backend/test/usage-handoff.test.ts`
  and the "usage:" checks of `pnpm test:e2e:team` pass.
