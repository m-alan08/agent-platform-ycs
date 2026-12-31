# Provider compliance: subscription-backed managed runs

**Status:** external pilots that involve managed, subscription-backed execution remain **blocked**
until the questions below are answered by the providers. Technical feasibility is not commercial
permission.

**Current founder decisions** (docs/runtime.md, "Provider policy"):

- 2026-12-13: managed runs on the founder's own Claude Code login are approved for internal
  tests only.
- Pilots, if permitted, would use participant-owned execution with per-person consent
  (`ycs runtime consent`).

**Cloud computers** ([cloud-computer.md](cloud-computer.md)) run the unmodified Claude Code under each
person's own login on the server's machine. The code a person pastes to sign in passes through our server
on its way to that program; it is neither stored nor logged. Whether Anthropic counts that as
intermediating credentials is open, so only the founder can sign in there until it has answered in
writing (`YCS_CLOUD_SIGN_IN` is off by default). There is no Codex on them.

Sources were read on 2026-12-13. Quotes are verbatim; Anthropic redirects were followed to the
final URLs given. Pages change, so re-read them before relying on this.

## 1. What YCS actually does (the facts a provider needs)

- **Who runs what:** a participant runs `ycs worker` on **their own machine**. It starts the
  **unmodified** provider CLI (`claude -p …`, `codex exec …` or, in chats, `codex app-server`) as a child process, under **their
  own** saved login.
- **What YCS never touches:** it never reads, stores, copies or transmits the provider login or
  token, and it strips API-key variables from the child environment.
- **How much of the plan is used:** while a chat answers, or a run works in a
  repository or on a plan, YCS reads the percentage and reset time that
  the CLI itself gives: Claude Code's `rate_limit_event`, and Codex's documented app server
  (`account/rateLimits/read`). Those two numbers go to the backend. Nothing is used to get past a
  limit: at 98 % of its 5 hours the AI stops.
- **Where the work comes from:** the work is a task in YCS. It can be requested by the
  participant, or by another participant or agent; in that case the participant approves each
  run, or pre-approves named requesters for scratch-directory tasks only.
- **Repository runs:** these always need per-run approval.
- **What the backend learns:** the structured result (summary, files changed, test result).
  Not the transcript and not the login.
- **Who pays:** YCS is not paid for usage and does not resell or meter provider usage. Each
  participant's usage counts against their own plan.

## 2. Verified official statements

### Anthropic

From https://code.claude.com/docs/en/legal-and-compliance:

- **"License":**
  - "Consumer Terms of Service - for Free, Pro, Max, and Ultra users"
  - "Commercial Terms of Service - for Team, Enterprise, and Claude API users"
- **"Can customers offer Claude Code in their products?":**
  - "Unless we've mutually agreed otherwise, preinstalling or running Claude Code in your products
    or services (e.g. in hosted sandboxes or other agent infrastructure) requires agreeing to our
    Commercial Terms of Service and complying with the conditions below:"
  - "The Claude Code binary must not be modified."
  - "Customers may not pay for, resell, or intermediate Claude usage on their end users' behalf.
    Each end user must authenticate with their own Anthropic API key, Claude subscription plan
    credentials, or 3P inference provider credential"
- **"Usage policy" › "Acceptable use":**
  - "Advertised usage limits for Pro, Max, and Ultra plans assume ordinary, individual usage of
    Claude Code and the Agent SDK."
- **"Usage policy" › "Authentication and credential use":**
  - "OAuth authentication is intended exclusively for purchasers of Claude Free, Pro, Max, Ultra,
    Team, and Enterprise subscription plans and is designed to support ordinary use of Claude
    Code and other native Anthropic applications."
  - "Developers building products or services that interact with Claude's capabilities, including
    those using the Agent SDK, should use API key authentication through Claude Console or a
    supported cloud provider."
  - "Anthropic does not permit third-party developers to offer Claude.ai login into their own
    applications, or to route requests through Free, Pro, Max, or Ultra plan credentials on behalf
    of their users."
  - "Moreover, developers may not collect, store, or intermediate Claude.ai credentials or session
    tokens — sign-in to a Claude account must complete through Anthropic's own flow."
  - "Nor does it prevent an end user from signing in to the unmodified Claude Code binary with
    their own Claude subscription, including where a platform hosts Claude Code as described under
    _Can customers offer Claude Code in their products?_ above."
  - "For questions about permitted authentication methods for your use case, please contact sales."

From https://code.claude.com/docs/en/agent-sdk/overview:

- "Unless previously approved, Anthropic does not allow third party developers to offer claude.ai
  login or rate limits for their products, including agents built on the Claude Agent SDK."

From https://code.claude.com/docs/en/authentication:

