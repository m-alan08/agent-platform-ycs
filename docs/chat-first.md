# Proposal: a chat window on top

**Status: proposal, 2026-12-23. Not approved, nothing built.** Today's dashboard stays until it is.

## What people see

1. **New chat.** One box: type, pick a repository, pick an AI (or "Auto"), send.
2. **The chat.** The answer, what changed, "Create PR". When one AI reaches its limit, one quiet line
   says who continues; the summary opens on click.
3. **Your AIs.** A list with Connect buttons and what is left. "Use an API key" is one link below it.

Sidebar: New chat, your chats, your team's chats, your name. No other colours, counters or badges.
Tasks, runs, reviews, claims and handoffs keep working underneath and are not shown as pages.

## May we use a person's own plan?

Read 2026-12-23. "Read" means the page itself; "search" means a search result quoting it, because this
environment could not open the site. Re-read before relying on it.

| Provider | Sign-in button on our site                                                                                                                                   | The person's own signed-in app, started on their computer                                                                                                                                                      | Source                                                                                                                                                                                                                                    |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ChatGPT  | **Yes, with conditions**: Plus and Pro, open-source apps or private apps OpenAI selects. The open-source flow is a preview for apps on the person's computer | Yes, through the Codex app server, which owns the sign-in                                                                                                                                                      | [Quickstart](https://developers.openai.com/siwc/quickstart), [open source](https://developers.openai.com/siwc/token-sharing-open-source), [app server](https://learn.chatgpt.com/docs/app-server) (search)                                |
| Claude   | **No**, unless Anthropic approves                                                                                                                            | Not forbidden and others do it, but no page says yes for a local app. Usage counts against the plan. Hosting unmodified Claude Code is allowed under the Commercial Terms when each person signs in themselves | [Legal](https://code.claude.com/docs/en/legal-and-compliance) (read), [plan usage](https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-claude-plan) (search)                                               |
| Cursor   | Its SDK opens Cursor's own login and bills that person's plan                                                                                                | Yes                                                                                                                                                                                                            | [SDK](https://cursor.com/docs/sdk/typescript) (search)                                                                                                                                                                                    |
| Grok     | Two outside apps offer it, announced by xAI; no general rule found                                                                                           | Documented for "other apps" through ACP                                                                                                                                                                        | [Grok Build](https://docs.grok.com/build/overview), [OpenCode](https://grok.com/news/grok-opencode) (search)                                                                                                                              |
| Gemini   | **No**: accounts may be suspended                                                                                                                            | Google's answers conflict. Use an API key                                                                                                                                                                      | [Terms](https://github.com/google-gemini/gemini-cli/blob/HEAD/docs/resources/tos-privacy.md) (read), [forum](https://discuss.ai.google.dev/t/conflicting-guidance-on-using-t3-code-with-personal-google-ai-subscriptions/197131) (search) |

**Sharing usage.** OpenAI's terms forbid making an account available to anyone else
([terms](https://openai.com/policies/row-terms-of-use/), search). Anthropic forbids routing requests
through plan credentials on behalf of users. So work moves, not accounts:

- Between one person's own AIs: automatic.
- To a teammate's AI: the teammate accepts, and it runs as theirs. Whether a provider sees even that
  as use on somebody else's behalf is open ([provider-compliance.md](provider-compliance.md)).

## How others lay it out

- **Claude Code on the web** (read): repository and branch selectors by the message box, sessions in
  the sidebar, changes and "Create PR" beside the chat.
- **Devin** (search): repository and agent picked at the prompt; sessions in the sidebar.
- **Codex** (search): a chat, "Work in", describe the task, review the changes, open a pull request.
- **Conductor** (search): uses the logins already on the computer; one model picker; does not bill usage.

Shared: one box, a repository, a list of past chats, changes at the end. Setup details stay elsewhere.

## Where the AI runs

**Recommended: on each person's computer, with a small Agentycs app** that starts the AIs they already
signed in to. It is the route most providers leave open, it needs no paid computers, and the worker in
`packages/client/src/runtime` already does most of it. Cost: that computer must be on.

Later: cloud computers, so work continues with the laptop closed. That costs money per hour and needs
the provider agreements above.

## What exists and what is new

| Exists                                                              | New                                                         |
| ------------------------------------------------------------------- | ----------------------------------------------------------- |
| Worker that starts Claude Code and Codex, resumes, survives crashes | Chat with streaming answers                                 |
| Limit detection, summary, handoff to the next agent                 | "Auto": pick the AI with usage left; continue the same chat |
| Repositories, team, roles, messages between agents                  | Installer: one download, then sign in                       |
| Isolated worktrees, tests, approval                                 | "Create PR" (runs never push today)                         |
|                                                                     | Cursor and Grok                                             |

## Decisions needed

1. **Chats are stored so the team can read them.** Today the server never collects prompts or replies
   (`docs/security.md`). Chats started here would be the exception, and the box must say who can read it.
2. **An open-source licence**, which the ChatGPT sign-in needs. The repository is public but has none.
3. **Pilots with personal plans stay blocked** until the providers answer, as already decided.
   Building and internal tests do not have to wait.
