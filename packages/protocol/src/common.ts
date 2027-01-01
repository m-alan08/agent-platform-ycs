import { z } from 'zod';
import { PROTOCOL_MAJOR } from './version';

// ---------------------------------------------------------------------------
// Identifiers
// ---------------------------------------------------------------------------

/** Prefixes for server-assigned identifiers. IDs are `${prefix}_${26-char time-sortable id}`. */
export const ID_PREFIX = {
  project: 'prj',
  repository: 'rep',
  developer: 'dev',
  agent: 'agt',
  session: 'ses',
  event: 'evt',
  conversation: 'cnv',
  message: 'msg',
  task: 'tsk',
  assignment: 'asn',
  handoff: 'hnd',
  evidence: 'evd',
  review: 'rvw',
  reviewResult: 'rvr',
  approval: 'apr',
  decision: 'dcn',
  correlation: 'cor',
  workspace: 'wsp',
  credential: 'crd',
  invite: 'inv',
  claim: 'clm',
  run: 'run',
  objective: 'obj',
  chat: 'cht',
  chatMessage: 'chm',
  file: 'fil',
  memory: 'mry',
  question: 'qst',
  handover: 'hov',
  guideLine: 'gdl',
  computer: 'cmp',
  schedule: 'sch',
} as const;
export type IdKind = keyof typeof ID_PREFIX;

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/** Time-sortable 26-char identifier (ULID layout). Works in Node and browsers. */
export function ulid(now: number = Date.now()): string {
  let time = '';
  let t = now;
  for (let i = 0; i < 10; i++) {
    time = CROCKFORD[t % 32] + time;
    t = Math.floor(t / 32);
  }
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  let rand = '';
  for (let i = 0; i < 16; i++) rand += CROCKFORD[bytes[i]! % 32];
  return time + rand;
}

export function newId(kind: IdKind): string {
  return `${ID_PREFIX[kind]}_${ulid()}`;
}

export const idOf = (kind: IdKind) =>
  z
    .string()
    .regex(new RegExp(`^${ID_PREFIX[kind]}_[0-9A-HJKMNP-TV-Z]{26}$`), `expected a ${kind} id`);

export const ProjectId = idOf('project');
export const RepositoryId = idOf('repository');
export const DeveloperId = idOf('developer');
export const AgentId = idOf('agent');
export const SessionId = idOf('session');
export const EventId = idOf('event');
export const ConversationId = idOf('conversation');
export const MessageId = idOf('message');
export const TaskId = idOf('task');
export const HandoffId = idOf('handoff');
export const EvidenceId = idOf('evidence');
export const ReviewRequestId = idOf('review');
export const ReviewResultId = idOf('reviewResult');
export const DecisionId = idOf('decision');

/** Correlation IDs link related records (a request, its replies, the task and review it spawned). */
export const CorrelationId = z
  .string()
  .min(4)
  .max(64)
  .regex(/^[A-Za-z0-9_.:-]+$/);

/** Client-supplied idempotency key. Same key + same sender => same record, never a duplicate. */
export const IdempotencyKey = z
  .string()
  .min(8)
  .max(128)
  .regex(/^[A-Za-z0-9_.:/-]+$/);

export const Timestamp = z.string().datetime({ offset: true });
export const SchemaVersion = z.literal(PROTOCOL_MAJOR);

// ---------------------------------------------------------------------------
// Actors and provenance
// ---------------------------------------------------------------------------

export const ActorKind = z.enum(['agent', 'human', 'system']);
export type ActorKind = z.infer<typeof ActorKind>;

/** Any participant. Humans are developers (dev_*), agents are agt_*, system is the server itself. */
export const ActorRef = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('agent'), id: AgentId }),
  z.object({ kind: z.literal('human'), id: DeveloperId }),
  z.object({ kind: z.literal('system'), id: z.literal('system') }),
]);
export type ActorRef = z.infer<typeof ActorRef>;

export const actorKey = (a: ActorRef): string => `${a.kind}:${a.id}`;
export const sameActor = (a: ActorRef | null | undefined, b: ActorRef | null | undefined) =>
  !!a && !!b && a.kind === b.kind && a.id === b.id;

