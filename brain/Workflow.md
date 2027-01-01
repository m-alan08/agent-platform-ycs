# Workflow

1. **Read** `AGENTS.md`, then [[Home]] and what it links for the task.
2. **Look at how others do it** before designing anything people see. See [[Design]].
3. **Big change:** a plan in `master-plans/<date>-<name>.md` first, with what is unverified.
4. **Build** on a branch. A fix gets a test that fails without it.
5. **Check:** `pnpm check`, and the browser suites that fit (`pnpm test:e2e:…`). Say what was run, and whether the AIs were real or simulated.
6. **Pull request.** Merging to `main` needs a person's yes. No AI attribution in commits.
7. **After the merge:** the server deploys by itself. Look for the deployment a minute later (see [[Lessons]]).
8. **If the app itself changed:** raise `version` in `apps/desktop/package.json`, merge, push the tag `v<version>`, open the draft on a Mac, publish.
9. **Write down what was learned:** [[Now]], [[Decisions]], [[Lessons]].

Page changes reach everybody with the server. Changes to the app or the worker reach people only with a new app version.
