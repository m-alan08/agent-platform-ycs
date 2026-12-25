# The chat window on top

**Status: approved 2026-12-23.** The founder's order, one step at a time:

1. **The design, and the backend for it.** Built: see [protocol.md](protocol.md) 1.12.0 and
   [limitations.md](limitations.md). No separate computer app; the existing `ycs worker` runs the AIs.
2. **Logins:** Grok and OpenAI, then working out Claude and Gemini.
3. **Hosting** (Railway, database), which the GitHub App and the web apps' connectors wait for.

Three things the chat must always do: move work between one person's AIs near a limit with the context
kept; let teammates' AIs know about each other's work without passing files around; show the founder
everything.

## What people see

1. **New chat.** One box: type, pick a repository, pick an AI and its model (or "Auto"), send.
2. **The chat.** The thinking (closed), the answer while it is written, what changed, "Create PR". When one AI reaches its limit, one quiet line
   says who continues; the summary opens on click.
3. **Your AIs.** A list with Connect buttons and what is left. "Use an API key" is one link below it.

Sidebar: New chat, your chats, your team's chats, Connect, your name. No other colours, counters or
badges. Tasks, runs, reviews and the other pages are one click away under More.

## May we use a person's own plan?

Read 2026-12-23. "Read" means the page itself; "search" means a search result quoting it, because this
environment could not open the site. Re-read before relying on it.

| Provider | Sign-in button on our site                                                                                                                                   | The person's own signed-in app, started on their computer                                                                                                                                                      | Source                                                                                                                                                                                                                                    |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ChatGPT  | **Yes, with conditions**: Plus and Pro, open-source apps or private apps OpenAI selects. The open-source flow is a preview for apps on the person's computer | Yes, through the Codex app server, which owns the sign-in                                                                                                                                                      | [Quickstart](https://developers.openai.com/siwc/quickstart), [open source](https://developers.openai.com/siwc/token-sharing-open-source), [app server](https://learn.chatgpt.com/docs/app-server) (search)                                |
| Claude   | **No**, unless Anthropic approves                                                                                                                            | Not forbidden and others do it, but no page says yes for a local app. Usage counts against the plan. Hosting unmodified Claude Code is allowed under the Commercial Terms when each person signs in themselves | [Legal](https://code.claude.com/docs/en/legal-and-compliance) (read), [plan usage](https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-claude-plan) (search)                                               |
| Cursor   | Its SDK opens Cursor's own login and bills that person's plan                                                                                                | Unclear (2026-12-25): the program offers ACP, the policy forbids "automated or non-human means"                                                                                                                | [SDK](https://cursor.com/docs/sdk/typescript) (search)                                                                                                                                                                                    |
| Grok     | Two outside apps offer it, announced by xAI; no general rule found                                                                                           | Documented for "other apps" through ACP                                                                                                                                                                        | [Grok Build](https://docs.grok.com/build/overview), [OpenCode](https://grok.com/news/grok-opencode) (search)                                                                                                                              |
| Gemini   | **No**: accounts may be suspended                                                                                                                            | Google's answers conflict. Use an API key. Newer (2026-12-24): its Antigravity terms allow wrapping the unchanged `agy` in another interface ([terms](https://antigravity.google/terms))                       | [Terms](https://github.com/google-gemini/gemini-cli/blob/HEAD/docs/resources/tos-privacy.md) (read), [forum](https://discuss.ai.google.dev/t/conflicting-guidance-on-using-t3-code-with-personal-google-ai-subscriptions/197131) (search) |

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

On each person's computer, started by the worker in `packages/client/src/runtime`, with the AIs they
already signed in to. It is the route most providers leave open and it needs no paid computers. Cost:
that computer must be on.

Later: cloud computers, so work continues with the laptop closed. That costs money per hour and needs
the provider agreements above.

## Still open

- "Create PR" (runs never push today).
- Whether Cursor's terms allow it as an AI that answers.
- **An open-source licence**, which the ChatGPT sign-in needs. The repository is public but has none.
- **Pilots with personal plans stay blocked** until the providers answer, as already decided.
