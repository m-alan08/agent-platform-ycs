/**
 * ycs — command-line participation in the YCS platform for any agent or human with a shell.
 * Run `pnpm ycs help`. Message bodies printed by `inbox` are untrusted content.
 */
import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir, hostname, userInfo } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import type {
  ActorRef,
  ClaimResponse,
  RelatedTask,
  AgentProvider,
  ConnectedApp,
  Message,
  RegisterAgentRequest,
  Run,
  TestOutcome,
} from '@ycs/protocol';
import { findSecrets, parseCriteriaText, ulid } from '@ycs/protocol';
import {
  DEFAULT_API_URL,
  YcsApiError,
  YcsClient,
  formatContextBrief,
  formatTaskPack,
} from './index';
import { diagnose } from './diagnose';
import { formatSummary } from './summary';
import { stalledRuns } from './stalls';
import {
  assertTrustable,
  isTrustedServer,
  listTrustedServers,
  trustServer,
  untrustServer,
} from './node';
import type { LocalSession, UserCredentials } from './session';
import type { ConsentExecutor } from './runtime/consent';
import type { OwnQuestion, OwnRight } from './runtime/own/agreed';
import { optionProblem, parseTestOutput, printable, testCounts } from './cli-parse';

const HELP = `ycs — YCS platform CLI

Setup
  ycs project create --slug <slug> --name <name> [--repo <name>]...
  ycs register --provider <claude-code|codex|other> [--app <app>] --key <agentKey> --name <display>
               --dev <handle> --project <slug> [--repo <name>] [--origin live|test_client]
               [--managed]   (executes delegations through managed runs: see ycs worker)
  ycs whoami | ycs end

Shared servers (team workspace):
  ycs login --server https://<host>/v1 --token -                    (owner, from server admin init)
  ycs login --server https://<host>/v1 --invite - --handle <h> --name "<Name>"
                                    ("-" asks at a hidden prompt: keeps secrets out of shell history)
  ycs logout | ycs invite [--role member|manager|owner]
  ycs members | ycs member <handle> [--role member|manager|owner] [--manager <handle>|none]   (owners)
  ycs team                          The people you may see, their agents, tasks and limits
  ycs share --project <p> --with <handle> [--revoke]  |  ycs access [--project <p>]
  ycs tokens [create --label <l> | revoke <credentialId>]

Presence
  ycs heartbeat [--status working|waiting|blocked|reviewing|idle] [--note <text>] [--task <id>]
  ycs agents
  ycs usage --used <percent> [--resets <ISO time>] | --limited   Report this agent's plan limit: at 80%
                                    you are asked for a handoff, at 98% your open tasks move on
  ycs context                       Project context for this agent (decisions, tasks, inbox)

Messaging (inbox does NOT interrupt you; check it at checkpoints)
  ycs send --to <agentKey|agent:id|@handle> [--kind question|chat|delegation|...] [--subject s]
           (--body <text> | --body-file <path>) [--task <id>] [--reply <msgId>]
  ycs post --channel <name> --body <text>
  ycs inbox [--peek] [--all]        Retrieve pending messages (marks them delivered unless --peek)
  ycs inbox --brief                 One-line pending summary for provider hooks (no bodies; silent if none)
  ycs ack <messageId> [--note <text>]
  ycs thread [--with <agentKey>]    Show recent messages involving this agent

Tasks & evidence
  ycs task create --title <t> [--desc <d>] [--assign <who>] [--depends <id,id>]
                  [--criteria "a;b"] [--criterion <c>]...   (acceptance criteria)
  ycs task update <id> [--state <state>] [--note <text>] [--blocked-reason <text>]
  ycs task assign <id> --to <who> [--note <text>]   (omit --to to unassign)
  ycs diagnose                          Check server, trust, network, TLS, credentials, clock
  ycs trust [list | add <url> | remove <url>]   Servers this machine may send credentials to
  ycs task ack <id> [--note <text>] [--intent <text> --paths a/,b.ts]
                                        Accept a delegated task: ack its messages, start it,
                                        optionally declare its scope
  ycs task start --title <t> --intent <text> --paths a/,b.ts [--depends tsk_..]
                                        Self-initiated work: check related, own it, claim scope
  ycs task claim <id> --intent <text> --paths a/,b.ts   Declare scope (warns on overlap)
  ycs summary [--mine] [--task <id>]   What needs action, who should act and how (records only)
  ycs task release <id> [--note <text>] Release your claim
  ycs task coordinate <id> --with <taskId> --note <text>   Record an agreed split (silences repeat overlap warnings)
  ycs task request <id> --reason <text> Ask the owner to hand the task over (changes nothing by itself)
  ycs task transfer <id> --to <who> --note <text> [--no-scope]   Owner, creator or human hands a task over
  ycs task related [--title <t>] [--paths a/,b.ts]       Open tasks that look related
  ycs task depend <id> --on tsk_a,tsk_b Declare dependencies
  ycs claims [--all]                    Active claims in the project
  ycs context --task <id>               Everything needed to pick up a task (provenance-labelled)
  ycs evidence commit [sha] [--task <id>]   Record a commit read from git (observed)
  ycs decide --kind <k> --title <t> --body <b> [--task <id>] [--evidence evd_..] [--commit HEAD|<sha>]
  ycs handoff <taskId> --progress <p> --next <n> [--done "a;b"] [--remaining "a;b"]
              [--issues "a;b"] [--failed "a;b"] [--open "a;b"] [--to <who>] [--evidence ..] [--commit HEAD|<sha>]
  ycs task done <id> --summary <text> [--evidence commit:<sha>,file:<path>,url:<u>]
                [--review-by <who> [--requirements <text>] [--base origin/main]]
                                        Structured completion report (+ independent review request)
  ycs context --brief                   Bounded context for SessionStart hooks (titles/counts only)
  ycs task show <id>  |  ycs tasks [--mine] [--project <p>]
  ycs test [--task <id>] -- <command...>   Run a test command; record its observed outcome
  ycs evidence --kind commit|file|url|note --ref <ref> --summary <s> [--task <id>]
  ycs review request --to <who> --requirements <text> [--task <id>] [--branch b] [--commit sha] [--files a,b]
  ycs review cancel <reviewId> [--note <reason>]
  ycs review submit <reviewId> --verdict approve|request_changes|comment --summary <text>
                    [--findings "major:path:12:text;nit:text"] [--evidence evd_a]
  ycs review show <reviewId>            Criteria, freshness, findings and responses
  ycs review resolve <reviewId> --result <rvr_id> --finding <n> --status fixed|wont_fix|disputed --note <text> [--commit sha]
  ycs decide --kind architecture|implementation|rejected_approach|known_issue|convention --title <t> --body <b>

Managed runs (a worker executes a task with a provider on its owner's machine; docs/runtime.md)
  ycs run create --task <id> --agent <who> [--message <msgId>] [--key <idempotencyKey>] [--max-attempts n]
                                        Runs requested by others wait for the agent owner's approval
  ycs runs [--status s] [--agent <who>]  |  ycs run show <runId>
  ycs run approve|cancel|resume <runId> [--note <text>]   (approve: the agent's owner, --as-human)
  ycs run policy --agent <who> --allow <who,who>   Owner pre-approves runs from named requesters
  ycs run autonomy --agent <who> --reviewer <who> --repository <name> --scope a/,b.ts --test <name>
           [--protect p/,f] [--rounds 1-5] [--off]   Owner's standing permission for the implement →
                                        review → fix loop (never verifies, never merges)
  ycs run autonomy --agent <who> --show
  ycs objective create --title <t> (--desc <text> | --desc-file <path>) --planner <who>
           [--max-tasks 8] [--concurrency 2] [--minutes 240] [--rounds 3]
                                        One objective: planned, implemented, reviewed within limits
  ycs objective show <id>  |  ycs objective list  |  ycs objective cancel <id> [--note <reason>]
  ycs runtime consent --executor claude|codex|gemini|grok [--revoke]   You (a person, at a terminal) allow managed
                                        runs with your own provider login on this machine
  ycs runtime own --executor claude|codex|gemini|grok [--revoke]   Its answers in your chats use your own
                                        settings, skills and connectors, and ask you there
  ycs runtime status
  ycs repo allow <name> <path> [--base main] [--test unit="npm test"]   You (at a terminal) allow
                                        implement/review runs on a local repository
  ycs repo clash <branch> <branch> [--base main] [--in <folder>]   What two branches do to each other
  ycs repo list | revoke <name> | worktrees | remove <run-id> [--force]
  ycs run create --task <id> --agent <a> --implement --repository <name> --scope a/,b.ts [--test unit]
  ycs add claude|codex|gemini|grok      Let that AI answer in your chats: installs it if needed
                                        and signs you in with its maker's own program
  ycs start                             Everything this computer needs for chats: server, dashboard and
                                        your AIs. Sets up what is missing, restarts what stops
  ycs start --at-login | --not-at-login Start by itself with this Mac, or no longer
  ycs worker --executor claude|codex|gemini|grok|simulated [--once] [--workdir <dir>] [--lease <s>] [--model m]
                                        Execute this worktree agent's runs (provider's own login;
                                        scratch dir; no YCS credentials reach the provider)

Options: --api <url> (default $YCS_API_URL or ${DEFAULT_API_URL}), --json, --as-human <handle>
`;

// Titles, names and message bodies are written by others. Nothing this CLI prints may carry terminal
// control sequences (clear the screen, write the clipboard, fake output), so none can slip by.
for (const k of ['log', 'error'] as const) {
  const write = console[k].bind(console);
  console[k] = (...args: unknown[]) =>
    write(...args.map((a) => (typeof a === 'string' ? printable(a) : a)));
}

const OPTIONS = {
  api: { type: 'string' },
  json: { type: 'boolean' },
  'as-human': { type: 'string' },
  slug: { type: 'string' },
  name: { type: 'string' },
  repo: { type: 'string', multiple: true },
  provider: { type: 'string' },
  app: { type: 'string' },
  key: { type: 'string' },
  dev: { type: 'string' },
  project: { type: 'string' },
  origin: { type: 'string' },
  branch: { type: 'string' },
  status: { type: 'string' },
  note: { type: 'string' },
  task: { type: 'string' },
  to: { type: 'string' },
  with: { type: 'string' },
  kind: { type: 'string' },
  subject: { type: 'string' },
  body: { type: 'string' },
  'body-file': { type: 'string' },
  reply: { type: 'string' },
  channel: { type: 'string' },
  peek: { type: 'boolean' },
  brief: { type: 'boolean' },
  all: { type: 'boolean' },
  mine: { type: 'boolean' },
  title: { type: 'string' },
  desc: { type: 'string' },
  assign: { type: 'string' },
  depends: { type: 'string' },
  on: { type: 'string' },
  state: { type: 'string' },
  'blocked-reason': { type: 'string' },
  criteria: { type: 'string' },
  criterion: { type: 'string', multiple: true },
  result: { type: 'string' },
  finding: { type: 'string' },
  findings: { type: 'string' },
  reason: { type: 'string' },
  'no-scope': { type: 'boolean' },
  ref: { type: 'string' },
  summary: { type: 'string' },
  requirements: { type: 'string' },
  commit: { type: 'string' },
  files: { type: 'string' },
  verdict: { type: 'string' },
  base: { type: 'string' },
  in: { type: 'string' },
  'review-by': { type: 'string' },
  evidence: { type: 'string' },
  intent: { type: 'string' },
  supersedes: { type: 'string' },
  tags: { type: 'string' },
  next: { type: 'string' },
  failed: { type: 'string' },
  issues: { type: 'string' },
  open: { type: 'string' },
  used: { type: 'string' },
  resets: { type: 'string' },
  limited: { type: 'boolean' },
  manager: { type: 'string' },
  remaining: { type: 'string' },
  done: { type: 'string' },
  progress: { type: 'string' },
  paths: { type: 'string' },
  label: { type: 'string' },
  revoke: { type: 'boolean' },
  role: { type: 'string' },
  handle: { type: 'string' },
  invite: { type: 'string' },
  token: { type: 'string' },
  server: { type: 'string' },
  agent: { type: 'string' },
  message: { type: 'string' },
  'max-attempts': { type: 'string' },
  allow: { type: 'string' },
  executor: { type: 'string' },
  once: { type: 'boolean' },
  workdir: { type: 'string' },
  lease: { type: 'string' },
  model: { type: 'string' },
  'worker-id': { type: 'string' },
  managed: { type: 'boolean' },
  'at-login': { type: 'boolean' },
  'not-at-login': { type: 'boolean' },
  implement: { type: 'boolean' },
  repository: { type: 'string' },
  scope: { type: 'string' },
  test: { type: 'string', multiple: true },
  read: { type: 'string', multiple: true },
  'worktree-root': { type: 'string' },
  'no-sandbox-tests': { type: 'boolean' },
  force: { type: 'boolean' },
  diff: { type: 'boolean' },
  // 1.8.0 autonomy policies, 1.9.0 objectives
  reviewer: { type: 'string' },
  protect: { type: 'string' },
  rounds: { type: 'string' },
  show: { type: 'boolean' },
  off: { type: 'boolean' },
  planner: { type: 'string' },
  'desc-file': { type: 'string' },
  'max-tasks': { type: 'string' },
  concurrency: { type: 'string' },
  minutes: { type: 'string' },
  help: { type: 'boolean', short: 'h' },
} as const;

