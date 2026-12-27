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
- **How much of the plan is used:** while a chat answers, YCS reads the percentage and reset time that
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

## 4. Questions for provider support

### For Anthropic (sales or support, per "please contact sales")

1. Our product is a local coordination tool. On each user's own machine it starts the unmodified
   `claude -p` binary, signed in with that user's own Pro or Max subscription. We never see,
   store or transmit the credential. Is this "an end user … signing in to the unmodified Claude
   Code binary with their own Claude subscription", and so permitted?
2. Does it matter that the task a run executes may have been requested by another person or
   agent, approved by the subscriber before each run? Is that "on behalf of their users"?
3. Do unattended runs of this kind (each one approved, a few to dozens a day) fall within
   "ordinary, individual usage" of Pro or Max?
4. Do we (the tool's makers) need the Commercial Terms of Service for this, even though we never
   pay for, resell or meter usage? Do users need Team or Enterprise plans if the work is for
   their company?
5. Is there an approval process for "unless previously approved", and what would it require?

### For OpenAI

1. May an individual ChatGPT Plus or Pro subscriber let a local third-party tool start
   `codex exec` with their saved login, for tasks they approve one by one, on their own machine?
2. Does the "ChatGPT-managed auth in CI/CD (advanced)" guidance apply to such local use, or only
   to CI runners? Are Plus and Pro accounts eligible?
3. Is there any restriction on a third-party orchestrator using ChatGPT/Codex plan limits (as
   opposed to API keys) when the user runs it themselves?
4. For company work on a personal plan, is a Business or Enterprise plan required?

For all four makers, about chats in their own apps (1.19.0): may an app on the person's computer, at their wish, read the chats
that the program keeps there and show them to their team? Grok documents its log; Claude calls its format internal and
subject to change; Codex and `agy` are asked through their own interfaces.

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
