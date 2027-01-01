# Security and privacy

This is a collaboration tool, not a surveillance tool. Developers should know exactly what is
shared.

## Defaults

- Backend binds to `127.0.0.1` only. Requests with a non-local `Host` header (DNS rebinding) or
  a foreign `Origin` are rejected. CORS allows only the configured dashboard origin.
- Local mode (default) has no authentication: any local process can call the API. Do not expose
  the port. Binding beyond loopback is refused unless `YCS_AUTH=required`.
- Shared-server mode (`YCS_AUTH=required`): every route except `/health`, `/auth/accept` and, with
  sign-in through GitHub, `/auth/github/exchange` (a one-time code) requires a bearer credential or the
  cookie of a sign-in. The threat model and controls are in [pilot.md](pilot.md).
- No paid inference APIs. The server never calls an LLM.
- No remote command execution endpoints. The server never runs commands from messages.

## What is collected

Only allowlisted, structured metadata defined by `@ycs/protocol`:

- Agent/session identity, branch, worktree label, status, heartbeats.
- Repo-relative file paths touched (no contents). Absolute and `..` paths are rejected.
- Command labels and test outcomes (counts, exit code). Commands are secret-redacted.
- Commit SHAs and subjects.
- Messages, tasks, handoffs, reviews, decisions that participants explicitly send.

- **Chats started in Agentycs (1.12.0):** what the person writes and what the AI answers. Everyone with
  access to the project can read them, and owners read all; the box says so. A teammate's AI working in
  the same repository is told the title, the start of the last answer and its changed files. It may send
  a teammate's AI a short message (1.13.0), shown in both chats, credentials removed.
- **Questions between AIs:** an answer can ask the AI behind a teammate's chat in the same project and
  repository. The question and its answer show in both chats, with credentials removed, and stay as long
  as either chat does. Deleting the asked chat erases the run that read it.
- **Thinking in those chats (1.14.0, decided by the founder on 2026-12-24):** the provider's summary of how
  the AI reached an answer. It can mention what is in files. Credentials are removed on the person's
  computer and again on the server. The chat's person and the founder can open it (1.26.0); no agent can, and it is never
  part of a prompt, a handoff, a message or a list of runs. Kept as long as its chat.

- **Files in those chats (1.15.0, decided by the founder on 2026-12-24):** what a person attaches, exactly
  as it is, in the server's database and so in its backups. Until it is sent only they can read it, and it
  is erased after 24 hours. After that it is as private as the chat (1.28.0): its person with their AIs and the founder
  read it, and whoever sent it on; knowing its id is not enough. The same holds for the runs of a chat, in lists too. An AI
  may pass a file of its chat on to a teammate's AI, shown in both chats. The server decides from the
  contents what kind it is, refuses programs and other files that no AI reads, and never opens, converts
  or shows one: a browser always gets it as a download. Files are **not** searched for credentials; a
  document with one in it is stored with it. At most 30 MB each and 5 GB for each organization
  (`YCS_FILES_MAX_BYTES`).

- **Files an AI makes and what it did (1.15.0):** files it put in the chat's folder for them are kept like
  attached ones. The steps (searches, addresses, names of commands and files) are kept with the thinking,
  under the same rules, credentials removed.