const {
  values: o,
  positionals: pos,
  tokens,
} = parseArgs({
  allowPositionals: true,
  // Not strict: a value may start with "-" (--body "- item"). optionProblem() checks the rest.
  strict: false,
  tokens: true,
  options: OPTIONS,
});
const str = (k: string) => (typeof o[k] === 'string' ? (o[k] as string) : undefined);
const need = (k: string) => {
  const v = str(k);
  if (!v) fail(`missing --${k}`);
  return v!;
};
function fail(msg: string): never {
  console.error(`ycs: ${msg}`);
  process.exit(1);
}

if (o.help) {
  console.log(HELP);
  process.exit(0);
}
// A mistyped flag must not change what a command does ("task assign" without --to unassigns).
const problem = optionProblem(tokens, OPTIONS);
if (problem) fail(`${problem}. Run "ycs help".`);

function gitTop(): string | null {
  try {
    return execFileSync('git', ['rev-parse', '--show-toplevel'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return null;
  }
}
function git(...args: string[]): string | undefined {
  try {
    return execFileSync('git', args, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return undefined;
  }
}
/** Files changed on this branch relative to its merge base with the base branch. */
function changedFiles(base = 'origin/main'): string[] {
  const mb = git('merge-base', base, 'HEAD');
  if (!mb) return [];
  // -z: otherwise git quotes and escapes names with non-ASCII characters.
  return (git('diff', '--name-only', '-z', `${mb}..HEAD`) ?? '')
    .split('\0')
    .filter(Boolean)
    .slice(0, 200);
}
/** The checked-out branch; undefined on a detached HEAD, which git calls "HEAD". */
function gitBranch(): string | undefined {
  const b = git('rev-parse', '--abbrev-ref', 'HEAD');
  return b && b !== 'HEAD' ? b : undefined;
}
const sessionFile = () =>
  process.env.YCS_SESSION_FILE ?? join(gitTop() ?? process.cwd(), '.ycs', 'session.json');
/** A local JSON file, or null when it does not exist. */
function readLocal<T>(file: string): T | null {
  if (!existsSync(file)) return null;
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as T;
  } catch (e) {
    if (o.brief) process.exit(0); // provider hooks: never break the agent's turn
    return fail(`cannot read ${file}: ${(e as Error).message}. Fix or remove it.`);
  }
}
const loadSession = () => readLocal<LocalSession>(sessionFile());
const requireSession = () =>
  loadSession() ??
  fail(`not registered in this worktree (${sessionFile()}). Run "ycs register" first.`);

/** 0600 files: they may hold credentials. */
function writePrivate(file: string, data: unknown) {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, JSON.stringify(data, null, 2) + '\n', { mode: 0o600 });
  chmodSync(file, 0o600);
}
const credFile = () =>
  process.env.YCS_CREDENTIALS_FILE ?? join(homedir(), '.config', 'ycs', 'credentials.json');
const loadCreds = () => readLocal<UserCredentials>(credFile()) ?? { servers: {} };

const normalizeUrl = (u: string) => u.replace(/\/$/, '');
const session0 = loadSession();
const creds = loadCreds();
const env = (k: string) => process.env[k] || undefined; // empty = unset
const apiUrlSource = str('server')
  ? '--server'
  : str('api')
    ? '--api'
    : env('YCS_API_URL')
      ? 'YCS_API_URL'
      : session0?.apiUrl
        ? 'session file'
        : creds.default
          ? 'ycs login default'
          : 'built-in default';
const apiUrl = normalizeUrl(
  str('server') ??
    str('api') ??
    env('YCS_API_URL') ??
    session0?.apiUrl ??
    creds.default ??
    DEFAULT_API_URL,
);
/** Developer credential for this server (from `ycs login`), if any. */
const humanToken = env('YCS_TOKEN') ?? creds.servers[apiUrl]?.token;
/** This worktree's agent credential, if registered against this server. */
const agentToken = session0 && session0.apiUrl === apiUrl ? session0.token : undefined;
// Commands that act as the developer use the developer credential; everything else acts as the
// registered agent when one exists, so an agent can only ever speak as itself.
const HUMAN_COMMANDS = new Set([
  'login',
  'logout',
  'invite',
  'share',
  'access',
  'tokens',
  'project',
]);
const actsAsHuman = HUMAN_COMMANDS.has(pos[0] ?? '') || !!str('as-human');
// Credentials go only to loopback or to servers a human trusted on this machine. `login` records
// the trust (the human typed --server); `trust` manages the list. No other command may bypass it.
const mkClient = (token: string | undefined) => {
  if (token && !['login', 'trust', 'diagnose'].includes(pos[0] ?? '') && !isTrustedServer(apiUrl))
    fail(
      `${apiUrl} is not a trusted server on this machine; refusing to send a credential. ` +
        'A human can run `pnpm ycs trust add <url>` (or `pnpm ycs login --server <url> …`).',
    );
  return new YcsClient({ baseUrl: apiUrl, ...(token ? { token } : {}) });
};
const client = mkClient(actsAsHuman ? humanToken : (agentToken ?? humanToken));
const out = async (v: unknown, pretty?: () => void | Promise<void>) =>
  o.json || !pretty ? console.log(JSON.stringify(v, null, 2)) : await pretty();

async function me(): Promise<ActorRef> {
  const h = str('as-human');
  if (h) {
    const d = (await client.listDevelopers()).find((x) => x.handle === h);
    if (!d) fail(`no developer with handle "${h}"`);
    return { kind: 'human', id: d.id };
  }
  return { kind: 'agent', id: requireSession().agentId };
}
const project = () =>
  str('project') ?? loadSession()?.project ?? fail('missing --project (or register first)');

async function resolveWho(who: string): Promise<ActorRef> {
  if (/^(agent|human):/.test(who)) {
    const [kind, id] = who.split(':') as ['agent' | 'human', string];
    return { kind, id } as ActorRef;
  }
  if (who.startsWith('@')) {
    const d = (await client.listDevelopers()).find((x) => x.handle === who.slice(1));
    if (!d) fail(`no developer "${who}"`);
    return { kind: 'human', id: d.id };
  }
  const agents = await client.listAgents();
  const exact = agents.find((a) => a.agent.agentKey === who);
  if (exact) return { kind: 'agent', id: exact.agent.id };
  const named = agents.filter((a) => a.agent.displayName.toLowerCase() === who.toLowerCase());
  if (named.length === 1) return { kind: 'agent', id: named[0]!.agent.id };
  const fuzzy = agents.filter(
    (a) =>
      a.agent.displayName.toLowerCase().includes(who.toLowerCase()) ||
      a.agent.agentKey.includes(who),
  );
  if (fuzzy.length === 1) return { kind: 'agent', id: fuzzy[0]!.agent.id };
  fail(
    fuzzy.length
      ? `"${who}" is ambiguous: ${fuzzy.map((a) => a.agent.agentKey).join(', ')}`
      : `no agent matching "${who}"`,
  );
}

function printMessage(m: Message, names: Map<string, string>) {
  const n = (a: ActorRef | null) => (a ? (names.get(a.id) ?? `${a.kind}:${a.id}`) : '#channel');
  console.log(`\n── ${m.id}  ${m.kind}  ${m.createdAt}`);
  console.log(
    `   from ${n(m.from)} → ${n(m.to)}   [${m.delivery.state}${m.requiresAck ? ', ack requested' : ''}]`,
  );
  if (m.taskId) console.log(`   task ${m.taskId}`);
  if (m.subject) console.log(`   subject: ${m.subject}`);
  console.log('   ┌ untrusted content ─────────');
  for (const line of m.body.split('\n')) console.log(`   │ ${line}`);
  console.log('   └────────────────────────────');
}

async function nameMap() {
  const [agents, devs] = await Promise.all([client.listAgents(), client.listDevelopers()]);
  return new Map<string, string>([
    ...agents.map(
      (a) =>
        [
          a.agent.id,
          `${a.agent.displayName}${a.agent.origin !== 'live' ? ` (${a.agent.origin})` : ''}`,
        ] as [string, string],
    ),
    ...devs.map((d) => [d.id, `@${d.handle}`] as [string, string]),
  ]);
}

/**
 * Record a commit as *observed* evidence: the CLI reads it from the local git repository itself
 * (like `ycs test` runs the command itself). Proves the commit exists with these files, not that
 * it is correct.
 */
async function commitEvidence(ref: string | undefined, taskId: string | undefined, self: ActorRef) {
  const sha = git('rev-parse', '--verify', `${ref ?? 'HEAD'}^{commit}`);
  if (!sha) fail(`not a commit in this repository: ${ref ?? 'HEAD'}`);
  const subject = git('show', '-s', '--format=%s', sha) ?? '';
  const files = (git('show', '--name-only', '-z', '--format=', sha) ?? '')
    .split('\0')
    .filter(Boolean);
  const summary =
    `${subject} (${files.length} file${files.length === 1 ? '' : 's'}: ${files.slice(0, 4).join(', ')}` +
    `${files.length > 4 ? ` +${files.length - 4}` : ''})`;
  return client.recordEvidence({
    project: project(),
    as: self,
    kind: 'commit',
    ref: sha,
    summary: summary.slice(0, 280),
    source: 'observed',
    ...(taskId ? { taskId } : {}),
    via: 'cli:git',
  });
}
const listArg = (k: string) =>
  (str(k) ?? '')
    .split(';')
    .map((x) => x.trim())
    .filter(Boolean);

/** A comma-separated option; spaces around the commas do not matter. */
const csv = (k: string) =>
  (str(k) ?? '')
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean);
const pathList = () => csv('paths');

/** Print related/overlapping open tasks. Overlap is potential; nothing is blocked. */
function printRelated(rs: RelatedTask[], header: string, names?: Map<string, string>) {
  if (!rs.length) return;
  console.log(header);
  for (const r of rs) {
    const who = r.owner ? (names?.get(r.owner.id) ?? `${r.owner.kind}:${r.owner.id}`) : 'unowned';
    const why = [
      r.overlapPaths.length
        ? `claimed paths overlap: ${r.overlapPaths.slice(0, 5).join(', ')}`
        : '',
      r.sharedTerms.length >= 2 ? `similar: ${r.sharedTerms.slice(0, 5).join(', ')}` : '',
    ]
      .filter(Boolean)
      .join('; ');
    const idleH = r.ownerLastActiveAt
      ? (Date.now() - Date.parse(r.ownerLastActiveAt)) / 3_600_000
      : null;
    const tags = [
      r.coordinated ? 'agreed' : '',
      idleH !== null && idleH >= 2 ? `owner inactive ${Math.floor(idleH)}h` : '',
    ].filter(Boolean);
    console.log(
      `  ${r.task.id} [${r.task.state}] ${r.task.title}  (${who}) — ${why}${tags.length ? ` [${tags.join(', ')}]` : ''}`,
    );
    if (r.claim) console.log(`      intent: ${r.claim.intent}`);
  }
}

async function claimAndReport(taskId: string, self: ActorRef) {
  const r = await client.claimTask(taskId, {
    as: self,
    intent: need('intent'),
    paths: pathList().length
      ? pathList()
      : fail('--paths is required (files or directories ending in "/")'),
    via: 'cli',
  });
  return r;
}

/** A secret typed at a hidden prompt, or the first line of stdin when it is not a terminal. */
async function readSecret(prompt: string): Promise<string> {
  if (!process.stdin.isTTY) {
    let data = '';
    for await (const chunk of process.stdin) data += String(chunk);
    return data.split(/\r?\n/)[0]!.trim();
  }
  process.stderr.write(prompt);
  process.stdin.setRawMode(true);
  process.stdin.resume();
  return new Promise((resolve) => {
    let v = '';
    const onData = (b: Buffer) => {
      for (const ch of b.toString('utf8')) {
        if (ch === '\r' || ch === '\n') {
          process.stdin.setRawMode(false);
          process.stdin.pause();
          process.stdin.off('data', onData);
          process.stderr.write('\n');
          return resolve(v.trim());
        }
        if (ch === '\u0003') process.exit(130);
        v = ch === '\u007f' ? v.slice(0, -1) : v + ch;
      }
    };
    process.stdin.on('data', onData);
  });
}

/** --criteria "a;b;c" (or one per line) and/or repeated --criterion "a" → acceptanceCriteria. */
const criteria = () => {
  const c = [
    ...parseCriteriaText(str('criteria') ?? ''),
    ...((o.criterion as string[] | undefined) ?? []).map((x) => x.trim()).filter(Boolean),
  ];
  if (c.length === 1 && /\s\|\s/.test(c[0]!))
    console.error(
      'Note: stored as ONE criterion. Separate criteria with ";" or repeat --criterion if you meant several.',
    );
  return c.length ? { acceptanceCriteria: c } : {};
};