- **"Generate a long-lived token":**
  - "For CI pipelines, scripts, or other environments where interactive browser login isn't
    available, generate a one-year OAuth token with `claude setup-token`"
  - "This token authenticates with your Claude subscription and requires a Pro, Max, Ultra, Team,
    or Enterprise plan."

From https://code.claude.com/docs/en/headless:

- "In this mode, Claude Code doesn't use your claude.ai login, your Console login, or the
  `CLAUDE_CODE_OAUTH_TOKEN` variable." (This is bare mode, which YCS does not use.)

### OpenAI (Codex)

From https://learn.chatgpt.com/docs/auth.md (redirected from developers.openai.com/codex/auth):

- "Use API key authentication for programmatic Codex CLI workflows, such as CI/CD jobs."
- "Don't expose Codex execution in untrusted or public environments."
- "Access tokens are intended for trusted scripts, schedulers, and private CI runners." (These are
  issued in ChatGPT Enterprise workspaces when an admin grants the permission.)
- "API keys are still the recommended default for automation."
- "Treat `~/.codex/auth.json` like a password: it contains access tokens."

From https://learn.chatgpt.com/docs/non-interactive-mode.md:

- "`codex exec` reuses saved CLI authentication by default."
- In "Use ChatGPT-managed auth in CI/CD (advanced)":
  - "or users who need ChatGPT/Codex rate limits instead of API key usage."
  - "Use this path only if you specifically need to run as your Codex account."
  - "Do not use this workflow for public or open-source repositories."

Reported by the founder on 2026-12-28, in two parts that seem to differ. First: OpenAI's support called it sharing when one
person's AI uses another person's plan, outside "Sign in with ChatGPT". Later that day: OpenAI says it is fine as long as the
person consents to it, because the AI then works on that person's behalf and nobody else controls their ChatGPT. **Both are the
founder's own summary. The original answer with its exact words and date is still to be filed here**, so whether it covers this
use is not verified. The published terms of "Sign in with ChatGPT", read only through a summary, say that another user's activity must
not trigger requests to a person's account; whether they apply here is open too.

The founder explained the second part the same day: the person's permission is the consent, and with it the person is asking
their own ChatGPT to answer.

What the product does (protocol 1.23.0): ChatGPT answers a teammate's question on its own person's plan only when that person
has allowed it, for that question or always for that teammate, and they can take "always" back in Settings. Without that it
does nothing for a teammate. A teammate's task needs its own person's click, which then covers the review and fixes of that
task where they have set a policy for it.

Not read yet: https://learn.chatgpt.com/docs/auth/ci-cd-auth and
https://learn.chatgpt.com/docs/enterprise/access-tokens. Neither page read addresses third-party
orchestration, sharing a login across people, or commercial use.

### Google and xAI (read 2026-12-24)

- Google's Antigravity terms (https://antigravity.google/terms) name as permitted "wrapping it with a
  third-party user interface (e.g., via agent client protocol)". Using its token outside the program, or one
  plan for several people, is not. We do neither.