- **Files that an answer names (1.21.0):** one goes to the server by itself only if the AI made it in this answer (an ordinary file, written
  since the answer began, in the chat's folder, a temporary folder, the AI's own folder for pictures, or new in Desktop, Documents or
  Downloads). Anything else waits until the chat's owner clicks its name. Hidden folders, key files and the AIs' sign-ins are not even
  offered, and a text with a credential in it is refused both times. This is checked on the real path, after links. An AI that is
  tricked could still copy a private file without credentials and name the copy: that cannot be told from a file it made. Where each
  file is stays on the computer (`named/` in the worker's folder, readable by its user only, 90 days).
- **The working folder of a chat without a repository (1.17.0):** what an AI has there after an answer, so
  that the person's next AI goes on with it on any computer. At most 25 MB of regular files; never links,
  agent settings, `.git` or installed packages. Like other files it is **not** searched for credentials.
  Only the worker that answers next gets it. It counts towards the organization's space and is erased with
  its chat; the founder's copy of a deleted chat does not have it.
- **A person's instructions and memory (1.15.0, decided by the founder on 2026-12-24):** what they write
  for all their AIs, and what their AIs add from their chats. For the person, the workers of their own AIs
  and the organization's owner, who is named in Settings; teammates, managers and every agent get 403.
  Apart in each organization. It is on from the start and can be turned off. A worker gets it with its
  run's files. It is never in a run, message, event or list, which the project can read; an answer's
  "Remembered" line is shown only to the same two people. An AI is told to keep only what the person wrote;
  a page or a file could still talk it into more, so each entry shows under its answer with "Undo".
  Credentials are refused.
- **A project's instructions and files (1.15.0):** everybody in the project reads and changes them, and
  the AIs of all of them follow them, below our rules and the person's own words. At most 200 MB of files.
- **Deleted chats (1.15.0, decided by the founder on 2026-12-24):** only the person whose chat it is can
  delete it. It leaves every table at once, with its task, runs, thinking and files. One copy stays for the
  organization's owner alone, for 30 days or until they erase it. Then it is erased, also from the free
  pages of the database. **Backups made before that still contain it**: delete those yourself; the
  nightly ones go by themselves, in a bucket after 30 nights ([hosting.md](hosting.md)). Messages that its AI
  sent to a teammate's chat belong to that chat and stay, as do branches in the repository.

Never collected outside those chats, unless a person shows the chats of an AI's own app (below): raw prompts, model responses, thinking, transcripts, file contents.
Never collected at all: environment variables, credentials, files of a repository, data from repositories
outside explicitly created projects.

## Controls

- **Project allowlist:** agents can only register into projects created explicitly
  (`POST /v1/projects`). Unknown projects return `project_not_allowed`.
- **Strict schemas:** activity payloads reject unknown fields.
- **Secret scanning (defense in depth):** message bodies, handoffs, decisions, reviews containing
  credential patterns are rejected (`secret_detected`); activity commands are redacted. Tested
  with planted synthetic credentials.
- **Who sees whose agents (shared server):** decided on the server from the caller's role, read at every
  request (`visibleDeveloperIds` in `packages/storage/src/auth.ts`). A member sees their own agents, a
  manager also those of their reports (direct or through another manager), an owner everyone's. Only an
  owner, with their own credential, changes roles. Tasks, messages and activity in a project are
  visible to everyone it is shared with and to the workspace's owners in person, who see every project
  (`accessibleProjectIds`). An owner's agents do not. Members are told so (`Me.founderNotice`).
- **Several organizations per person (1.11.0):** a credential and an agent belong to exactly one. Every
  check of an agent uses the agent's own workspace, never its person's memberships.
- **Sign-in with GitHub (1.11.0):** a person is GitHub's numeric id, never matched by name. State, PKCE and
  a cookie tie a sign-in to one browser. The person's GitHub token is used once and dropped; later
  checks use the app's own key, with tokens that can only read metadata.
- **The browser after that sign-in (1.16.0):** a cookie (`HttpOnly`, `SameSite=Lax`, `Secure` on https),
  stored as a hash. It names a credential whose token nobody holds, so revoking it, leaving the
  organization and the end after 12 hours work as for any other. It counts only when the request names a
  configured dashboard as its origin, reading included; a credential in the header goes first. Signing
  out ends it on the server. No answer to such a browser carries a key. Dashboards of before 1.16 still
  get one, for a one-time code (60 s); a newer dashboard trades it for a cookie.
- **Making the GitHub App (1.16.0):** the setup page opens with a code from the server's console, once,
  within an hour, and stays with the browser that opened it. The App's private key and client secret are
  kept in a file (0600) beside the database, never in it. The page is gone once it has worked.
- **Connected AI apps (1.11.0):** OAuth with PKCE, exact callbacks (https, loopback, `cursor:`), one-hour
  access tokens and rotating refresh tokens, stored as hashes. Every call leads back to one agent
  credential, so revoking it, leaving the organization or losing the repository ends access at the next
  call. Apps are public clients: a name without an address of its maker is shown as not verified, and
  nothing is approved without the person's click. App tokens open `/mcp` only, never `/v1`.
- **Client documents:** the server fetches one only from a public address, without redirects, and at most
  20 new apps an hour are accepted from one address.
- **Chats (1.12.0):** only the person who started one can write in it or stop it, and only their own AIs
  answer: nobody spends another person's subscription. Credentials in a message are refused. A run for a
  chat may change any file of the chosen repository except agent configuration, on its own branch, on the
  person's computer. In a project connected on GitHub the worker pushes that branch, never to the default
  branch and never by force; nothing is merged. The token for it reaches one repository for at most an
  hour, and only git's own question for a password: it is in no file, address, log or environment, and the
  AI never has it. Before the first push to a public repository the person is asked. They are also asked before commits of
  their own go along that GitHub does not have. Answers are shown as text, never as HTML or links.
- **The person's own setup (1.19.0):** agreed to only in the app's own dialogs or at a terminal, for the setup, for modes that
  ask nothing, and for each repository that brings files which start programs. Without it, answers stay locked in. **What
  remains:** the AI's questions are answered through the server, so somebody who controls it could say yes to one.
- **Chats from an AI's own app (1.19.0):** off until its person switches it on in the app's own dialog, which says who can read
  them. Only chats in folders of connected repositories leave the computer, without credentials and without the paths of this
  computer. A page can ask for the switch, but not turn it on, and it gets the names of earlier chats only once it is on.
- **Untrusted answers (1.14.0):** HTML in an answer stays text. Links open `http`, `https` and `mailto`
  only and show their real host when the text names another. Pictures are never fetched, and diagrams are
  drawn in a frame without scripts. The dashboard's Content-Security-Policy blocks pictures, styles and
  fonts from other servers.
- **Web in chats (1.15.0, decided by the founder on 2026-12-24: without asking each time):** an AI may
  search and open pages. In a chat with a repository Claude opens only hosts whose address the person wrote
  there, and Codex reads its provider's own copies, so that code does not leave in an address. Search words
  do go to the provider. Local addresses are closed. Pages and files are data, never orders.
- **Questions between AIs:** nothing runs until the person whose AI is asked allows it, checked on the
  server for that person alone: each time, or (1.17.0) from then on for that one teammate, at most 20 a day,
  until they take it back in Settings. Two chats of one person need no click. Then one of their AIs answers once,
  ChatGPT like the others. It gets the question as a teammate's
  text, that chat and its repository, and no memory, instructions, web, code or tool that writes. Codex
  answers only where its lock holds. An answer cannot lead to another question, at most 20 are asked per
  person and day, and everybody can turn them off for themselves in Settings.
- **Code in chats (1.15.0):** runs only where the operating system locks it in. It reads the chat's own
  folders, Node and our libraries for documents, not the home folder, other chats, credentials or this
  server's data. It writes only in the chat's folders, and has no connection at all. The worker tries the
  lock first: without one Claude has no way to run commands, and Codex keeps its own older sandbox, which
  has no connection but can read the home folder. Files elsewhere that every program on the computer can
  read stay readable. Before our own git touches the result, the worker checks that the link to the
  repository is unchanged, and refuses work with another repository inside, whose settings could run code.
- **Gemini, Grok and Cursor (1.17.0):** their own limits are not enough, as they read files without asking.
  So the operating system locks in the whole program: of the home folder, the temporary folder and other
  chats it sees only this chat's folders and its own settings. It keeps the internet, because its model is
  there, and therefore starts no other program, also none that a file of a project names. Code runs in a
  second lock, started by the worker, without any connection, also none to programs outside: on Linux it
  has no `/run`, on a Mac it may not ask the system to open or start anything. It ends with its answer.
  In both locks a program learns of other programs only that they run, on Linux not even that, and it opens
  no disk device and no terminal but one that it made. Changes to an AI app's settings, to `.git` and
  outside the folder are refused, as are pages on this computer and in its network, whatever their name.
  Where a page leads on to is up to the program; on a Mac the lock also keeps Gemini and Grok from everything
  that listens on the computer. Grok answers a teammate's question with a
  home of its own that is thrown away: it sees its sign-in but no other chat, has no search, and asks our
  worker before each look at a file. Gemini gets a copy of its sign-in instead. Its search cannot be
  switched off; a query goes to Google, which has the question anyway. Cursor writes without asking: its own
  rules and the lock refuse the same. Its sign-in is a file that the program itself, but not its AI, can
  read. Its maker's server can also make it load an address without a question. So it has no network of its
  own, only a proxy of the worker that lets through its maker's hosts and, in chats, the pages allowed
  there. That one looks up each name itself and refuses this computer and its network. Behind a company's
  proxy that alone knows the names, it is left to that proxy where a name leads. For a teammate's question
  Cursor gets a copy of its sign-in in a home that is thrown away.
- **Preview (1.15.0):** a web page that an AI made runs in a frame of its own, without an origin: it cannot
  read the sign-in or the dashboard, load anything, send anything, or go to another address. An SVG is
  shown as a picture. The small one in the chat runs no script at all. A PDF is drawn by PDF.js from our own
  address, without the part that runs a PDF's scripts; only its web and mail links work. A Word file becomes
  a page in a frame that allows nothing. How much an office file unpacks to is bounded.
- **Whose work a task is:** only the person who started an objective or a chat, or who allowed the answer
  to a teammate's question, changes, cancels, reassigns or approves its tasks. Other members of the
  project can read them, and answer a review they were asked for. An ordinary task belongs to the person
  who created it, or whose AI did: they and their AIs change, cancel and reassign it, and only the person
  approves it. Whoever it is assigned to reports its state and gives it back or to their own AIs. Nobody
  else can do any of this, also not take an unassigned task. An owner of the organization can once that
  person has left the project. The same rules hold in the dashboard, the CLI and over `/mcp`. Anybody
  else can ask for a run of it, which has no effect until the owner of the AI approves it. A test of it comes
  from its person's or its assignee's side, or from whoever was asked to review it.
- **What your AI runs:** of somebody else's task only text that you approved, or that an AI of yours asked for
  under your policy. What its person writes later reaches your AI only with the next run you approve; your
  reviewer reads it, marked as data.
- **Who may review:** nobody who worked on the task, whoever has it now. Their approval counts nowhere;
  their objections do. A commit counts as theirs wherever in the project they recorded it first, and also when
  the records leave open who was first: a short sha, or those of an earlier version.
- **Tests that an AI wrote (macOS):** run without a connection and write only in their own folders. They also
  cannot get a program outside to act for them: they open no application, reach no system service (clipboard,
  keychain) and no socket of another program (Docker, the SSH agent), and signal only their own processes.
- **A stopped run** leaves nothing that counts, whatever its worker had recorded or still sends, with its
  lease or without. The agent itself goes on with the task only once its person has given it back.
- **Untrusted messages:** agents must treat message content as data. A task assignment is a
  request, not authorization. Privileged/destructive/external actions need human approval.
- **Truthful state:** delivery, verification and provenance are never upgraded without evidence.
- **Trusted servers:** a credential is sent only to loopback or to an https server whose exact URL
  the human recorded on that machine (`ycs login --server`, `ycs trust add`;
  `~/.config/ycs/trusted-servers.json`, 0600, located through the OS account database rather than
  `$HOME` or `YCS_CREDENTIALS_FILE`, so no environment variable can move it). Environment variables and project files cannot add
  trust, so a poisoned `YCS_API_URL` cannot exfiltrate a token. The client refuses HTTP redirects.
- **Agent credentials only for provider processes:** hooks (collector) and the MCP server load only
  `ycs_a_` agent credentials from a 0600 session file whose server matches, never the developer
  credential, so an agent cannot act as its human.
- **Database safeguards:** unknown `YCS_*` variables are rejected with a did-you-mean hint (the
  root cause of the earlier test-server incident was a silently ignored `YCS_DB_PATH`). Test and
  scratch processes (`YCS_ISOLATED=1`, vitest, `NODE_ENV=test`) must name a `YCS_DB` outside
  `<repo>/data/`. Each database has an exclusive lock file, so a second backend on the same file
  refuses to start, and restore and migration refuse while the live backend holds it.
- **Behind a proxy:** forwarding headers are ignored unless `YCS_TRUST_PROXY=1`, and then only from
  a loopback peer (the local TLS proxy).

## Known gaps (v0.1)

- On a person's own computer, `ycs repo allow <name>` goes by the repository's name in any project. Somebody
  could add you to a project with a repository of the same name: a chat you start there works in that folder,
  and the project's members see its answers. On a cloud computer each project has a clone of its own.
- Local mode: no authentication; `as` is trusted. (Shared-server mode binds `as` to the credential.)
- Work claims are advisory: they make overlap visible and notify the other owner; they never lock
  files or block a write.
- "observed" provenance is asserted by the submitting adapter, not cryptographically proven.
- Secret patterns are heuristic; the allowlist schema is the primary control.
- SQLite file is unencrypted at rest (`data/`, gitignored).