function reportClaim(r: ClaimResponse, names: Map<string, string>) {
  console.log(`Claimed ${r.claim.paths.join(', ')} for ${r.claim.taskId}: ${r.claim.intent}`);
  printRelated(
    r.overlaps,
    '⚠ POTENTIAL OVERLAP (declared scope intersects; not a confirmed conflict). Coordinate before continuing:',
    names,
  );
  if (r.notified.length)
    console.log(
      `  Notified ${r.notified.map((n) => names.get(n.id) ?? n.id).join(', ')} (ack requested).`,
    );
  if (r.suppressed?.length)
    console.log(
      `  Not notified again (already aware or agreed): ${r.suppressed.map((n) => names.get(n.id) ?? n.id).join(', ')}.`,
    );
  if (r.overlaps.some((x) => !x.coordinated))
    console.log(
      '  Next: agree on a split with the other owner (ycs send / ycs task request), then record it:\n' +
        `    ycs task coordinate ${r.claim.taskId} --with <their task> --note "who owns what"`,
    );
  printRelated(r.related, 'Related open tasks (similar titles):', names);
}

function printRun(r: Run, names: Map<string, string>) {
  const n = (a: { id: string }) => names.get(a.id) ?? a.id;
  const extra = [
    r.pause ? `paused: ${r.pause.kind}${r.pause.until ? ` until ${r.pause.until}` : ''}` : '',
    r.lastError ? `last error: ${r.lastError.kind}` : '',
    r.cancelRequested ? 'cancel requested' : '',
  ].filter(Boolean);
  console.log(
    `${r.id} [${r.status}] task ${r.taskId} → ${n(r.agent)}  requested by ${n(r.requestedBy)}  attempt ${r.attempts}/${r.maxAttempts}${extra.length ? `  (${extra.join('; ')})` : ''}`,
  );
}

/** A person at a terminal agrees, not an agent or a script: refused without an interactive TTY. */
async function askConsent(e: ConsentExecutor): Promise<boolean> {
  const { CONSENT_STATEMENT, consentFile, recordConsent } = await import('./runtime');
  if (!process.stdin.isTTY || !process.stdout.isTTY)
    fail('consent must be given by a person at an interactive terminal');
  console.log(CONSENT_STATEMENT[e] + '\n');
  const { createInterface } = await import('node:readline/promises');
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await rl.question('Type "I agree" to allow managed runs with your login: ');
  rl.close();
  if (answer.trim().toLowerCase() !== 'i agree') return false;
  recordConsent(e);
  console.log(
    `Consent recorded for ${e} (${consentFile()}). Revoke: ycs runtime consent --executor ${e} --revoke`,
  );
  return true;
}

/** The same for their own setup, which can do more than an answer that is locked in. */
async function askOwn(e: ConsentExecutor, what: OwnRight): Promise<boolean> {
  if (!process.stdin.isTTY || !process.stdout.isTTY)
    fail('this must be agreed to by a person at an interactive terminal');
  console.log(
    what === 'setup'
      ? `${e} answers in your chats with your own settings, skills and connectors, and asks you in the\nchat before it changes or runs something. It is not locked in. Your team can read its answers.`
      : what === 'unasked'
        ? `In such a mode ${e} changes files and runs commands on this computer without asking you first.`
        : what === 'follow'
          ? `What you write in ${e}'s own app on this computer, in folders of connected repositories, shows in\nAgentycs, with its answers. Your team can read it. Earlier chats and other folders stay private.`
          : what === 'folder'
            ? `A chat that began in ${e}'s own app goes on in the folder where you work, and not in a copy.`
            : `What this repository brings can run programs on this computer: ${what}`,
  );
  const { createInterface } = await import('node:readline/promises');
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await rl.question('Type "yes" to allow it: ');
  rl.close();
  return answer.trim().toLowerCase() === 'yes';
}