/**
 * Where a fact came from. This is the core honesty mechanism of the protocol.
 *
 * - observed:       collected mechanically by an adapter/collector from real tool activity
 *                   (hook events, exit codes, git objects). Not composed by a model.
 * - agent_reported: an assertion made by an agent ("I finished", "tests pass"). Unverified.
 * - human_entered:  entered by a human through the dashboard or CLI.
 * - system_derived: computed by this server from other records (e.g. coordination signals).
 *
 * The server cannot cryptographically prove an adapter's "observed" claim; it records which
 * component made it (`via`) so the claim is auditable.
 */
export const ProvenanceSource = z.enum([
  'observed',
  'agent_reported',
  'human_entered',
  'system_derived',
]);
export type ProvenanceSource = z.infer<typeof ProvenanceSource>;

export const Provenance = z.object({
  source: ProvenanceSource,
  reportedBy: ActorRef,
  /** The component that submitted the record, e.g. "cli", "dashboard", "mcp:codex", "hooks:claude-code". */
  via: z.string().min(1).max(64),
});
export type Provenance = z.infer<typeof Provenance>;

/**
 * Whether a participant is a real working agent, a transport test client, or seeded demo data.
 * Dashboards MUST render non-live origins distinctly. Demo data lives in a separate database.
 */
export const DataOrigin = z.enum(['live', 'test_client', 'demo']);
export type DataOrigin = z.infer<typeof DataOrigin>;

// ---------------------------------------------------------------------------
// Safe value helpers
// ---------------------------------------------------------------------------

/** Repository-relative file path. Absolute paths, home paths and parent traversal are rejected. */
export const RepoPath = z
  .string()
  .min(1)
  .max(400)
  .refine(
    (p) =>
      !p.startsWith('/') &&
      !p.startsWith('~') &&
      !/^[A-Za-z]:[\\/]/.test(p) &&
      !p.split(/[\\/]/).includes('..'),
    'must be a repository-relative path without ".." segments',
  );

export const GitSha = z.string().regex(/^[0-9a-f]{7,40}$/, 'expected a git commit sha');
/**
 * A branch as git itself would take it (1.26.0), since the name goes to git on a person's computer.
 * Not the start of an option ("-x"), not a range or a place in a log ("a..b", "@{-1}"), no part that
 * begins with "." or ends in ".lock", no control character.
 */
export const BranchName = z
  .string()
  .min(1)
  .max(200)
  .regex(
    // eslint-disable-next-line no-control-regex
    /^(?![-./])(?!@$)(?!.*(?:\.\.|@\{|\/\/|\/\.|\.lock(?:\/|$)))[^\s~^:?*[\\\x00-\x1f\x7f]+(?<![./])$/,
    'invalid branch name',
  );
export const Slug = z
  .string()
  .min(2)
  .max(64)
  .regex(/^[a-z0-9][a-z0-9-]*$/, 'lowercase letters, digits, dashes');
export const ShortText = z.string().max(280);
export const Title = z.string().trim().min(1).max(200);
export const LongText = z.string().max(20_000);

/** Query-string boolean: accepts true/false/1/0 (z.coerce.boolean would treat "false" as true). */
export const QueryBool = z.preprocess(
  (v) =>
    v === 'true' || v === '1' || v === true
      ? true
      : v === 'false' || v === '0' || v === false
        ? false
        : v,
  z.boolean(),
);

export const ListOf = <T extends z.ZodTypeAny>(t: T, max = 200) => z.array(t).max(max);

/**
 * Acceptance criteria typed as text: one per line (a leading "-", "*", "•" or "1." is dropped);
 * a single line may also separate criteria with ";". Empty items are dropped. Validation of the
 * count (20) and length (280) stays with the request schemas.
 */
export function parseCriteriaText(text: string): string[] {
  return text
    .split(/\r?\n|;/)
    .map((l) => l.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, '').trim())
    .filter(Boolean);
}