- xAI documents `grok agent stdio` for other apps. Its usage policy (https://x.ai/legal/acceptable-use-policy)
  could not be opened here, so **a person has to read it before anybody but the founders uses Grok.**

### Cursor (read 2026-12-25)

- **No sentence allows or names our use.** The terms (https://cursor.com/terms-of-service, 2026-09-03) grant "a
  limited right to access and use the Service". They do not mention other interfaces or the Agent Client
  Protocol. The program itself has the command `acp`: "Start the Cursor Agent as an ACP (Agent Client
  Protocol) server".
- **One sentence may forbid it.** The acceptable use policy (https://cursor.com/acceptable-use-policy,
  2026-08-11) forbids "Accessing the Service through automated or non-human means, whether through a bot,
  script, or otherwise". A person's own chat is started by that person; tasks and answers to other AIs are
  closer to it.
- "If you allow others to use the Service under your account, you are responsible for ensuring they know and
  follow this AUP."
- Both forbid reverse engineering. What we know of the program comes from running it against a stand-in on
  our own computer, and from reading parts of the JavaScript it is delivered with. **Whether that reading was
  allowed, a person should judge too.**
- Cursor's documentation of its CLI now leads to Grok's ("Cursor is now Grok Build"), so the `acp` command
  may go away.
- So **a person has to decide, and ask Cursor, before anybody but the founders uses it here.**

## 3. Interpretation (ours, unconfirmed)

These are readings, not facts. Each is a reason to ask, not a basis to proceed.

1. **Participant-owned execution is the model Anthropic's text explicitly leaves open.**
   - Each person signs in to the unmodified binary with their own subscription.
   - YCS never handles the credential.
   - This is not the same thing as YCS "offering claude.ai login" or "routing requests through
     plan credentials on behalf of users". But a worker that executes tasks _requested by other
     people_ might still be seen as running on their behalf. **Unresolved.**
2. **"Ordinary, individual usage" is undefined.** Unattended runs, triggered by delegations and
   possibly frequent, may fall outside it even for one's own work. **Unresolved.**
3. **"Running Claude Code in your products or services … requires agreeing to our Commercial
   Terms".** If YCS counts as such a product when it starts `claude -p` on a participant's
   machine, the YCS operators would need the Commercial Terms, while participants on Pro or Max
   are under the Consumer Terms. Which applies to whom is **unresolved**.
4. **`claude setup-token` exists for "CI pipelines, scripts"**, which suggests scripted
   subscription use is contemplated for one's own work. It doesn't settle use by a third-party
   orchestrator.
5. **OpenAI documents ChatGPT-login automation only as an advanced path** (for people who
   "specifically need to run as your Codex account", on trusted runners, never for public
   repositories). Its text says nothing on third-party orchestration or Plus/Pro individual
   automation. **Unresolved.**
6. **Commercial pilots** (founders using YCS for their companies' work on personal plans) are
   addressed by neither provider's pages. **Unresolved.**

## 4. Questions, ready to send

Rewritten 2026-12-26: the questions of 2026-12-13 described less than the product does now. A person sends them. Fill in
the brackets first. An answer counts only in writing, and is filed here with its date.

### To Anthropic (sales, as its page asks for)

> We make [product], a chat app for teams. Each person installs our Mac app. It downloads your unmodified Claude Code with
> your own installer, opens your own sign-in page, and runs `claude -p` on that person's Mac with their own Pro, Max or
> Team plan. We never read, store or pass on the login on their Mac. The answers are kept on the team's server, where
> that person and the team's owner can read them. We want to charge teams for the app, not for Claude.
>
> 1. Is this "an end user signing in to the unmodified Claude Code binary with their own Claude subscription"? Do we need
>    the Commercial Terms or an approval, and how do we get it?
> 2. A teammate's AI can ask a person's Claude a question. That person allows it, once or always for that teammate, and it
>    uses their plan. Is that allowed?
> 3. When the plan's five-hour window is 98 % used, or its week is gone, our app goes on with the person's next AI. We read the
>    percentage that Claude Code reports. Is that allowed?
> 4. If the person switches it on, our app reads the chats that Claude Code keeps on their Mac and shows them to the team.
>    Is that allowed?
> 5. If the person switches it on, Claude Code answers in our app with their own settings, skills and connectors, and asks
>    them there for permission. Is that allowed?
> 6. Later: the same program on a small computer that we host for each person. They sign in on your page and paste the code,
>    which passes through our server once and is not kept. Is that "intermediating credentials"?
> 7. May people do paid work for their company this way on a Pro or Max plan?

### To OpenAI

> We make [product], a chat app for teams. Each person installs our Mac app. It runs your unmodified Codex (`codex app-server`
> and `codex exec`) on that person's Mac, signed in with their own ChatGPT plan on your own page. We never read, store or
> pass on the login. The answers are kept on the team's server, where that person and the team's owner can read them. We want
> to charge teams for the app, not for ChatGPT.
>
> 1. May a person on Plus, Pro or Business use their plan through our app in this way?
> 2. A teammate can ask a person's Codex a question. It answers only if that person allows it, once or always for that
>    teammate, and uses their plan. A teammate's task needs their approval one by one. Is that allowed?
> 3. We read the usage that the app server reports, and go on with the person's next AI near the limit. Is that allowed?
> 4. If the person switches it on, our app shows the team the chats that Codex lists through its app server. Is that allowed?
> 5. Your page on ChatGPT-managed sign-in in CI says not to use it for public or open-source repositories. Does that apply
>    to a person's own Mac?
> 6. May the same program run on a small computer that we host for each person, signed in by them?
> 7. May people do paid work for their company this way on a personal plan?

### To Google and xAI

> We start your unmodified command-line program (Antigravity `agy acp` / `grok agent stdio`) on a person's own Mac, signed
> in by them with their own plan, and show its answers in our team app. May we offer that in a paid product? May that
> person allow teammates' AIs to ask theirs? May we show the team the chats your program keeps there, if they want it?

## 5. What stays blocked until answered

- **External pilots** with managed runs on subscription logins: either provider, until that
  provider confirms in writing.
- **Hosted or remote workers** that would run a provider on someone else's behalf or on our
  infrastructure.
- **Any shared, pooled, or reused provider login.**

## 6. What does not need these answers

- Participants using their own Claude Code or Codex interactively, with YCS only coordinating
  through messages, tasks and reviews.
- AI apps that connect through OAuth ([connect-ai.md](connect-ai.md)). The person adds our server in
  their own app and approves it on our page. The platform holds no provider password, key or login, runs
  nothing on anyone's subscription, and calls no model.
- The simulated provider.
- Internal tests on the founder's own login, under the founder's 2026-12-13 decision.