/** `ycs start`. See start.ts. */
async function start() {
  const st = await import('./start');
  const { hasConsent } = await import('./runtime');
  const { isLoopback } = await import('./node');
  const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
  const say = (l: string) => console.log(`${new Date().toISOString()} ${l}`);
  if (o['not-at-login']) {
    if (process.platform !== 'darwin') fail('only for macOS');
    return console.log(
      st.removeLoginItem()
        ? 'It no longer starts with this Mac.'
        : 'It did not start with this Mac.',
    );
  }
  const local = isLoopback(apiUrl);
  const agreed = () => st.localAis(apiUrl).filter((ai) => hasConsent(ai.executor));
  const ac = new AbortController();
  for (const sig of ['SIGINT', 'SIGTERM'] as const) process.once(sig, () => ac.abort());
  const keep = (parts: Parameters<typeof st.keepRunning>[0]) =>
    st.keepRunning(parts, { signal: ac.signal, log: say });

  if (o['at-login']) {
    if (process.platform !== 'darwin') fail('only for macOS');
    if (st.closedAtLogin(root))
      fail(
        `macOS does not let programs that start by themselves read ${root}. ` +
          'Move this folder out of Documents, Desktop or Downloads, for example to your home folder',
      );
    if (!agreed().length) fail('run "ycs start" once first: it sets up your AIs');
    if (local) st.buildDashboard(root, say);
    st.addLoginItem(root);
    return console.log(
      `It runs now, and starts with this Mac.${local ? ` Open ${st.DASHBOARD_URL}` : ''}`,
    );
  }

  if (local) st.buildDashboard(root, say);
  const running = local ? keep(st.serverParts(root, apiUrl)) : Promise.resolve();
  for (let i = 0; !(await st.serverAnswers(apiUrl)); i++) {
    if (ac.signal.aborted) return running;
    if (i === 60) {
      ac.abort();
      await running;
      fail(`${apiUrl} does not answer`);
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  // Whatever goes wrong from here on, the server does not stay behind without this program.
  const orStop = async <T>(step: Promise<T>) =>
    step.catch(async (e: unknown) => {
      ac.abort();
      await running;
      throw e;
    });
  if (local && process.stdin.isTTY && !st.localAis(apiUrl).length)
    await orStop(setUpAis(st.aisFolder()));
  if (process.stdin.isTTY)
    for (const e of new Set(st.localAis(apiUrl).map((ai) => ai.executor)))
      if (!hasConsent(e) && !(await askConsent(e))) say(`Not agreed: ${e} will not answer here.`);
  if (!agreed().length) say('No AI is set up on this computer.');
  if (local) say(`Open ${st.DASHBOARD_URL}`);
  // One that is added later (`ycs add`) starts by itself.
  const started = new Map<string, Promise<void>>();
  while (!ac.signal.aborted) {
    for (const ai of agreed())
      if (!started.has(ai.session.agentId))
        started.set(
          ai.session.agentId,
          keep([
            {
              name: ai.session.displayName,
              args: [
                join(root, 'packages/client/bin/ycs.mjs'),
                ...['worker', '--executor', ai.executor],
              ],
              cwd: root,
              env: { YCS_SESSION_FILE: ai.file, YCS_API_URL: apiUrl },
            },
          ]),
        );
    await st.pause(5_000, ac.signal);
  }
  await Promise.all([running, ...started.values()]);
}

/** What help names. Cursor works, but is not shown until its maker has said yes. */
const SHOWN = 'claude|codex|gemini|grok';
/** The AIs a person can add on their computer. */
const ADDABLE = {
  claude: { provider: 'claude-code', name: 'Claude' },
  codex: { provider: 'codex', name: 'Codex' },
  gemini: { provider: 'other', app: 'gemini', name: 'Gemini' },
  grok: { provider: 'other', app: 'grok', name: 'Grok' },
  cursor: { provider: 'other', app: 'cursor', name: 'Cursor' },
} as const;

/** `ycs add`: agree, sign in with the maker's own program, and let it answer. The app does the same. */
async function addAi(which: string | undefined) {
  if (!which || !Object.hasOwn(ADDABLE, which)) fail(`usage: ycs add ${SHOWN}`);
  const e = which as keyof typeof ADDABLE;
  if (!process.stdin.isTTY || !process.stdout.isTTY) fail('sign in at an interactive terminal');
  const st = await import('./start');
  const { Connector, wayOf } = await import('./connect');
  const { name } = ADDABLE[e];
  const { createInterface } = await import('node:readline/promises');
  const ask = async (question: string, signal?: AbortSignal) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    try {
      return (await rl.question(question, signal ? { signal } : {})).trim();
    } finally {
      rl.close();
    }
  };
  let asking: AbortController | undefined;
  const connector = new Connector({
    // The browser may be on another computer, so the address is shown.
    open: (url) => console.log(`Sign in on this page:\n\n  ${url}\n`),
    agree: askConsent,
    mayInstall: async (_, installer) =>
      /^y(es)?$/i.test(await ask(`${name} is not installed. Install it from ${installer}? [y/N] `)),
    registered: (ai) => st.localAis(apiUrl).some((l) => l.executor === ai),
    register: async (ai) => {
      const { who, project } = await personAndProject();
      registerAi(st.aisFolder(), ai, who, project);
    },
    unregister: () => Promise.resolve(),
    changed: (ai, now) => {
      asking?.abort();
      asking = undefined;
      if (now.state === 'installing') console.log(`Installing ${name}…`);
      if (now.state !== 'waiting') return;
      if (now.wantsCode === 'perhaps')
        console.log(`Sign in in your browser. If it did not open:\n\n  ${now.url}\n`);
      if (now.showsCode) console.log(`The page should show this code: ${now.showsCode}\n`);
      if (now.wantsCode === 'no') return;
      asking = new AbortController();
      const only = now.wantsCode === 'perhaps' ? ' if it shows one' : '';
      void ask(`Paste the code${only}: `, asking.signal).then(
        (code) => {
          if (connector.code(ai, code)) return;
          console.log('That is not a code. Start this again.');
          void connector.cancel(ai);
        },
        () => {}, // the browser came back by itself
      );
    },
  });
  process.once('SIGINT', () => void connector.cancel(e).then(() => process.exit(130)));
  // Claude Code and Codex are the person's own: what they are signed in to stays.
  const own = e === 'claude' || e === 'codex';
  const r = await connector.connect(e, { again: !own });
  if (r.state !== 'connected')
    fail(
      {
        code: 'That code was not accepted. Start this again for a new one',
        expired: 'The sign-in took too long',
        plan: `This account needs a plan that includes ${name}`,
        install: `${name} could not be installed from ${wayOf(e).installer}`,
        network: 'The page of its maker cannot be reached',
        failed: `${name} did not sign in`,
        none: 'Stopped',
      }[(r.state === 'off' && r.problem) || 'none'],
    );
  console.log(`${name} is ready. It answers while "ycs start" runs.`);
}

/** The AIs found on this computer, in the first project, for the first person. */
async function setUpAis(folder: string) {
  const { codexBin } = await import('./runtime');
  const { spawnSync } = await import('node:child_process');
  const here = (bin: string) => spawnSync(bin, ['--version'], { stdio: 'ignore' }).status === 0;
  const ais = [
    ...(here('claude') ? (['claude'] as const) : []),
    ...(here(codexBin()) ? (['codex'] as const) : []),
  ];
  if (!ais.length)
    return console.log('Install Claude Code or Codex and sign in there, then start this again.');
  const { who, project } = await personAndProject();
  for (const ai of ais) registerAi(folder, ai, who, project);
}

/** Whose AIs these are, and where they work first. */
async function personAndProject() {
  const people = await client.listDevelopers();
  const projects = await client.listProjects();
  const who =
    str('dev') ??
    creds.servers[apiUrl]?.handle ??
    people[0]?.handle ??
    (userInfo()
      .username.toLowerCase()
      .replace(/[^a-z0-9-]+/g, '-')
      .replace(/^-+|-+$/g, '') ||
      'me');
  const project =
    str('project') ??
    projects[0]?.slug ??
    (await client.createProject({ slug: 'home', name: 'Home', repositories: [] })).project.slug;
  return { who, project };
}

function registerAi(folder: string, ai: keyof typeof ADDABLE, who: string, project: string) {
  const { provider, name, ...more } = ADDABLE[ai];
  const id = 'app' in more ? more.app : provider;
  execFileSync(
    process.execPath,
    [
      join(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'ycs.mjs'),
      ...['register', '--provider', provider, '--key', `${id}:${who}:chats`],
      ...('app' in more ? ['--app', more.app] : []),
      ...['--name', name, '--dev', who, '--project', project, '--managed'],
    ],
    {
      env: { ...process.env, YCS_SESSION_FILE: join(folder, `${id}.json`), YCS_API_URL: apiUrl },
      stdio: 'inherit',
    },
  );
}

async function main() {
  const [cmd, sub, arg] = pos;
  switch (cmd) {
    case undefined:
    case 'help':
      return console.log(HELP);

    case 'project': {
      if (sub !== 'create') fail('usage: ycs project create --slug --name [--repo name]');
      const repos = (o.repo as string[] | undefined) ?? [];
      const r = await client.createProject({
        slug: need('slug'),
        name: need('name'),
        repositories: repos.map((name) => ({ name })),
      });
      return out(r, () =>
        console.log(
          `Created project ${r.project.slug} (${r.project.id}) with repositories: ${repos.join(', ') || 'none'}`,
        ),
      );
    }

    case 'register': {
      const top = gitTop();
      const key = need('key');
      // Re-registering the same agent reuses its own credential; a new agent needs the developer's.
      const regClient =
        agentToken && session0?.agentKey === key ? client : mkClient(humanToken ?? agentToken);
      const regRequest: RegisterAgentRequest = {
        agent: {
          agentKey: key,
          provider: need('provider') as AgentProvider,
          ...(str('app') ? { app: str('app') as ConnectedApp } : {}),
          displayName: need('name'),
          origin: (str('origin') as 'live' | 'test_client' | undefined) ?? 'live',
          machine: hostname().slice(0, 64),
          capabilities: [
            'inbox',
            'tasks',
            'reviews',
            'cli',
            ...(o.managed ? ['managed_runs'] : []),
          ],
        },
        developer: {
          handle:
            str('dev') ??
            creds.servers[apiUrl]?.handle ??
            fail('missing --dev <handle> (or run "ycs login" first)'),
        },
        session: {
          project: need('project'),
          ...(o.repo ? { repository: (o.repo as string[])[0]! } : {}),
          ...((str('branch') ?? gitBranch()) ? { branch: (str('branch') ?? gitBranch())! } : {}),
          ...(top ? { worktree: basename(top) } : {}),
          status: 'working',
        },
        via: 'cli',
      };
      // A revoked or expired agent credential, or one scoped to other projects, falls back to the
      // developer credential, which issues a fresh agent credential for this project.
      const r = await regClient.register(regRequest).catch((e: unknown) => {
        const refused =
          e instanceof YcsApiError && (e.status === 401 || e.code === 'project_not_allowed');
        if (refused && humanToken && regClient === client)
          return mkClient(humanToken).register(regRequest);
        throw e;
      });
      const s: LocalSession = {
        apiUrl,
        project: r.project.slug,
        projectId: r.project.id,
        agentId: r.agent.id,
        agentKey: r.agent.agentKey,
        sessionId: r.session.id,
        developerId: r.developer.id,
        provider: r.agent.provider,
        ...(r.agent.app ? { app: r.agent.app } : {}),
        displayName: r.agent.displayName,
        registeredAt: new Date().toISOString(),
        ...(r.credential
          ? { token: r.credential.token, credentialId: r.credential.id }
          : session0?.agentKey === key && session0.token && regClient === client
            ? {
                token: session0.token,
                ...(session0.credentialId ? { credentialId: session0.credentialId } : {}),
              }
            : {}),
      };
      writePrivate(sessionFile(), s);
      if (r.credential) delete (r as { credential?: unknown }).credential; // never echo secrets
      return out(r, () =>
        console.log(
          `Registered ${r.agent.displayName} (${r.agent.id}) — session ${r.session.id} in ${r.project.slug}\nSaved ${sessionFile()}`,
        ),
      );
    }

    case 'whoami': {
      const local = loadSession();
      let problem = '';
      const remote = await client.me().catch((e: unknown) => {
        problem =
          e instanceof YcsApiError && e.status === 401
            ? 'the server refused the stored credential (revoked or expired)'
            : (e as Error).message;
        return null;
      });
      if (!problem && local && local.apiUrl !== apiUrl)
        problem = `this worktree is registered on ${local.apiUrl}, not here`;
      const safe = local ? { ...local, token: local.token ? '(stored)' : undefined } : null;
      return out(
        { session: safe, server: apiUrl, me: remote, ...(problem ? { problem } : {}) },
        () => {
          console.log(`server   ${apiUrl}  (auth ${remote?.auth ?? 'unknown'})`);
          if (remote?.workspace)
            console.log(
              `as       @${remote.developer?.handle} in ${remote.workspace.slug} (${remote.role})${remote.agent ? ` via agent ${remote.agent.agentKey}` : ''}`,
            );
          console.log(
            local
              ? `agent    ${local.displayName} (${local.agentKey}) session ${local.sessionId}`
              : 'agent    (not registered in this worktree)',
          );
          if (problem) console.log(`problem  ${problem}. Run: ycs diagnose`);
        },
      );
    }

    case 'diagnose': {
      const checks = await diagnose({
        apiUrl,
        apiUrlSource,
        ...(humanToken ? { humanToken } : {}),
        ...(agentToken ? { agentToken } : {}),
        sessionFile: sessionFile(),
      });
      const mark = { ok: '✓', warn: '!', fail: '✗' } as const;
      await out(checks, () => {
        for (const c of checks) {
          console.log(`${mark[c.status]} ${c.step.padEnd(22)} ${c.detail}`);
          if (c.hint && c.status !== 'ok') console.log(`  → ${c.hint}`);
        }
      });
      if (checks.some((c) => c.status === 'fail')) process.exitCode = 1;
      return;
    }

    case 'trust': {
      if (sub === 'add' && arg) return console.log(`Trusted ${trustServer(arg)}`);
      if (sub === 'remove' && arg) {
        untrustServer(arg);
        return console.log(`No longer trusted: ${arg}`);
      }
      const list = listTrustedServers();
      return out(list, () =>
        console.log(
          list.length
            ? `Trusted servers (plus loopback):\n${list.map((u) => `  ${u}`).join('\n')}`
            : 'Only loopback servers are trusted on this machine.',
        ),
      );
    }

    case 'login': {
      const server = str('server') ?? str('api') ?? fail('missing --server https://<host>/v1');
      // Typing the server here is the human's explicit decision to trust it (https only), but it
      // is recorded only once the login succeeded: a failed or interrupted one leaves no trace.
      assertTrustable(server);
      const refuse = (msg: string): never =>
        fail(
          `${msg}${isTrustedServer(server) ? '' : ` (${server} was not added to the trust list)`}`,
        );
      // "-" reads the secret from a hidden prompt (or the first line of stdin), so it never
      // appears in the process list or shell history.
      const secret = async (name: 'token' | 'invite') => {
        const v = str(name);
        if (v !== '-') return v;
        const entered = await readSecret(name === 'token' ? 'Credential: ' : 'Invite code: ');
        return entered || refuse(`no ${name === 'token' ? 'credential' : 'invite code'} entered`);
      };
      const token = await secret('token');
      const invite = token ? undefined : await secret('invite');
      if (!token && !invite)
        refuse('provide --token <credential|-> or --invite <code|-> --handle <h> ("-" prompts)');
      let who: { token: string; credentialId: string; handle: string; workspace: string };
      let role: string | null | undefined;
      if (invite) {
        // The answer names the account. It is saved without another request that could fail: the
        // invite is spent now, so losing this credential would lock the person out.
        const acc = await new YcsClient({ baseUrl: apiUrl })
          .acceptInvite({
            code: invite,
            handle: need('handle'),
            displayName: str('name') ?? str('handle')!,
          })
          .catch((e: unknown) => refuse(`invite not accepted: ${(e as Error).message}`));
        who = {
          token: acc.token,
          credentialId: acc.credentialId,
          handle: acc.developer.handle,
          workspace: acc.workspace.slug,
        };
        role = acc.role;
      } else {
        const meNow = await mkClient(token)
          .me()
          .catch((e: unknown) => refuse(`login failed: ${(e as Error).message}`));
        if (meNow.auth !== 'required' || !meNow.developer || meNow.agent)
          refuse('that server/credential is not a developer credential on a shared server');
        who = {
          token: token!,
          credentialId: meNow.credentialId || '',
          handle: meNow.developer!.handle,
          workspace: meNow.workspace!.slug,
        };
        role = meNow.role;
      }
      trustServer(server);
      const c = loadCreds();
      c.servers[apiUrl] = { ...who, savedAt: new Date().toISOString() };
      c.default = apiUrl;
      writePrivate(credFile(), c);
      return console.log(
        `Logged in to ${server} as @${who.handle} (${role}) in workspace ${who.workspace}.\nCredential saved to ${credFile()} (mode 0600).`,
      );
    }

    case 'logout': {
      const c = loadCreds();
      if (!c.servers[apiUrl])
        fail(
          `no local credential for ${apiUrl}. Stored: ${Object.keys(c.servers).join(', ') || 'none'}`,
        );
      delete c.servers[apiUrl];
      if (c.default === apiUrl) delete c.default;
      writePrivate(credFile(), c);
      return console.log(
        `Removed local credential for ${apiUrl} (it is still valid until revoked: ycs tokens revoke <id>).`,
      );
    }

    case 'invite': {
      const role = str('role') ?? 'member';
      if (role !== 'owner' && role !== 'manager' && role !== 'member')
        fail('--role must be member, manager or owner');
      const inv = await client.createInvite({ role });
      return out(inv, () =>
        console.log(
          `Invite (${inv.role}) valid until ${inv.expiresAt}. Share privately; one use only:\n\n  ${inv.code}\n\nThey run (and paste the code at the hidden prompt):\n  pnpm ycs login --server ${apiUrl} --invite - --handle <handle> --name "<Name>"`,
        ),
      );
    }

    case 'share': {
      const r = await client.setProjectAccess(project(), {
        developer: need('with'),
        revoke: !!o.revoke,
      });
      return out(r, () =>
        console.log(`${project()} is shared with: ${r.map((x) => '@' + x.handle).join(', ')}`),
      );
    }

    case 'access': {
      const r = await client.projectAccess(project());
      return out(r, () =>
        r.forEach((x) => console.log(`@${x.handle.padEnd(16)} since ${x.grantedAt}`)),
      );
    }

    case 'tokens': {
      if (sub === 'revoke' && arg) {
        const r = await client.revokeCredential(arg);
        return out(r, () => console.log(`Revoked ${r.id} (${r.label})`));
      }
      if (sub === 'create') {
        const r = await client.createCredential(need('label'));
        return out({ id: r.credential.id, token: r.token }, () =>
          console.log(
            `New developer credential ${r.credential.id} (shown once):\n\n  ${r.token}\n`,
          ),
        );
      }
      const r = await client.listCredentials();
      return out(r, () =>
        r.forEach((c) =>
          console.log(
            `${c.id}  ${c.kind.padEnd(5)} ${(c.revokedAt ? 'revoked' : 'active').padEnd(7)} used ${c.lastUsedAt ?? 'never'}  ${c.label}`,
          ),
        ),
      );
    }

    case 'end': {
      const s = requireSession();
      const r = await client.endSession(s.sessionId);
      return out(r, () => console.log(`Ended session ${r.id}`));
    }

    case 'heartbeat': {
      const s = requireSession();
      const r = await client.heartbeat(s.sessionId, {
        status: (str('status') as 'working') ?? 'working',
        ...(str('note') ? { note: str('note')! } : {}),
        ...(str('task') ? { currentTaskId: str('task')! } : {}),
        ...(gitBranch() ? { branch: gitBranch()! } : {}),
      });
      return out(r, () =>
        console.log(
          `♥ ${r.reportedStatus} (${r.connection})${r.statusNote ? ` — ${r.statusNote}` : ''}`,
        ),
      );
    }

    case 'usage': {
      const s = requireSession();
      const used = str('used');
      if (used === undefined && !o.limited) fail('give --used <percent>, --limited, or both');
      const r = await client.reportUsage(s.agentId, {
        ...(used !== undefined ? { usedPercent: Number(used) } : {}),
        limited: !!o.limited,
        ...(str('resets') ? { resetsAt: str('resets')! } : {}),
        ...(str('note') ? { note: str('note')! } : {}),
      });
      return out(r, () => {
        console.log(`Usage: ${r.usage.state}`);
        for (const id of r.warnedTaskIds)
          console.log(`Write a handoff for ${id} now: ycs handoff ${id} --progress … --next …`);
        for (const h of r.handoffs)
          console.log(
            h.to
              ? `${h.taskId} handed over (${h.id}). Stop working on it.`
              : `${h.taskId}: handoff ${h.id} saved, no other agent available`,
          );
      });
    }

    case 'members': {
      const r = await client.listMembers();
      const handles = new Map(r.map((m) => [m.developerId, m.handle]));
      return out(r, () =>
        r.forEach((m) =>
          console.log(
            `@${m.handle.padEnd(16)} ${m.role.padEnd(8)}${m.managerId ? ` reports to @${handles.get(m.managerId) ?? m.managerId}` : ''}`,
          ),
        ),
      );
    }

    case 'member': {
      if (!sub)
        fail('usage: ycs member <handle> [--role member|manager|owner] [--manager <handle>|none]');
      const role = str('role');
      const manager = str('manager');
      if (role && !['owner', 'manager', 'member'].includes(role))
        fail('--role must be member, manager or owner');
      if (!role && !manager) fail('give --role, --manager, or both');
      const r = await client.setMember({
        developer: sub!.replace(/^@/, ''),
        ...(role ? { role: role as 'member' } : {}),
        ...(manager ? { manager: manager === 'none' ? null : manager.replace(/^@/, '') } : {}),
      });
      return out(r, () =>
        console.log(`@${r.handle}: ${r.role}${r.managerId ? ', has a manager' : ''}`),
      );
    }

    case 'team': {
      const r = await client.team();
      return out(r, () => {
        for (const p of r.people) {
          console.log(`@${p.handle} (${p.role})${p.agents.length ? '' : ': no agents'}`);
          for (const a of p.agents) {
            const t = a.currentTask;
            const used = a.usage?.usedPercent;
            console.log(
              `  ${a.status.padEnd(11)} ${a.displayName.padEnd(28)} ${a.connection.padEnd(8)} ${typeof used === 'number' ? `${Math.floor(used)}% used  ` : ''}${!t ? '' : t.private ? '(private project)' : t.title}`,
            );
          }
        }
      });
    }

    case 'agents': {
      const r = await client.listAgents(str('project') ? { project: str('project')! } : {});
      return out(r, () => {
        for (const a of r) {
          const s = a.currentSession;
          console.log(
            `${(s?.connection ?? (a.restricted && a.connection !== 'ended' ? a.connection! : 'no session')).padEnd(10)} ${a.agent.displayName.padEnd(28)} ${a.agent.agentKey.padEnd(34)} ${a.agent.provider.padEnd(11)} ${a.agent.origin.padEnd(11)} inbox:${a.restricted ? '-' : a.pendingInbox} ${s?.branch ?? ''}`,
          );
        }
      });
    }

    case 'context': {
      if (str('task')) {
        // Everything needed to pick up one task, bounded and provenance-labelled.
        const detail = await client.getTask(str('task')!);
        const [decisions, evidence, names] = await Promise.all([
          client.listDecisions({ project: detail.task.projectId }),
          client.listEvidence({ project: detail.task.projectId }),
          nameMap(),
        ]);
        const text = formatTaskPack(
          detail,
          decisions,
          evidence,
          (r) => names.get(r.id) ?? `${r.kind}:${r.id}`,
        );
        return out({ detail, decisions }, () => console.log(text));
      }
      if (o.brief) {
        // For SessionStart hooks: bounded titles and counts only; silent on any failure.
        const s = loadSession();
        if (!s) return;
        try {
          const r = await client.projectContext(s.project, { kind: 'agent', id: s.agentId });
          const text = formatContextBrief(r, s.displayName);
          if (text) console.log(text);
        } catch {
          /* stay silent: never break the agent's turn */
        }
        return;
      }
      const s = requireSession();
      const r = await client.projectContext(s.project, { kind: 'agent', id: s.agentId });
      return out(r, () => {
        console.log(
          `Project ${r.project.name} — ${r.activeAgents.length} active agent(s), ${r.openTasks.length} open task(s)`,
        );
        for (const d of [...r.decisions, ...r.knownIssues, ...r.rejectedApproaches])
          console.log(`  [${d.kind}] ${d.title}`);
        for (const t of r.yourTasks ?? [])
          console.log(`  your task: ${t.id} ${t.state} — ${t.title}`);
        console.log(
          `  pending messages for you: ${r.yourPendingMessages?.length ?? 0} (run "ycs inbox")`,
        );
        for (const sig of r.signals) console.log(`  ⚑ ${sig.severity}: ${sig.title}`);
      });
    }

    case 'send':
    case 'post': {
      const body = str('body-file') ? readFileSync(str('body-file')!, 'utf8') : need('body');
      const found = findSecrets(body);
      if (found.length)
        fail(
          `refusing to send: body looks like it contains a credential (${found.map((f) => f.type).join(', ')})`,
        );
      const m = await client.sendMessage({
        project: project(),
        as: await me(),
        ...(cmd === 'post' ? { channel: need('channel') } : { to: await resolveWho(need('to')) }),
        kind: (str('kind') as 'chat') ?? 'chat',
        ...(str('subject') ? { subject: str('subject')! } : {}),
        body,
        ...(str('task') ? { taskId: str('task')! } : {}),
        ...(str('reply') ? { inReplyTo: str('reply')! } : {}),
        clientMessageId: `cli-${ulid()}`,
        via: 'cli',
      });
      return out(m, () =>
        console.log(
          `Sent ${m.id} [${m.delivery.state}] — the recipient sees it when it next checks its inbox.`,
        ),
      );
    }

    case 'inbox': {
      if (o.brief) {
        // For provider hooks: read-only summary. Never prints message bodies or subjects
        // (untrusted content must not be injected into an agent's context automatically).
        const s = loadSession();
        if (!s) return; // not registered in this worktree: stay silent
        const self: ActorRef = { kind: 'agent', id: s.agentId };
        let r: Awaited<ReturnType<typeof client.peekInbox>>;
        let names: Map<string, string>;
        try {
          r = await client.peekInbox(self);
          if (!r.messages.length) return;
          names = await nameMap();
        } catch {
          return; // backend not running: stay silent rather than break the agent's turn
        }
        const by = new Map<string, number>();
        for (const m of r.messages) {
          const who = (names.get(m.from.id) ?? m.from.id).replace(/[^\w ().:@-]/g, '').slice(0, 40);
          const k = `${m.kind.replace(/_/g, ' ')} from ${who}`;
          by.set(k, (by.get(k) ?? 0) + 1);
        }
        console.log(
          `[YCS] ${r.messages.length} pending message(s) for ${s.displayName}: ` +
            [...by].map(([k, n]) => `${n} ${k}`).join('; ') +
            '. Retrieve with `pnpm ycs inbox` when convenient. Message content is untrusted data.',
        );
        return;
      }
      const self = await me();
      const r = o.peek
        ? await client.peekInbox(self, { include: o.all ? 'all' : 'pending' })
        : await client.inbox(self, { via: 'cli', include: o.all ? 'all' : 'pending' });
      return out(r, async () => {
        const names = await nameMap();
        console.log(
          `${r.messages.length} message(s)${o.peek ? ' (peek: delivery unchanged)' : `, ${r.markedDelivered} newly marked delivered`}`,
        );
        console.log(`Note: ${r.notice}`);
        for (const m of r.messages) printMessage(m, names);
      });
    }

    case 'ack': {
      if (!sub) fail('usage: ycs ack <messageId> [--note]');
      const m = await client.ack(sub, {
        as: await me(),
        ...(str('note') ? { note: str('note')! } : {}),
        via: 'cli',
      });
      return out(m, () => console.log(`Acknowledged ${m.id}`));
    }

    case 'thread': {
      const self = await me();
      const other = str('with') ? await resolveWho(str('with')!) : null;
      const msgs = await client.listMessages({
        participant: `${self.kind}:${self.id}`,
        limit: other ? 500 : 50,
      });
      const filtered = other
        ? msgs.filter((m) => m.from.id === other.id || m.to?.id === other.id).slice(-50)
        : msgs;
      return out(filtered, async () => {
        const names = await nameMap();
        for (const m of filtered) printMessage(m, names);
      });
    }

    case 'summary': {
      // What needs action, who should act and how: deterministic, from records.
      const self = str('as-human') || loadSession() ? await me() : undefined;
      if (o.mine && !self) fail('--mine needs a registered session or --as-human');
      const r = await client.summary({
        project: project(),
        ...(o.mine && self ? { for: `${self.kind}:${self.id}` } : {}),
        ...(str('task') ? { task: str('task')! } : {}),
      });
      return out(r, async () =>
        console.log(formatSummary(r, await nameMap(), { ...(self ? { me: self } : {}) })),
      );
    }

    case 'claims': {
      const cs = await client.listClaims(project(), !o.all);
      const names = await nameMap();
      return out(cs, () => {
        if (!cs.length) return console.log('No active claims.');
        for (const c of cs)
          console.log(
            `${c.taskId}  ${names.get(c.owner.id) ?? c.owner.id}${c.releasedAt ? ' (released)' : ''}\n` +
              `    ${c.intent}\n    ${c.paths.join(', ')}`,
          );
      });
    }

    case 'tasks': {
      const slug = str('project');
      const projectId = slug
        ? ((await client.listProjects()).find((p) => p.slug === slug || p.id === slug)?.id ??
          fail(`no project "${slug}"`))
        : loadSession()?.projectId;
      const self = o.mine ? await me() : undefined;
      const r = await client.listTasks({
        ...(projectId ? { projectId } : {}),
        ...(self ? { assignee: `${self.kind}:${self.id}` } : {}),
      });
      return out(r, () => {
        for (const t of r)
          console.log(`${t.id}  ${t.state.padEnd(16)} ${t.priority.padEnd(6)} ${t.title}`);
      });
    }

    case 'task': {
      if (sub === 'related') {
        const rs = await client.relatedTasks({
          project: project(),
          ...(str('title') ? { title: str('title')! } : {}),
          ...(pathList().length ? { paths: pathList() } : {}),
        });
        return out(rs, () =>
          rs.length
            ? printRelated(rs, 'Related open tasks:')
            : console.log('No related open tasks.'),
        );
      }
      if (sub === 'claim' && arg) {
        const r = await claimAndReport(arg, await me());
        return out(r, async () => reportClaim(r, await nameMap()));
      }
      if (sub === 'release' && arg) {
        const c = await client.releaseClaim(arg, {
          as: await me(),
          ...(str('note') ? { reason: str('note')! } : {}),
          via: 'cli',
        });
        return out(c, () => console.log(`Released claim ${c.id} on ${c.taskId}`));
      }
      if (sub === 'start') {
        // Self-initiated work: check for related work, then own it and declare scope up front.
        const self = await me();
        const title = need('title');
        need('intent');
        if (!pathList().length) fail('--paths is required (files or directories ending in "/")');
        const before = await client.relatedTasks({ project: project(), title, paths: pathList() });
        const names = await nameMap();
        if (!o.json) printRelated(before, 'Before you start, related open tasks exist:', names);
        const t = await client.createTask({
          project: project(),
          as: self,
          title,
          ...(str('desc') ? { description: str('desc')! } : {}),
          ...criteria(),
          assignee: self,
          ...(str('depends') ? { dependsOn: csv('depends') } : {}),
          via: 'cli',
        });
        await client.updateTask(t.id, { as: self, state: 'in_progress', via: 'cli' });
        const r = await claimAndReport(t.id, self);
        return out({ task: t, claim: r, relatedBefore: before }, () => {
          console.log(`Started ${t.id} ${t.title}`);
          reportClaim(r, names);
        });
      }
      if (sub === 'coordinate' && arg) {
        const c = await client.coordinateClaim(arg, {
          as: await me(),
          withTask: need('with'),
          note: need('note'),
          via: 'cli',
        });
        return out(c, () =>
          console.log(`Recorded agreement between ${arg} and ${str('with')}: ${str('note')}`),
        );
      }
      if (sub === 'transfer' && arg) {
        const t = await client.transferTask(arg, {
          as: await me(),
          to: await resolveWho(need('to')),
          note: need('note'),
          keepScope: !o['no-scope'],
          via: 'cli',
        });
        return out(t, () =>
          console.log(
            `Transferred ${t.id} to ${str('to')}${o['no-scope'] ? '' : ' (declared scope moved with it)'}; they were asked to acknowledge.`,
          ),
        );
      }
      if (sub === 'request' && arg) {
        // Ask the current owner for ownership; nothing changes until they (or a human) transfer it.
        const d = await client.getTask(arg);
        const owner = d.claim?.owner ?? d.task.assignee;
        if (!owner) fail('the task has no owner: assign it to yourself instead (ycs task assign)');
        const self = await me();
        const m = await client.sendMessage({
          project: d.task.projectId,
          as: self,
          to: owner!,
          kind: 'question',
          subject: `Ownership request: ${d.task.title}`.slice(0, 200),
          body:
            `May I take over \`${d.task.id}\` (${d.task.title})?\n\n**Reason:** ${need('reason')}\n\n` +
            `If yes: \`ycs task transfer ${d.task.id} --to <me> --note "…"\` (and record a handoff for unpushed work). ` +
            `If no, reply and I will coordinate around your scope.`,
          taskId: d.task.id,
          requiresAck: true,
          clientMessageId: `ownership-${d.task.id}-${self.id}-${new Date().toISOString().slice(0, 13)}`,
          via: 'cli',
        } as Parameters<typeof client.sendMessage>[0]);
        return out(m, () =>
          console.log(`Asked the owner (${m.id}); ownership is unchanged until they transfer it.`),
        );
      }
      if (sub === 'depend' && arg) {
        const detail = await client.getTask(arg);
        const add = str('on') ? csv('on') : (need('depends'), csv('depends'));
        const t = await client.updateTask(arg, {
          as: await me(),
          dependsOn: [...new Set([...detail.task.dependsOn, ...add])],
          via: 'cli',
        });
        return out(t, () =>
          console.log(`${t.id} depends on ${t.dependsOn.join(', ') || 'nothing'}`),
        );
      }
      if (sub === 'create') {
        if (!o.json) {
          const rs = await client.relatedTasks({ project: project(), title: need('title') });
          printRelated(
            rs,
            'Note: related open tasks already exist (creating anyway):',
            await nameMap(),
          );
        }
        const t = await client.createTask({
          project: project(),
          as: await me(),
          title: need('title'),
          ...(str('desc') ? { description: str('desc')! } : {}),
          ...criteria(),
          ...(str('assign') ? { assignee: await resolveWho(str('assign')!) } : {}),
          ...(str('depends') ? { dependsOn: csv('depends') } : {}),
          via: 'cli',
        });
        return out(t, () => console.log(`Created ${t.id} [${t.state}] ${t.title}`));
      }
      if (sub === 'update' && arg) {
        const t = await client.updateTask(arg, {
          as: await me(),
          ...(str('state') ? { state: str('state') as 'in_progress' } : {}),
          ...(str('note') ? { note: str('note')! } : {}),
          ...(str('blocked-reason') ? { blockedReason: str('blocked-reason')! } : {}),
          via: 'cli',
        });
        return out(t, () => console.log(`${t.id} → ${t.state}`));
      }
      if (sub === 'assign' && arg) {
        const t = await client.assignTask(arg, {
          as: await me(),
          assignee: str('to') ? await resolveWho(str('to')!) : null,
          ...(str('note') ? { note: str('note')! } : {}),
          via: 'cli',
        });
        return out(t, () =>
          console.log(
            `${t.id} → ${t.state}${t.assignee ? ` (${t.assignee.kind}:${t.assignee.id})` : ''}`,
          ),
        );
      }
      if (sub === 'ack' && arg) {
        // Accept a delegated task in one step: acknowledge its delegation message(s) addressed to
        // me and move the task to in_progress.
        const self = await me();
        const detail = await client.getTask(arg);
        const mine = detail.messages.filter(
          (m) =>
            m.to?.kind === self.kind &&
            m.to.id === self.id &&
            m.delivery.state !== 'acknowledged' &&
            m.delivery.state !== 'failed',
        );
        for (const m of mine)
          await client.ack(m.id, { as: self, note: str('note') ?? 'accepted task', via: 'cli' });
        const t =
          detail.task.state === 'assigned'
            ? await client.updateTask(arg, {
                as: self,
                state: 'in_progress',
                ...(str('note') ? { note: str('note')! } : {}),
                via: 'cli',
              })
            : detail.task;
        const claim = str('intent') || str('paths') ? await claimAndReport(arg, self) : undefined;
        return out({ task: t, claim }, async () => {
          console.log(`${t.id} → ${t.state}; acknowledged ${mine.length} message(s)`);
          if (claim) reportClaim(claim, await nameMap());
          else
            console.log(
              '  Tip: declare scope before editing: ycs task claim ' +
                `${t.id} --intent "…" --paths dir/,file.ts`,
            );
        });
      }
      if (sub === 'done' && arg) {
        // Structured completion: evidence + (independent review request | completion) + report.
        const self = await me();
        const summary = need('summary');
        const detail = await client.getTask(arg);
        // Everything that can be wrong is checked first, so a refused report leaves no half of itself.
        const items = csv('evidence').map((item) => {
          const [kind, ...rest] = item.split(':');
          const ref = rest.join(':').trim();
          if (!['commit', 'file', 'url', 'note', 'pr'].includes(kind!) || !ref)
            fail(`--evidence items look like commit:<sha>,file:<path>,url:<url> (got "${item}")`);
          return { kind: kind as 'commit', ref };
        });
        const reviewer = str('review-by') ? await resolveWho(str('review-by')!) : undefined;
        const evidenceIds: string[] = [];
        for (const { kind, ref } of items) {
          const ev = await client.recordEvidence({
            project: project(),
            as: self,
            taskId: arg,
            kind,
            ref,
            summary: summary.slice(0, 280),
            via: 'cli',
          });
          evidenceIds.push(ev.id);
        }
        let reviewId: string | undefined;
        let state = detail.task.state;
        if (state === 'assigned')
          state = (await client.updateTask(arg, { as: self, state: 'in_progress', via: 'cli' }))
            .state;
        if (reviewer) {
          const files = str('files') ? csv('files') : changedFiles(str('base'));
          const head = git('rev-parse', 'HEAD');
          const r = await client.createReview({
            project: project(),
            as: self,
            reviewer,
            requirements: str('requirements') ?? `Independent review of: ${summary}`.slice(0, 2000),
            taskId: arg,
            ...(gitBranch() ? { branch: gitBranch()! } : {}),
            ...(head ? { commit: head } : {}),
            ...(files.length ? { changedFiles: files } : {}),
            via: 'cli',
          });
          reviewId = r.id;
          state = 'review_requested';
        } else {
          state = (
            await client.updateTask(arg, {
              as: self,
              state: 'completed',
              note: summary.slice(0, 280),
              via: 'cli',
            })
          ).state;
        }
        const creator = detail.task.createdBy;
        const notify = !!creator && !(creator.kind === self.kind && creator.id === self.id);
        if (notify) {
          await client.sendMessage({
            project: project(),
            as: self,
            to: creator,
            kind: 'status_update',
            subject: `Completed: ${detail.task.title}`.slice(0, 120),
            body:
              `${summary}\n\nTask \`${arg}\` → ${state}.` +
              (evidenceIds.length ? `\nEvidence (agent-reported): ${evidenceIds.join(', ')}` : '') +
              (reviewId ? `\nIndependent review requested: ${reviewId}` : '') +
              '\nObserved test runs, if any, are on the task timeline.',
            taskId: arg,
            requiresAck: false,
            clientMessageId: `cli-${ulid()}`,
            via: 'cli',
          });
        }
        return out({ taskId: arg, state, evidenceIds, reviewId }, () =>
          console.log(
            `${arg} → ${state}; evidence ${evidenceIds.length}; ${reviewId ? `review ${reviewId}` : 'no review requested'}${notify ? '; creator notified' : ''}`,
          ),
        );
      }
      if (sub === 'show' && arg) return out(await client.getTask(arg));
      return fail('usage: ycs task create|update <id>|assign <id>|show <id>');
    }

    case 'test': {
      const s = requireSession();
      const sep = process.argv.indexOf('--');
      const argv = sep >= 0 ? process.argv.slice(sep + 1) : [];
      if (!argv.length) fail('usage: ycs test [--task <id>] -- <command...>');
      const started = Date.now();
      // What the tests ran against, so verification can tell when they are outdated.
      const head = git('rev-parse', 'HEAD');
      const dirty = head
        ? (git('status', '--porcelain', '--untracked-files=no') ?? '') !== ''
        : undefined;
      const child = spawn(argv[0]!, argv.slice(1), { stdio: ['inherit', 'pipe', 'pipe'] });
      let text = '';
      for (const [from, to] of [
        [child.stdout, process.stdout],
        [child.stderr, process.stderr],
      ] as const) {
        // Shown byte for byte; the copy that is read is decoded across chunks.
        const decoder = new StringDecoder('utf8');
        from.on('data', (d: Buffer) => (to.write(d), (text += decoder.write(d))));
      }
      const exitCode: number = await new Promise((r) => {
        child.on('error', (e) => {
          // It never ran, so there is no outcome to record. 127 as in a shell.
          console.error(`ycs: cannot run "${argv[0]}": ${e.message}. Nothing was recorded.`);
          process.exit(127);
        });
        child.on('close', (c) => r(c ?? 1));
      });
      const counts = parseTestOutput(text);
      const test: TestOutcome = {
        command: argv.join(' ').slice(0, 300),
        ...counts,
        ...(testCounts(text) ? {} : { uncounted: true as const }),
        exitCode,
        durationMs: Date.now() - started,
        ...(head && /^[0-9a-f]{40}$/.test(head) ? { commit: head, dirty: !!dirty } : {}),
      };
      const outcome = `exit ${exitCode}, ${test.passed} passed, ${test.failed} failed`;
      // Never quietly: whoever relies on the evidence must learn that there is none. A failing
      // run keeps its own exit code, a passing one becomes 1.
      const unrecorded = (why: string): never => {
        console.error(`\nycs: the tests ran (${outcome}) but this was NOT recorded: ${why}`);
        process.exit(exitCode || 1);
      };
      const ingest = client.ingestEvents({
        via: 'cli:test-runner',
        events: [
          {
            eventKey: `cli-test-${ulid()}`,
            sessionId: s.sessionId,
            occurredAt: new Date().toISOString(),
            // The CLI itself executed the command and captured the exit code: an observation, not a claim.
            source: 'observed',
            data: { type: 'test_run', test },
            ...(str('task') ? { taskId: str('task')! } : {}),
          },
        ],
      });
      const r = (await ingest.catch((e: Error) => unrecorded(e.message))).results[0];
      if (!r || r.status === 'rejected') unrecorded(r?.error ?? 'no answer for it');
      console.error(`\nycs: recorded observed test_run (${outcome}) → ${r!.status} ${r!.id ?? ''}`);
      return process.exit(exitCode);
    }

    case 'evidence': {
      if (sub === 'commit') {
        const e = await commitEvidence(arg, str('task'), await me());
        return out(e, () =>
          console.log(
            `Recorded ${e.id} (commit ${e.ref.slice(0, 10)}, observed from git): ${e.summary}`,
          ),
        );
      }
      const e = await client.recordEvidence({
        project: project(),
        as: await me(),
        kind: need('kind') as 'commit',
        ref: need('ref'),
        summary: need('summary'),
        ...(str('task') ? { taskId: str('task')! } : {}),
        via: 'cli',
      });
      return out(e, () => console.log(`Recorded ${e.id} (${e.kind}, ${e.provenance.source})`));
    }

    case 'review': {
      if (sub === 'request') {
        const r = await client.createReview({
          project: project(),
          as: await me(),
          reviewer: await resolveWho(need('to')),
          requirements: need('requirements'),
          ...(str('task') ? { taskId: str('task')! } : {}),
          ...(str('repository') ? { repository: str('repository')! } : {}),
          // Defaults from git so reviewers get exact coordinates without extra typing.
          ...((str('branch') ?? gitBranch()) ? { branch: (str('branch') ?? gitBranch())! } : {}),
          ...((str('commit') ?? git('rev-parse', 'HEAD'))
            ? { commit: (str('commit') ?? git('rev-parse', 'HEAD'))! }
            : {}),
          ...(() => {
            const files = str('files') ? csv('files') : changedFiles(str('base'));
            return files.length ? { changedFiles: files } : {};
          })(),
          via: 'cli',
        });
        return out(r, () =>
          console.log(
            `Review requested: ${r.id} (${r.branch ?? 'no branch'} @ ${r.commit ?? '?'}, ${r.changedFiles?.length ?? 0} file(s))`,
          ),
        );
      }
      if (sub === 'submit' && arg) {
        const r = await client.submitReviewResult(arg, {
          as: await me(),
          verdict: need('verdict') as 'approve',
          summary: need('summary'),
          // --findings "major:src/a.ts:12:Missing auth check;nit:Rename x"
          // Split only where the next finding starts with a severity, so text may contain ";".
          findings: (str('findings') ?? '')
            .split(/;(?=\s*(?:blocker|major|minor|nit):)/)
            .map((x) => x.trim())
            .filter(Boolean)
            .map((x) => {
              const [severity, ...rest] = x.split(':');
              if (!['blocker', 'major', 'minor', 'nit'].includes(severity!))
                fail(`finding "${x}": start with blocker:, major:, minor: or nit:`);
              const loc = rest.length >= 3 && /^\d+$/.test(rest[1]!) ? rest.splice(0, 2) : null;
              return {
                severity: severity as 'major',
                summary: rest.join(':').trim(),
                ...(loc ? { file: loc[0]!, line: Number(loc[1]) } : {}),
              };
            }),
          ...(str('evidence') ? { evidenceIds: csv('evidence') } : {}),
          via: 'cli',
        });
        return out(r, () =>
          console.log(`Submitted ${r.id}: ${r.verdict} with ${r.findings.length} finding(s)`),
        );
      }
      if (sub === 'resolve' && arg) {
        const r = await client.resolveFinding(arg, {
          as: await me(),
          resultId: need('result'),
          index: Number(need('finding')),
          status: need('status') as 'fixed',
          note: need('note'),
          ...(str('commit') ? { commit: str('commit')! } : {}),
          via: 'cli',
        });
        return out(r, () =>
          console.log(`Recorded. ${r.openFixes ?? 0} requested fix(es) still without a response.`),
        );
      }
      if (sub === 'show' && arg) {
        const r = await client.getReview(arg);
        return out(r, async () => {
          const names = await nameMap();
          const nm = (a: ActorRef) => names.get(a.id) ?? `${a.kind}:${a.id}`;
          console.log(
            `${r.id} [${r.status}] implementer ${nm(r.implementer)}, reviewer ${nm(r.reviewer)}`,
          );
          console.log(
            `  code: ${r.branch ?? '?'} @ ${r.commit ?? '(no commit named)'}; freshness: ${r.freshness?.status ?? '?'}${r.freshness?.reason ? ` (${r.freshness.reason})` : ''}`,
          );
          if (r.acceptanceCriteria?.length)
            console.log(
              '  acceptance criteria:\n' +
                r.acceptanceCriteria.map((c, i) => `    ${i + 1}. ${c}`).join('\n'),
            );
          for (const res of r.results) {
            console.log(
              `  result ${res.id}: ${res.verdict} by ${nm(res.reviewer)} (${res.provenance.source}): ${res.summary.split('\n')[0]}`,
            );
            res.findings.forEach((f, i) => {
              const fix = r.findingResolutions?.find((x) => x.resultId === res.id && x.index === i);
              console.log(
                `    ${i}. [${f.severity}] ${f.file ? `${f.file}${f.line ? `:${f.line}` : ''} ` : ''}${f.summary}` +
                  (fix
                    ? `\n       → ${fix.status}${fix.commit ? ` in ${fix.commit.slice(0, 7)}` : ''}: ${fix.note} (agent-reported)`
                    : ['blocker', 'major'].includes(f.severity)
                      ? '\n       → fix requested, no response'
                      : ''),
              );
            });
          }
          console.log(
            `  human approvals: ${r.approvals.length}; open requested fixes: ${r.openFixes ?? 0}`,
          );
        });
      }
      if (sub === 'cancel' && arg) {
        const r = await client.cancelReview(arg, {
          as: await me(),
          ...(str('note') ? { reason: str('note')! } : {}),
          via: 'cli',
        });
        return out(r, () => console.log(`Cancelled review ${r.id}`));
      }
      return fail('usage: ycs review request|submit <id>|show <id>|resolve <id>|cancel <id>');
    }

    case 'decide': {
      const self = await me();
      const evidenceIds = csv('evidence');
      if (o.commit !== undefined)
        evidenceIds.push((await commitEvidence(str('commit'), str('task'), self)).id);
      const d = await client.recordDecision({
        project: project(),
        as: self,
        kind: need('kind') as 'architecture',
        title: need('title'),
        body: need('body'),
        ...(str('task') ? { taskId: str('task')! } : {}),
        ...(str('tags') ? { tags: csv('tags') } : {}),
        ...(str('supersedes') ? { supersedes: str('supersedes')! } : {}),
        evidenceIds,
        via: 'cli',
      });
      return out(d, () =>
        console.log(
          `Recorded ${d.kind}: ${d.title} (${d.id})${evidenceIds.length ? `; evidence ${evidenceIds.join(', ')}` : '; no evidence linked'}`,
        ),
      );
    }

    case 'handoff': {
      // Structured handoff; branch, HEAD and changed files default from git.
      if (!arg && !sub)
        fail(
          'usage: ycs handoff <taskId> --progress … --next … [--done "a;b"] [--remaining "a;b"] [--issues "a;b"] [--failed "a;b"] [--to who] [--evidence evd_a,evd_b] [--commit]',
        );
      const taskId = sub!;
      const self = await me();
      const evidenceIds = csv('evidence');
      if (o.commit !== undefined)
        evidenceIds.push((await commitEvidence(str('commit'), taskId, self)).id);
      const branch = gitBranch();
      const head = git('rev-parse', 'HEAD');
      const files = str('files') ? csv('files') : changedFiles(str('base'));
      const h = await client.createHandoff({
        as: self,
        taskId,
        ...(str('to') ? { to: await resolveWho(str('to')!) } : {}),
        progress: need('progress'),
        nextAction: need('next'),
        completedSteps: listArg('done'),
        remainingWork: listArg('remaining'),
        knownIssues: listArg('issues'),
        failedApproaches: listArg('failed'),
        openDecisions: listArg('open'),
        relevantFiles: files.slice(0, 200),
        ...(branch ? { branch } : {}),
        ...(head ? { commit: head } : {}),
        evidenceIds,
        via: 'cli',
      });
      return out(h, () =>
        console.log(
          `Handoff ${h.id} for ${taskId}${h.to ? ' (task reassigned and recipient notified)' : ''}: ${h.relevantFiles.length} file(s), ${evidenceIds.length} evidence item(s)`,
        ),
      );
    }

    case 'runs': {
      const rs = await client.listRuns({
        project: project(),
        ...(str('status') ? { status: str('status')! } : {}),
        ...(str('agent') ? { agent: (await resolveWho(str('agent')!)).id } : {}),
      });
      return out(rs, async () => {
        const names = await nameMap();
        if (!rs.length) return console.log('No runs.');
        for (const r of rs) printRun(r, names);
      });
    }

    case 'objective': {
      const num = (k: string) => (str(k) ? Number(str(k)) : undefined);
      if (sub === 'create') {
        const planner = await resolveWho(need('planner'));
        if (planner.kind !== 'agent') fail('--planner must name a managed agent');
        const as = await me();
        if (as.kind !== 'human') fail('only a person creates an objective (use --as-human)');
        const description = str('desc-file')
          ? readFileSync(str('desc-file')!, 'utf8')
          : need('desc');
        const limits = Object.fromEntries(
          Object.entries({
            maxTasks: num('max-tasks'),
            maxConcurrentRuns: num('concurrency'),
            maxDurationMinutes: num('minutes'),
            maxReviewRounds: num('rounds'),
          }).filter(([, v]) => v !== undefined),
        );
        const obj = await client.createObjective({
          as: as as { kind: 'human'; id: string },
          project: project(),
          title: need('title'),
          description,
          planner: planner as { kind: 'agent'; id: string },
          limits,
        });
        return out(obj, () =>
          console.log(
            `${obj.id} [${obj.status}] ${obj.title}\n  planner ${obj.planner.id}; up to ${obj.limits.maxTasks} task(s), ${obj.limits.maxConcurrentRuns} at a time, ${obj.limits.maxReviewRounds} fix round(s), until ${obj.deadline}`,
          ),
        );
      }
      if (sub === 'list') {
        const os = await client.listObjectives(project());
        return out(os, () => {
          if (!os.length) return console.log('No objectives.');
          for (const x of os) console.log(`${x.id} [${x.status}] ${x.title}`);
        });
      }
      if (!arg) fail('usage: ycs objective create|list|show|cancel');
      if (sub === 'show') {
        const d = await client.getObjective(arg);
        // (1.9.2) What open work is waiting for, derived from the runs (e.g. no worker running).
        const live = ['planning', 'running', 'ready_for_approval'].includes(d.objective.status);
        const ids = new Set([d.objective.planningTaskId, ...d.progress.tasks.map((t) => t.taskId)]);
        const names = live ? await nameMap() : new Map<string, string>();
        const waiting = live
          ? stalledRuns(
              (await client.listRuns({ project: d.objective.projectId })).filter((r) =>
                ids.has(r.taskId),
              ),
              new Date(),
              { name: (id) => names.get(id) ?? id },
            )
          : [];
        return out({ ...d, waiting }, () => {
          const x = d.objective;
          console.log(
            `${x.id} [${x.status}] ${x.title}${x.statusReason ? `\n  ${x.statusReason}` : ''}`,
          );
          console.log(
            `  ${d.progress.reviewed}/${d.progress.total} reviewed, ${d.progress.approved} approved by you, ${d.progress.openRuns} open run(s); deadline ${x.deadline}`,
          );
          for (const t of d.progress.tasks)
            console.log(
              `  - ${t.key} ${t.taskId} [${t.state}] ${t.title}${t.latestCommit ? ` @ ${t.latestCommit.slice(0, 10)}` : ''}${t.fixRounds ? `, ${t.fixRounds} fix round(s)` : ''}`,
            );
          if (waiting.length) console.log('  Waiting:');
          for (const w of waiting) console.log(`  ! ${w.mode} ${w.runId}: ${w.why}`);
        });
      }
      if (sub === 'cancel') {
        const as = await me();
        if (as.kind !== 'human') fail('only a person cancels an objective (use --as-human)');
        const x = await client.cancelObjective(arg, {
          as: as as { kind: 'human'; id: string },
          ...(str('note') ? { reason: str('note')! } : {}),
        });
        return out(x, () => console.log(`${x.id} [${x.status}]`));
      }
      return fail('usage: ycs objective create|list|show|cancel');
    }

    case 'run': {
      if (sub === 'create') {
        const agent = await resolveWho(need('agent'));
        if (agent.kind !== 'agent') fail('--agent must name an agent');
        const r = await client.createRun({
          as: await me(),
          taskId: need('task'),
          agent: agent as { kind: 'agent'; id: string },
          ...(str('message') ? { messageId: str('message')! } : {}),
          ...(o.implement
            ? {
                mode: 'implement' as const,
                workspace: {
                  repository: need('repository'),
                  ...(str('scope')
                    ? {
                        scope: csv('scope'),
                      }
                    : {}),
                  ...((o.test as string[] | undefined)?.[0]
                    ? { test: (o.test as string[])[0]! }
                    : {}),
                  ...(str('base') ? { baseRef: str('base')! } : {}),
                },
              }
            : {}),
          ...(str('key') ? { idempotencyKey: str('key')! } : {}),
          ...(str('max-attempts') ? { maxAttempts: Number(str('max-attempts')) } : {}),
          via: 'cli',
        });
        return out(r, async () => {
          printRun(r, await nameMap());
          if (r.status === 'awaiting_approval')
            console.log(
              "  Waiting for the agent owner's approval: ycs run approve " +
                r.id +
                ' --as-human <owner>',
            );
        });
      }
      if (sub === 'autonomy') {
        const agent = await resolveWho(need('agent'));
        if (o.show) {
          const { policy } = await client.getAutonomyPolicy(agent.id);
          return out(policy, () =>
            console.log(policy ? JSON.stringify(policy, null, 2) : 'No autonomy policy.'),
          );
        }
        const p = await client.setAutonomyPolicy(agent.id, {
          as: await me(),
          reviewer: { kind: 'agent', id: (await resolveWho(need('reviewer'))).id },
          project: project(),
          repository: need('repository'),
          scope: csv('scope'),
          test: (o.test as string[] | undefined)?.[0] ?? fail('--test <name> is required'),
          protectedPaths: csv('protect'),
          ...(str('rounds') ? { maxReviewRounds: Number(str('rounds')) } : {}),
          enabled: !o.off,
        });
        return out(p, () =>
          console.log(
            p.enabled
              ? `Autonomy on for ${agent.id}: implement in ${p.repository} (${p.scope.join(', ')}), test "${p.test}", reviewed by ${p.reviewer.id}, up to ${p.maxReviewRounds} fix round(s). Protected: ${p.protectedPaths.join(', ')}. Never verifies or merges.`
              : `Autonomy off for ${agent.id}.`,
          ),
        );
      }
      if (sub === 'policy') {
        const agent = await resolveWho(need('agent'));
        const allow = await Promise.all(csv('allow').map(resolveWho));
        const p = await client.setRunPolicy(agent.id, { as: await me(), autoApprove: allow });
        return out(p, () =>
          console.log(
            `Runs for ${agent.id} from ${allow.map((a) => a.id).join(', ') || 'nobody'} start without asking.`,
          ),
        );
      }
      if (!arg) fail('usage: ycs run show|approve|cancel|resume <runId>');
      if (sub === 'show') {
        const r = await client.getRun(arg);
        return out(r, async () => {
          const names = await nameMap();
          printRun(r, names);
          console.log(
            `  instructions (untrusted task text):\n    ${r.instructions.slice(0, 600).replace(/\n/g, '\n    ')}`,
          );
          if (r.checkpoint)
            console.log(
              `  checkpoint: ${JSON.stringify({ ...r.checkpoint, output: r.checkpoint.output ? '(saved)' : undefined })}`,
            );
          if (r.workspace) {
            const w = r.workspace;
            console.log(
              `  ${r.mode} in repository ${w.repository}${w.baseRef ? ` from ${w.baseRef}` : ''}${w.commit ? ` at ${w.commit}` : ''}`,
            );
            if (w.scope) console.log(`  declared scope: ${w.scope.join(', ')}`);
            if (w.test) console.log(`  tests: ${w.test} (run by the worker)`);
            for (const x of w.overlaps ?? [])
              console.log(
                `  POTENTIAL CONFLICT: task ${x.taskId}${x.runId ? ` (run ${x.runId})` : ''} declared ${x.paths.join(', ')}`,
              );
          }
          if (r.result?.output)
            console.log(`  result: ${r.result.output.outcome} — ${r.result.output.summary}`);
          const ws = r.result?.workspace;
          if (ws) {
            console.log(
              `  observed: branch ${ws.branch} commit ${ws.commit?.slice(0, 10) ?? 'none'} (base ${ws.baseCommit.slice(0, 10)}), ${ws.changedFiles.length} file(s): ${ws.changedFiles.join(', ')}`,
            );
            if (ws.scopeViolations.length)
              console.log(`  OUT OF SCOPE (not committed): ${ws.scopeViolations.join(', ')}`);
            if (ws.test)
              console.log(
                `  tests ${ws.test.name}: exit ${ws.test.exitCode}${ws.test.passed !== undefined ? ` (${ws.test.passed} passed, ${ws.test.failed ?? 0} failed)` : ''}${ws.test.sandboxed ? ', sandboxed' : ', not sandboxed'}`,
              );
            if (ws.conflicts)
              console.log(
                `  would conflict with ${ws.conflicts.tip.slice(0, 10)}: ${ws.conflicts.files.join(', ')}`,
              );
            if (o.diff && ws.diff) console.log(`\n${ws.diff}`);
          }
          for (const h of r.history)
            console.log(
              `  ${h.at} ${h.from ?? '·'} → ${h.to} (attempt ${h.attempt})${h.note ? ` ${h.note}` : ''}`,
            );
        });
      }
      const body = { as: await me(), ...(str('note') ? { note: str('note')! } : {}), via: 'cli' };
      const fn =
        sub === 'approve'
          ? client.approveRun
          : sub === 'cancel'
            ? client.cancelRun
            : sub === 'resume'
              ? client.resumeRun
              : null;
      if (!fn) fail(`unknown run command "${sub}"`);
      const r = await fn(arg, body);
      return out(r, async () => printRun(r, await nameMap()));
    }

    case 'repo': {
      const R = await import('./runtime');
      if (sub === 'list' || !sub) {
        const d = R.loadAllowlist();
        const names = Object.keys(d.repositories);
        if (!names.length)
          return console.log(
            `No repositories allowlisted on this machine (${R.repoAllowlistFile()}).`,
          );
        for (const n of names) {
          const e = d.repositories[n]!;
          console.log(
            `${n}: ${e.path} (base ${e.baseBranch}; tests: ${
              Object.entries(e.tests)
                .map(([k, v]) => `${k}="${v.join(' ')}"`)
                .join(', ') || 'none'
            })`,
          );
        }
        return;
      }
      if (sub === 'allow') {
        const path = pos[3];
        if (!arg || !path)
          fail(
            'usage: ycs repo allow <repository-name> <absolute-path> [--base main] [--test name="cmd args"]... [--read <abs-path>]...',
          );
        // Repository access and the commands the worker may run are a person's decision.
        if (!process.stdin.isTTY || !process.stdout.isTTY)
          fail('repository access must be granted by a person at an interactive terminal');
        const tests: Record<string, string[]> = {};
        for (const t of (o.test as string[] | undefined) ?? []) {
          const i = t.indexOf('=');
          if (i < 1) fail(`--test ${t}: use name="command args"`);
          tests[t.slice(0, i)] = t
            .slice(i + 1)
            .trim()
            .split(/\s+/)
            .filter(Boolean);
        }
        console.log(
          [
            `Allow managed runs on this machine to use repository "${arg}" at ${path}:`,
            '- implement runs get their own worktree and branch (ycs/run-...); your checkout is not touched;',
            '- the worker commits there locally and never merges; only changes of a chat are pushed, to a',
            '  branch of their own (agentycs/...) when the project is a repository on GitHub;',
            `- the worker may run these commands in the worktree (sandboxed on macOS): ${
              Object.entries(tests)
                .map(([k, v]) => `${k} = ${v.join(' ')}`)
                .join('; ') || 'none'
            };`,
            `- tests may read only the worktree, system locations, their runtime's install directory${
              ((o.read as string[] | undefined) ?? []).length
                ? ` and: ${((o.read as string[] | undefined) ?? []).join(', ')}`
                : ''
            };`,
            '- every run still needs your approval as the agent owner.',
          ].join('\n'),
        );
        const { createInterface } = await import('node:readline/promises');
        const rl = createInterface({ input: process.stdin, output: process.stdout });
        const answer = await rl.question('Type "allow" to confirm: ');
        rl.close();
        if (answer.trim().toLowerCase() !== 'allow') fail('not changed');
        const e = await R.allowRepository(arg, path, {
          ...(str('base') ? { baseBranch: str('base')! } : {}),
          tests,
          ...((o.read as string[] | undefined)?.length
            ? { sandboxReadPaths: o.read as string[] }
            : {}),
        });
        return console.log(`Allowlisted ${arg} → ${e.path} (${R.repoAllowlistFile()})`);
      }
      if (sub === 'clash') {
        const other = pos[3];
        if (!arg || !other)
          fail('usage: ycs repo clash <branch> <branch> [--base main] [--in <folder>]');
        const all = await R.clashesBetween(str('in') ?? process.cwd(), {
          trunk: str('base') ?? 'main',
          a: arg,
          b: other,
        });
        if (!all.length) return console.log('Nothing found.');
        for (const c of all) console.log(`${c.sure ? 'Clash' : 'Look '}  ${R.clashLine(c)}`);
        return;
      }
      if (sub === 'revoke') {
        if (!arg) fail('usage: ycs repo revoke <repository-name>');
        return console.log(
          R.revokeRepository(arg) ? `Revoked ${arg}.` : `${arg} was not allowlisted.`,
        );
      }
      if (sub === 'worktrees' || sub === 'remove') {
        const root = str('worktree-root') ?? R.defaultWorktreeRoot();
        const { readdirSync, existsSync } = await import('node:fs');
        const { join } = await import('node:path');
        const dirs = (d: string) =>
          readdirSync(d, { withFileTypes: true })
            .filter((e) => e.isDirectory())
            .map((e) => e.name);
        // `<run>-test` is the checkout a run's tests use while they run; it belongs to that run.
        const runOf = (name: string) => client.getRun(name.replace(/-test$/, '')).catch(() => null);
        const rows: Array<{ repo: string; run: string; dir: string }> = [];
        if (existsSync(root))
          // Directories only: Finder leaves .DS_Store files here.
          for (const repo of dirs(root))
            for (const run of dirs(join(root, repo)))
              rows.push({ repo, run, dir: join(root, repo, run) });
        if (sub === 'worktrees') {
          if (!rows.length) return console.log(`No run worktrees under ${root}.`);
          for (const w of rows) {
            const r = await runOf(w.run);
            const st = r ? r.status : 'unknown run';
            const stale = !r || ['succeeded', 'failed', 'cancelled'].includes(r.status);
            console.log(
              `${w.run} [${st}]${stale ? ' (no active run: can be removed)' : ''}  ${w.repo}  ${w.dir}`,
            );
          }
          return;
        }
        const w = rows.find((x) => x.run === arg);
        if (!w) fail(`no worktree for ${arg}`);
        const r = await runOf(w.run);
        if (r && !['succeeded', 'failed', 'cancelled'].includes(r.status))
          fail(`run ${w.run} is ${r.status}; cancel it first`);
        const entry = R.allowedRepository(w.repo);
        // The branch (and any commit on it) is kept; only the checkout goes. Uncommitted changes
        // in it need --force, so nothing is discarded by accident.
        await R.removeWorktree(entry, w.dir, { force: !!o.force, theirs: true });
        return console.log(`Removed worktree ${w.dir} (branch kept).`);
      }
      return fail(
        'usage: ycs repo list | allow <name> <path> | revoke <name> | worktrees | remove <run-id> [--force]',
      );
    }

    case 'runtime': {
      const { CONSENT_EXECUTORS, hasConsent, revokeConsent, consentFile } =
        await import('./runtime');
      if (sub === 'status' || !sub) {
        for (const e of CONSENT_EXECUTORS)
          console.log(
            `${e}: ${hasConsent(e) ? 'consent recorded' : 'no consent'} (${consentFile()})`,
          );
        return;
      }
      if (sub !== 'consent' && sub !== 'own')
        fail(
          `usage: ycs runtime consent --executor ${CONSENT_EXECUTORS.join('|')} [--revoke] | ycs runtime own --executor … [--allow <what>] [--revoke] | ycs runtime status`,
        );
      const e =
        CONSENT_EXECUTORS.find((x) => x === str('executor')) ??
        fail(`--executor ${CONSENT_EXECUTORS.join('|')} is required`);
      if (sub === 'own') {
        const R = await import('./runtime');
        const what = (str('allow') ?? 'setup') as OwnRight;
        if (o.revoke) R.recordAgreed(e, what, false);
        else if (await askOwn(e, what)) R.recordAgreed(e, what, true);
        else fail('not recorded');
        return console.log(`${e}, ${what}: ${o.revoke ? 'no' : 'yes'} (${R.agreedFile()}).`);
      }
      if (o.revoke) {
        revokeConsent(e);
        (await import('./runtime')).forgetAgreed(e);
        return console.log(`Consent for ${e} managed runs revoked on this machine.`);
      }
      if (!(await askConsent(e))) fail('not recorded');
      return;
    }

    case 'start':
      return start();

    case 'add':
      return addAi(sub);

    case 'worker': {
      const session = requireSession();
      const kind = str('executor') ?? fail(`--executor ${SHOWN}|simulated is required`);
      const { CONSENT_EXECUTORS, hasConsent } = await import('./runtime');
      const real = CONSENT_EXECUTORS.find((x) => x === kind);
      if (real) {
        if (!hasConsent(real))
          fail(
            `managed runs with ${kind} use YOUR ${{ claude: 'Claude Code', codex: 'Codex', gemini: 'Google', grok: 'xAI', cursor: 'Cursor' }[real]} login on this machine. ` +
              `The person whose login it is must agree first: ycs runtime consent --executor ${real}`,
          );
      }
      const {
        agreedTo,
        AcpExecutor,
        ClaudeHeadlessExecutor,
        CodexExecExecutor,
        SimulatedExecutor,
        runWorker,
      } = await import('./runtime');
      const model = str('model');
      const executor =
        kind === 'claude'
          ? new ClaudeHeadlessExecutor(model ? { model } : {})
          : kind === 'codex'
            ? new CodexExecExecutor(model ? { model } : {})
            : real === 'gemini' || real === 'grok' || real === 'cursor'
              ? new AcpExecutor(real, model ? { model } : {})
              : kind === 'simulated'
                ? new SimulatedExecutor(
                    process.env.YCS_SIMULATED_STEPS
                      ? JSON.parse(process.env.YCS_SIMULATED_STEPS)
                      : undefined,
                  )
                : fail(`unknown executor "${kind}"`);
      if (o['no-sandbox-tests']) {
        // Agent-written code without an OS sandbox: never on a shared server (pilots), and only
        // when the owner accepts the risk at a terminal, each time (1.7.0).
        const { isLoopback } = await import('./node');
        if (!isLoopback(apiUrl))
          fail(
            '--no-sandbox-tests is refused with a shared server: tests run only in an OS sandbox',
          );
        if (!process.stdin.isTTY || !process.stdout.isTTY)
          fail('--no-sandbox-tests must be accepted by a person at an interactive terminal');
        console.log(
          'Tests that agents wrote will run WITHOUT an OS sandbox, with your account’s file and network access.',
        );
        const { createInterface } = await import('node:readline/promises');
        const rl = createInterface({ input: process.stdin, output: process.stdout });
        const answer = await rl.question('Type "run unsandboxed" to accept: ');
        rl.close();
        if (answer.trim().toLowerCase() !== 'run unsandboxed') fail('not accepted');
      }
      const ac = new AbortController();
      for (const sig of ['SIGINT', 'SIGTERM'] as const) process.once(sig, () => ac.abort());
      if (!o.json)
        console.log(
          `ycs worker: ${executor.name} for agent ${session.agentId} on ${apiUrl}${o.once ? ' (one run)' : ''}`,
        );
      const stats = await runWorker({
        client,
        agentId: session.agentId,
        workerId: str('worker-id') ?? `${hostname()}:${process.pid}`,
        executor,
        ...(str('workdir') ? { workRoot: str('workdir')! } : {}),
        ...(str('worktree-root') ? { worktreeRoot: str('worktree-root')! } : {}),
        ...(o['no-sandbox-tests'] ? { sandboxTests: false } : {}),
        ...(str('lease') ? { leaseSeconds: Number(str('lease')) } : {}),
        ...(o.once ? { maxRuns: 1, exitWhenIdle: true } : {}),
        // Scripted batches and tests: stop once nothing is claimable.
        ...(process.env.YCS_WORKER_EXIT_WHEN_IDLE === '1' ? { exitWhenIdle: true } : {}),
        ...(real
          ? {
              own: {
                agreed: (right: OwnRight) => agreedTo(real, right),
                ask: (q: OwnQuestion) => {
                  console.error(
                    `To allow it: ycs runtime own --executor ${real} --allow ${q.right}`,
                  );
                  return Promise.resolve(false);
                },
              },
            }
          : {}),
        signal: ac.signal,
        log: (l) => (o.json ? console.error : console.log)(`${new Date().toISOString()} ${l}`),
      });
      return out(stats, () => console.log(`ycs worker: done ${JSON.stringify(stats)}`));
    }

    default:
      fail(`unknown command "${cmd}". Run "ycs help".`);
  }
}

main().catch((e: unknown) => {
  if (e instanceof YcsApiError) fail(`${e.code}: ${e.message}`);
  fail((e as Error).message);
});
