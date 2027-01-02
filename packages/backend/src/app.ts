import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { buildSummary } from './services/summary';
import {
  advanceForTask,
  afterCodeChange,
  afterOwnershipChange as objectiveAfterOwnershipChange,
  cancelObjective,
  createObjective,
  expireOverdueObjectives,
  nextObjectiveDeadline,
  getObjective,
  listObjectives,
} from './services/objectives';
import { afterReviewResult, getAutonomyPolicy, setAutonomyPolicy } from './services/autonomy';
import {
  approveRun,
  cancelRun,
  claimRun,
  completeRun,
  getRunRecord,
  getRun,
  heartbeatRun,
  reportLive,
  listRuns,
  pauseRun,
  reapExpiredRuns,
  requestRun,
  requestRunForDelegation,
  requestRunForHandoff,
  requestRunForReview,
  suspendLeasedRuns,
  renewAfterDowntime,
  reportSpent,
  reportedBefore,
  owe,
  resumeRun,
  setRunPolicy,
} from './services/runs';
import {
  claimTask,
  coordinateClaim,
  listClaims,
  relatedTasks,
  releaseClaim,
  transferTask,
} from './services/claims';
import { join } from 'node:path';
import { repoRoot } from './config';
import { assertIsolatedDb } from './safety';
import { createServer } from 'node:http';
import { ZodError, z } from 'zod';
import {
  type ApiError,
  ClaimRunRequest,
  RunOrdersRequest,
  type ClaimRunResponse,
  type ReportLiveRequest,
  type ReportPartsRequest,
  type ReportUsageResponse,
  type Run,
  API_PREFIX,
  LEASE_HEADER,
  RefKeys,
  SendMessageRequest,
  MAX_FILE_BYTES,
  PROTOCOL_VERSION,
  filesOfPart,
} from '@ycs/protocol';
import {
  ackMessage,
  failMessage,
  listConversations,
  listMessages,
  readInbox,
  sendMessage,
} from '@ycs/messaging';
import { listDecisions, listHandoffs, recordDecision } from '@ycs/memory';
import {
  type Ctx,
  type Principal,
  AppError,
  Db,
  accessibleProjectIds,
  readsChatsOf,
  acknowledgeNotice,
  addMember,
  authenticate,
  isKnownCredential,
  consumeInvite,
  createInvite,
  currentPrincipal,
  doc,
  forbidden,
  TransactionLost,
  forgetBeforeUpdate,
  founderNotice,
  getWorkspace,
  issueCredential,
  listCredentials,
  listMembers,
  markInviteUsed,
  membershipsOf,
  notFound,
  principalForCredential,
  requestScope,
  revokeCredential,
  setMember,
  unauthorized,
} from '@ycs/storage';
import {
  AcceptInviteRequest,
  CreateCredentialRequest,
  CreateInviteRequest,
  type Developer,
  type Me,
  IngestEventsRequest,
  SetMemberRequest,
  newId,
} from '@ycs/protocol';
import {
  FailureLimiter,
  StreamTickets,
  bindActor,
  guardEventSessions,
  guardInbox,
  guardParams,
  guardReferences,
  sanitize,
} from './auth-http';
import { EventBus } from './bus';
import type { GithubAppConfig } from './config';
import { type AppModule, type ModuleDeps, isAsync } from './module';
import { markForPush, nextPush, pushAgain, reportPush, waitsForPush } from './services/pushes';
import { joining, organizationOf } from './identity/joining';
import { issueOfChat } from './identity/issues';
import { askWhoKnows, whoKnows } from './services/who-knows';
import { identityModule } from './identity/routes';
import { dashboardSession, principalOfSession } from './identity/session';
import { type GithubSetup, setupModule, storedGithubApp } from './identity/setup';
import { mcpModule } from './mcp-http';
import { isLeaving } from './computers/known';
import { type ComputersConfig, computersModule } from './computers/routes';
import { oauthModule } from './oauth/routes';
import {
  endSession,
  getAgent,
  heartbeat,
  listAgents,
  registerAgent,
  summarizeAgent,
  visibleSessions,
} from './services/agents';
import { RESERVED_KEYS, addOwnAi, enlistOwnAis, removeOwnAi } from './services/own-agents';
import { ingestEvents, listEvents } from './services/events';
import { listRunEvents } from './services/run-events';
import { listWorkerHealth } from './services/worker-health';
import {
  approve,
  cancelReview,
  resolveFinding,
  createHandoff,
  requestReview,
  getReview,
  listEvidence,
  listReviews,
  recordEvidence,
  submitReviewResult,
} from './services/reviews';
import {
  assertRunGoesOn,
  assignTask,
  createTask,
  getTaskDetail,
  listTasks,
  updateTask,
} from './services/tasks';
import {
  chatOptions,
  continueWithModel,
  getChatLive,
  getThinking,
  continueChat,
  getBrief,
  stopIfOver,
  passOver,
  takeWaiting,
  sendNext,
  takeNext,
  tellWaiting,
  answerOverlap,
  tellNow,
  besideNow,
  settleClashes,
  workReported,
  workSeen,
  addMadeFile,
  filesForRun,
  getChat,
  chatPeople,
  listChats,
  listShared,
  seenChat,
  sendToChat,
  startChat,
  goBack,
  keepChat,
  stopChat,
  updateChat,
} from './services/chats';
import {
  createSchedule,
  deleteSchedule,
  listSchedules,
  runSchedules,
  updateSchedule,
} from './services/schedules';
import {
  deleteChat,
  eraseDeletedChat,
  eraseOldChats,
  getDeletedChat,
  getDeletedParts,
  getDeletedThinking,
  listDeletedChats,
} from './services/chat-delete';
import { stampAbout } from './services/chat-order';
import {
  addProposal,
  chatGuests,
  dismissProposal,
  endGuest,
  letIn,
  removeLearned,
} from './services/shared';
import { mayReadChat } from './services/shared-store';
import { searchChannels, searchChats } from './services/chat-search';
import { afterAnswer, afterRestart } from './services/after-answer';
import {
  addProjectFile,
  Download,
  eraseUnsent,
  fileUsage,
  readFile,
  removeFile,
  tooLarge,
  uploadFile,
} from './services/files';
import { briefFor, settled } from './services/brief';
import { folderForRun, keepFolder } from './services/folders';
import { getGuide, updateGuide } from './services/guides';
import { addMemory, forget, personMemory } from './services/person-memory';
import {
  allowQuestion,
  dismissQuestion,
  listQuestions,
  questionWithModel,
  settleQuestions,
  takeQuestion,
  updateOwnSettings,
} from './services/questions';
import {
  dismissHandover,
  givenFrom,
  handOverChat,
  listHandovers,
  previewHandover,
  takeBackHandover,
  takeHandover,
} from './services/handovers';
import { pauseWanted } from './services/pauses';
import {
  createChannel,
  deletePost,
  editPost,
  getThread,
  listChannels,
  listPosts,
  post as postInChannel,
  updateChannel,
  updateMine,
} from './services/channels';
import { tellDaily } from './services/channel-events';
import { type Post, post as postOut } from './services/outbound';
import { subscribePush, unsubscribePush } from './services/push';
import { setSlackLink, slackDaily, slackLink, slackWeekly } from './services/slack';
import { watchWaiting } from './services/waiting';
import type { VapidKeys } from './services/web-push';
import { nextShow, reportRefs, showRef, waitsToShow } from './services/shown';
import { limitBoard } from './services/limit-board';
import { teamOverview } from './services/team';
import { teamWeek } from './services/week';
import { approveOwnerLook, getRules, listOwnerLooks, setRules } from './services/rules';
import { reportModels } from './services/models';
import {
  answerAsk,
  getPart,
  getParts,
  getSetup,
  ordersFor,
  reportParts,
  reportSetup,
  setChatMode,
} from './services/mirror';
import { followTurn, followable } from './services/followed';
import { handOverWaiting, listUsage, reportUsage, usageFromRun } from './services/usage';
import {
  chatReviewers,
  fixFromReview,
  startChatReview,
  stopChatReview,
} from './services/chat-reviews';
import { coordinationSignals, overview, projectContext } from './services/views';
import {
  createProject,
  listDevelopers,
  listProjectAccess,
  listProjects,
  setProjectAccess,
  upsertDeveloper,
} from './services/workspace';
import { resolveProject } from '@ycs/storage';

/** Raised only when an older app cannot work with this server any more. */
const OLDEST_APP = '0.1.0';

export interface AppOptions {
  /** Trust X-Forwarded-For from a loopback proxy for per-client rate limiting. */
  trustProxy?: boolean;
  dbPath: string;
  dataMode: 'live' | 'demo';
  allowedOrigins: string[];
  /** 'required' for shared servers. Default 'off' (single machine, loopback only). */
  auth?: 'off' | 'required';
  /** Extra Host header values accepted when auth is required (e.g. the TLS proxy's name). */
  publicHosts?: string[];
  /**
   * Managed runs (agents executed by workers). Default: off on a shared server (auth required),
   * on for a single machine. When off, runs cannot be requested, approved, resumed or claimed;
   * messaging, tasks, reviews and approvals work as usual.
   */
  managedRuns?: 'on' | 'off';
  /** (1.23.0) 'off' hides channels and tells nothing there. What is in them is kept. */
  channels?: 'on' | 'off';
  now?: () => Date;
  /**
   * (1.11.0) The GitHub App people sign in with. With it (and auth required) people join by
   * repository and AI apps connect through OAuth. `webUrl`/`apiUrl` are for tests.
   */
  github?: GithubAppConfig & { webUrl?: string; apiUrl?: string };
  /** The address people and AI apps use. Default: this server's loopback address. */
  publicUrl?: string;
  /** Where a browser goes after signing in. Default: the first allowed origin. */
  dashboardUrl?: string;
  /** Where the OAuth signing keys are kept. Default: in memory, new on every start. */
  oauthKeysFile?: string;
  /**
   * (1.16.0) Lets whoever runs the server make the GitHub App on a page of this server. Needs
   * `publicUrl` and auth; not used when `github` is given.
   */
  githubSetup?: GithubSetup;
  /** (1.16.0) People's cloud computers. Default: none. */
  computers?: ComputersConfig;
  /**
   * The key that push messages to people's browsers are signed with. Without it none are sent and
   * nothing offers them. `allows` is for tests: which addresses count as a browser's push service.
   */
  push?: VapidKeys & { allows?: (url: URL) => boolean };
  /** How this server writes to a push service or to Slack. Tests put a stand-in here. */
  post?: Post;
  /** How long after a change what waits for people is looked at. For tests. */
  waitingSettleMs?: number;
}

type Query = Record<string, string>;
interface Req {
  params: Record<string, string>;
  query: Query;
  body: unknown;
  raw: IncomingMessage;
  res: ServerResponse;
}
type Handler = (r: Req) => unknown;
interface Route {
  method: string;
  re: RegExp;
  keys: string[];
  handler: Handler;
  status?: number;
  /** The body is the contents of a file, not JSON. */
  raw?: boolean;
  /** A teammate whom a chat's owner let into it may call this: to read, or only when they may write. */
  guest?: 'read' | 'write';
}

/** A held request looks again this often: limits end and leases expire without an event. */
const CLAIM_AGAIN_MS = 5_000;
const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);
const MAX_BODY = 1_000_000;
/**
 * What one event stream may hold for its reader. Past this the reader is not reading (a sleeping
 * laptop, a dead connection) and is dropped; the dashboard reconnects and reads everything afresh.
 */
const MAX_STREAM_BACKLOG = 1024 * 1024;
/** A reader this far behind is sent no answer in progress until it caught up. */
const MAX_LIVE_BACKLOG = 256 * 1024;
const REQUEST_ID = 'X-Request-Id';
/** How much of a refused body is still read (and dropped), and for how long, before hanging up. */
const MAX_DISCARD = 32_000_000;
const DISCARD_MS = 5_000;

export function createApp(opts: AppOptions) {
  // Test runners and scratch processes may only open explicit scratch databases.
  assertIsolatedDb(opts.dbPath, join(repoRoot(), 'data'), process.env);
  const db = new Db(opts.dbPath);
  const bus = new EventBus();
  const ctx: Ctx = {
    db,
    emit: (t, p, e, data) => bus.emit(t, p, e, data),
    now: opts.now ?? (() => new Date()),
  };
  const startedAt = new Date().toISOString();
  const routes: Route[] = [];
  const modules: AppModule[] = [];
  const authRequired = opts.auth === 'required';
  if (opts.channels === 'off') ctx.quiet = true;
  const runsOn = (opts.managedRuns ?? (authRequired ? 'off' : 'on')) === 'on';
  // Disabling managed runs revokes every live lease, so no worker continues (1.7.1).
  const suspended = runsOn ? 0 : suspendLeasedRuns(ctx);
  if (suspended)
    console.warn(`[ycs] managed runs off: ${suspended} running run(s) paused, leases revoked`);
  // Being off is not the workers' fault: they get time to be heard before any run is called lost.
  const renewed = runsOn ? renewAfterDowntime(ctx) : 0;
  if (renewed) console.warn(`[ycs] ${renewed} lease(s) ran out while the server was off: renewed`);
  const runsAllowed = () => {
    if (!runsOn)
      throw new AppError(
        'forbidden',
        'managed runs are disabled on this server (YCS_MANAGED_RUNS=off); messaging, tasks, reviews and approvals still work',
        403,
      );
  };
  const allowedHosts = new Set([...LOCAL_HOSTS, ...(authRequired ? (opts.publicHosts ?? []) : [])]);
  const PUBLIC = new Set(['GET /health', 'POST /auth/accept']);
  const limiter = new FailureLimiter();
  const tickets = new StreamTickets();
  const me = (): Principal => {
    const p = requestScope.getStore();
    if (!p) throw forbidden('this endpoint requires a shared server with authentication');
    return p;
  };

  const route = (
    method: string,
    path: string,
    handler: Handler,
    status?: number,
    o: { raw?: boolean; guest?: 'read' | 'write' } = {},
  ) => {
    const keys: string[] = [];
    const re = new RegExp(
      '^' +
        API_PREFIX +
        path.replace(/:([a-zA-Z]+)/g, (_, k: string) => (keys.push(k), '([^/]+)')) +
        '/?$',
    );
    routes.push({ method, re, keys, handler, ...(status ? { status } : {}), ...o });
  };
  const publicUrl = () =>
    opts.publicUrl ?? `http://127.0.0.1:${(server.address() as AddressInfo | null)?.port ?? 0}`;
  // Sign-in with GitHub can also start while the server runs, when its App is made on the setup page.
  let connectOn = false;
  // By its id as by its name: the caller has the project, or it is not found. What a list shows is
  // cut to the caller's projects again afterwards, but that is not the only look.
  const pid = (q: Query) => {
    const named = q.project ?? q.projectId;
    return named ? resolveProject(ctx, named).id : undefined;
  };

  // --- system
  route('GET', '/health', () => ({
    ok: true,
    protocolVersion: PROTOCOL_VERSION,
    dataMode: opts.dataMode,
    startedAt,
    auth: authRequired ? 'required' : 'off',
    managedRuns: runsOn ? 'on' : 'off',
    ...(connectOn ? { connect: { mcpUrl: `${publicUrl()}/mcp` } } : {}),
    ...(connectOn && runsOn ? { app: { minimum: OLDEST_APP } } : {}),
    ...(authRequired ? {} : { dbPath: opts.dbPath }),
  }));
  // --- identity and access (shared servers)
  route('GET', '/me', (): Me => {
    const p = requestScope.getStore();
    const projects = [
      ...(accessibleProjectIds(db, p) ?? new Set(listProjects(ctx).map((x) => x.id))),
    ];
    if (!p) {
      return {
        auth: 'off',
        workspace: null,
        role: null,
        developer: null,
        agent: null,
        credentialId: null,
        projects,
      };
    }
    const dev = doc<Developer>(db.get('SELECT doc FROM developers WHERE id = ?', p.developerId))!;
    const agent = p.agentId ? getAgent(ctx, p.agentId) : null;
    return {
      auth: 'required',
      workspace: getWorkspace(db, p.workspaceId),
      role: p.role,
      developer: { id: dev.id, handle: dev.handle, displayName: dev.displayName },
      agent: agent
        ? { id: agent.id, agentKey: agent.agentKey, displayName: agent.displayName }
        : null,
      credentialId: p.credentialId,
      projects,
      ...(p.kind === 'human' ? { organizations: membershipsOf(db, p.developerId) } : {}),
      ...founderNotice(db, p),
    };
  });
  route('POST', '/me/notice', () => {
    const p = me();
    if (p.kind !== 'human') throw forbidden('only a person can acknowledge the notice');
    acknowledgeNotice(db, p, ctx.now().toISOString());
    return { ok: true };
  });
  route(
    'POST',
    '/auth/invites',
    ({ body }) => {
      const req = CreateInviteRequest.parse(body);
      return createInvite(db, me(), req.role, req.expiresInHours, ctx.now());
    },
    201,
  );
  route(
    'POST',
    '/auth/accept',
    ({ body }) => {
      if (!authRequired) throw forbidden('invites apply to shared servers only');
      const req = AcceptInviteRequest.parse(body);
      return db.tx(() => {
        const now = ctx.now().toISOString();
        const inv = consumeInvite(db, req.code, now);
        let dev = doc<Developer>(db.get('SELECT doc FROM developers WHERE handle = ?', req.handle));
        // Also somebody who signed in with GitHub and is in no organization now (1.11.0): the
        // invitee would get their account.
        if (
          dev &&
          db.get(
            `SELECT 1 AS x FROM workspace_members WHERE developer_id = ?1
             UNION SELECT 1 FROM identities WHERE developer_id = ?1`,
            dev.id,
          )
        ) {
          throw new AppError('conflict', `handle "${req.handle}" is already taken`, 409);
        }
        if (!dev) {
          dev = {
            schemaVersion: 1,
            id: newId('developer'),
            handle: req.handle,
            displayName: req.displayName,
            createdAt: now,
          };
          db.run(
            'INSERT INTO developers (id, handle, doc) VALUES (?, ?, ?)',
            dev.id,
            dev.handle,
            JSON.stringify(dev),
          );
        }
        addMember(db, inv.workspace_id, dev.id, inv.role, now);
        markInviteUsed(db, inv.id, dev.id, now);
        const { token, credential } = issueCredential(db, {
          kind: 'human',
          workspaceId: inv.workspace_id,
          developerId: dev.id,
          label: `${dev.handle} (invite)`,
          nowIso: now,
        });
        return {
          token,
          credentialId: credential.id,
          developer: { id: dev.id, handle: dev.handle, displayName: dev.displayName },
          workspace: getWorkspace(db, inv.workspace_id),
          role: inv.role,
        };
      });
    },
    201,
  );
  route('GET', '/auth/credentials', () => listCredentials(db, me()));
  route(
    'POST',
    '/auth/credentials',
    ({ body }) => {
      const p = me();
      if (p.kind !== 'human') throw forbidden('only developers can create developer credentials');
      const req = CreateCredentialRequest.parse(body);
      return issueCredential(db, {
        kind: 'human',
        workspaceId: p.workspaceId,
        developerId: p.developerId,
        label: req.label,
        nowIso: ctx.now().toISOString(),
      });
    },
    201,
  );
  route('POST', '/auth/credentials/:credentialId/revoke', ({ params }) =>
    revokeCredential(db, me(), params.credentialId!, ctx.now().toISOString()),
  );
  route('GET', '/members', () => listMembers(db, me()));
  route('POST', '/members', ({ body }) => setMember(db, me(), SetMemberRequest.parse(body)));
  route('GET', '/team', () => teamOverview(ctx, me()));
  // --- for the owner of the organization: the week, and the rules of a project
  route('GET', '/team/week', () => teamWeek(ctx));
  route('GET', '/owner/looks', () => listOwnerLooks(ctx));
  route('GET', '/projects/:project/rules', ({ params }) => getRules(ctx, params.project!));
  route('PUT', '/projects/:project/rules', ({ params, body }) =>
    setRules(ctx, params.project!, body),
  );
  route('POST', '/chats/:chatId/owner-look', ({ params, body }) =>
    approveOwnerLook(ctx, params.chatId!, body),
  );

  route('GET', '/team/limits', () => limitBoard(ctx, me()));
  route('POST', '/stream/ticket', () => tickets.issue(me()), 201);
  // --- told outside the open page: a person's own browsers, and a project's Slack channel
  const post = opts.post ?? postOut;
  route('GET', '/push', () => ({ publicKey: opts.push?.publicKey ?? null }));
  route(
    'POST',
    '/push/subscriptions',
    ({ body }) => {
      if (!opts.push) throw notFound('route', 'push messages are off on this server');
      const done = subscribePush(ctx, body, opts.push.allows);
      const p = requestScope.getStore();
      const as = (body as { as: { id: string } }).as.id;
      // What waits already is before their eyes: not news.
      void waiting.known({ developerId: as, workspaceId: p?.workspaceId ?? null });
      return done;
    },
    201,
  );
  route('POST', '/push/unsubscribe', ({ body }) => unsubscribePush(ctx, body));
  route('GET', '/projects/:project/slack', ({ params }) => slackLink(ctx, params.project!));
  route('PUT', '/projects/:project/slack', async ({ params, body }) => {
    const link = await setSlackLink(ctx, post, params.project!, body);
    if (link.needs) void waiting.known();
    return link;
  });
  route('GET', '/projects/:project/access', ({ params }) =>
    listProjectAccess(ctx, params.project!),
  );
  route('POST', '/projects/:project/access', ({ params, body }) =>
    setProjectAccess(ctx, params.project!, body),
  );
  /**
   * A follow-up to a change that is already stored. When it is refused, the change still stands:
   * reporting an error would make the caller repeat what has been done.
   */
  const optionally = (what: string, followUp: () => unknown) => {
    try {
      db.attempt(followUp);
    } catch (e) {
      if (!(e instanceof AppError || e instanceof ZodError)) throw e;
      console.warn(`[ycs] ${what}: ${e.message}`);
    }
  };
  /** What follows from runs the server ended itself. One that fails stays owed, and is logged. */
  const followUpEnded = (ended: string[]) => {
    for (const id of ended)
      try {
        afterAnswer(ctx, id);
      } catch (e) {
        console.warn(`[ycs] after run ${id}: ${(e as Error).message}`);
      }
  };
  /** Work handed to a managed agent needs a run; its owner's approval still applies. */
  const afterUsage = <T extends Pick<ReportUsageResponse, 'handoffs'>>(r: T, waited = false) => {
    if (runsOn)
      for (const h of r.handoffs) {
        if (h.to) afterOwnershipChange(h.taskId);
        optionally('handoff run', () =>
          requestScope.exit(() => continueChat(ctx, h, waited) ?? requestRunForHandoff(ctx, h)),
        );
      }
    return r;
  };
  /**
   * (1.17.0) Who goes on with a chat is decided together with the end of the answer before: a server
   * that stops in between would leave the chat waiting for nobody. Whatever goes wrong here, the end
   * itself is kept.
   */
  const passOn = (run: Run, modelLimit: boolean) => {
    const step = (what: string, followUp: () => unknown) => {
      try {
        db.attempt(followUp);
      } catch (e) {
        if (e instanceof TransactionLost) throw e; // the end was not kept either
        console.warn(`[ycs] ${what}: ${(e as Error).message}`);
      }
    };
    const now = () => getRunRecord(ctx, run.id);
    // (1.16.0) A chat's changes go to its branch on GitHub.
    step('push', () => markForPush(ctx, now()));
    step('waiting answer', () => tellWaiting(ctx, now()));
    // (1.14.0) Only one model ran out: the next one of the same AI answers.
    let goesOn = false;
    if (modelLimit)
      step('model', () => {
        goesOn =
          requestScope.exit(() => continueWithModel(ctx, run.id)) || questionWithModel(ctx, run.id);
      });
    if (goesOn) return true;
    // (1.10.0) A limit the provider reported to the worker counts like one the agent reported.
    step('usage', () => {
      const r = usageFromRun(ctx, now());
      if (r) afterUsage(r);
    });
    // Nobody could take it, and it went on by itself often enough for this message.
    step('bound', () => requestScope.exit(() => stopIfOver(ctx, now())));
    step('sign-in', () => passOver(ctx, now()));
    // (1.19.0) What its person wrote meanwhile.
    step('next message', () => requestScope.exit(() => sendNext(ctx, run.chatId)));
    return false;
  };
  route('GET', '/overview', ({ query }) =>
    overview(ctx, opts.dataMode, {
      ...(pid(query) ? { projectId: pid(query)! } : {}),
      ...(query.provider ? { provider: query.provider } : {}),
      ...(query.developerId ? { developerId: query.developerId } : {}),
    }),
  );
  // --- workspace
  route('GET', '/projects', () => listProjects(ctx));
  route('POST', '/projects', ({ body }) => createProject(ctx, body), 201);
  route('GET', '/projects/:project/joining', ({ params }) =>
    joining(ctx, modules.find((m) => m.github)?.github ?? null, params.project!),
  );
  // Not `:conversationId`, which is refused outside the organization that the caller is in.
  route('GET', '/channels/:channel/organization', ({ params }) =>
    organizationOf(ctx, params.channel!),
  );
  route('GET', '/projects/:project/context', ({ params, query }) =>
    projectContext(ctx, params.project!, query.for),
  );
  route('GET', '/developers', () => listDevelopers(ctx));
  route('POST', '/developers', ({ body }) => upsertDeveloper(ctx, body));
  // --- agents & sessions
  route(
    'POST',
    '/agents/register',
    ({ body }) => {
      // Keys of cloud computers: whoever took one first would keep its person out.
      const { agentKey } = (body as { agent?: { agentKey?: unknown } } | null)?.agent ?? {};
      if (RESERVED_KEYS.some((k) => String(agentKey).startsWith(k)))
        throw forbidden(
          'agent keys that begin with "cloud:" or "app:" are handed out by the server',
        );
      return registerAgent(ctx, body);
    },
    201,
  );
  // (1.18.0) The AIs that the Agentycs app runs.
  if (authRequired && runsOn) {
    route('POST', '/ais', ({ body }) => addOwnAi(ctx, me(), body), 201);
    route('DELETE', '/ais/:ownAiId', ({ params }) => removeOwnAi(ctx, me(), params.ownAiId!));
  }
  route('GET', '/agents', ({ query }) =>
    listAgents(ctx, {
      ...(pid(query) ? { projectId: pid(query)! } : {}),
      ...(query.provider ? { provider: query.provider } : {}),
    }),
  );
  route('GET', '/agents/:agentId', ({ params }) =>
    summarizeAgent(ctx, getAgent(ctx, params.agentId!)),
  );
  route('PUT', '/agents/:agentId/models', ({ params, body }) =>
    reportModels(ctx, params.agentId!, body),
  );
  route('PUT', '/agents/:agentId/setup', ({ params, body }) =>
    reportSetup(ctx, params.agentId!, body),
  );
  route(
    'POST',
    '/agents/:agentId/followed',
    ({ params, body }) => (runsAllowed(), followTurn(ctx, params.agentId!, body)),
  );
  route('GET', '/agents/:agentId/followable', ({ params }) => followable(ctx, params.agentId!));
  route('GET', '/agents/:agentId/setup', ({ params }) => getSetup(ctx, params.agentId!));
  route('GET', '/agents/:agentId/usage', ({ params }) => listUsage(ctx, params.agentId!));
  route('POST', '/agents/:agentId/usage', ({ params, body }) =>
    db.tx(() => afterUsage(reportUsage(ctx, params.agentId!, body))),
  );
  route('GET', '/sessions', ({ query }) => visibleSessions(ctx, query));
  route('POST', '/sessions/:sessionId/heartbeat', ({ params, body }) =>
    heartbeat(ctx, params.sessionId!, body),
  );
  route('POST', '/sessions/:sessionId/end', ({ params }) => endSession(ctx, params.sessionId!));
  // --- activity
  route('POST', '/events', ({ body }) => {
    const out = ingestEvents(ctx, body);
    if (runsOn) {
      const { events } = IngestEventsRequest.parse(body);
      const changed = events.filter(
        (e, i) =>
          out.results[i]?.status === 'created' &&
          ['commit_created', 'files_changed'].includes(e.data.type),
      );
      for (const taskId of new Set(changed.map((e) => e.taskId)))
        if (taskId) optionally('objective', () => afterCodeChange(ctx, taskId));
    }
    return out;
  });
  route('GET', '/events', ({ query }) => listEvents(ctx, query));
  // --- messaging
  route('POST', '/messages', ({ body, res }) => {
    const { leaseToken, ...req } = SendMessageRequest.parse(body);
    assertRunGoesOn(ctx, { ...req, leaseToken });
    const { message, duplicate } = sendMessage(ctx, req, stampAbout(ctx, req.taskId));
    // Delegating to a managed agent requests a run (owner approval still applies).
    // The message is already stored: a run that cannot be requested is not a failed message.
    if (!duplicate && runsOn)
      optionally('delegation run', () => requestRunForDelegation(ctx, message));
    res.statusCode = duplicate ? 200 : 201;
    return message;
  });
  route('GET', '/messages', ({ query }) => listMessages(ctx, query));
  route('GET', '/inbox', ({ query }) => readInbox(ctx, query));
  route('POST', '/messages/:messageId/ack', ({ params, body }) =>
    ackMessage(ctx, params.messageId!, body),
  );
  route('POST', '/messages/:messageId/fail', ({ params, body }) =>
    failMessage(ctx, params.messageId!, body),
  );
  route('GET', '/conversations', ({ query }) => listConversations(ctx, pid(query)));
  // --- channels (1.23.0). Switched off they are kept, and nobody is shown them.
  if (opts.channels !== 'off') {
    route('GET', '/channels', ({ query }) => listChannels(ctx, query));
    route('GET', '/channels/search', ({ query }) => searchChannels(ctx, query.q));
    route('POST', '/channels', ({ body }) => createChannel(ctx, body), 201);
    route('PATCH', '/channels/:conversationId', ({ params, body }) =>
      updateChannel(ctx, params.conversationId!, body),
    );
    route('PUT', '/channels/:conversationId/mine', ({ params, body }) =>
      updateMine(ctx, params.conversationId!, body),
    );
    route('GET', '/channels/:conversationId/posts', ({ params, query }) =>
      listPosts(ctx, params.conversationId!, query),
    );
    route('POST', '/channels/:conversationId/posts', ({ params, body, res }) => {
      const out = postInChannel(ctx, params.conversationId!, body);
      res.statusCode = out.duplicate ? 200 : 201;
      return out.post;
    });
    route('GET', '/channels/:conversationId/posts/:postId', ({ params, query }) =>
      getThread(ctx, params.conversationId!, params.postId!, query),
    );
    route('PATCH', '/channels/:conversationId/posts/:postId', ({ params, body }) =>
      editPost(ctx, params.conversationId!, params.postId!, body),
    );
    route('DELETE', '/channels/:conversationId/posts/:postId', ({ params, query }) =>
      deletePost(ctx, params.conversationId!, params.postId!, query),
    );
  }
  // --- tasks
  route('POST', '/tasks', ({ body }) => createTask(ctx, body), 201);
  route('GET', '/tasks', ({ query }) => listTasks(ctx, query));
  route('GET', '/tasks/related', ({ query }) =>
    relatedTasks(ctx, {
      ...query,
      ...(query.paths ? { paths: String(query.paths).split(',').filter(Boolean) } : {}),
    }),
  );
  route('GET', '/claims', ({ query }) => listClaims(ctx, query));
  route(
    'POST',
    '/tasks/:taskId/claim',
    ({ params, body }) => claimTask(ctx, params.taskId!, body),
    201,
  );
  route('POST', '/tasks/:taskId/claim/coordinate', ({ params, body }) =>
    coordinateClaim(ctx, params.taskId!, body),
  );
  /**
   * (1.9.3) A change of owner revokes the former agent's runs. An objective re-evaluates its
   * tasks then, so it stops visibly ("Needs you") when nothing can continue instead of waiting
   * for its deadline.
   */
  const afterOwnershipChange = (taskId: string) => {
    if (!runsOn) return;
    optionally('objective', () => objectiveAfterOwnershipChange(ctx, taskId));
  };
  route('POST', '/tasks/:taskId/transfer', ({ params, body }) => {
    const task = transferTask(ctx, params.taskId!, body);
    afterOwnershipChange(task.id);
    return task;
  });
  route('POST', '/tasks/:taskId/claim/release', ({ params, body }) =>
    releaseClaim(ctx, params.taskId!, body),
  );
  route('GET', '/tasks/:taskId', ({ params }) => getTaskDetail(ctx, params.taskId!));
  route('PATCH', '/tasks/:taskId', ({ params, body }) => {
    const task = updateTask(ctx, params.taskId!, body);
    // Cancelling a task ends its waiting runs: its objective re-evaluates, as after a revocation.
    if (task.state === 'cancelled') afterOwnershipChange(task.id);
    return task;
  });
  route('POST', '/tasks/:taskId/assign', ({ params, body }) => {
    const task = assignTask(ctx, params.taskId!, body);
    afterOwnershipChange(task.id);
    return task;
  });
  // --- handoffs, evidence, reviews, approvals, decisions
  route(
    'POST',
    '/handoffs',
    ({ body }) => {
      const h = createHandoff(ctx, body);
      if ((body as { reassign?: boolean } | null)?.reassign) afterOwnershipChange(h.taskId);
      return h;
    },
    201,
  );
  route('GET', '/handoffs', ({ query }) =>
    listHandoffs(ctx, {
      ...(pid(query) ? { projectId: pid(query)! } : {}),
      ...(query.taskId ? { taskId: query.taskId } : {}),
    }),
  );
  route(
    'POST',
    '/evidence',
    ({ body }) => {
      const ev = recordEvidence(ctx, body);
      if (runsOn && ev.taskId && ev.kind === 'commit')
        optionally('objective', () => afterCodeChange(ctx, ev.taskId!));
      return ev;
    },
    201,
  );
  route('GET', '/evidence', ({ query }) =>
    listEvidence(ctx, {
      ...(pid(query) ? { projectId: pid(query)! } : {}),
      ...(query.taskId ? { taskId: query.taskId } : {}),
    }),
  );
  route(
    'POST',
    '/reviews',
    ({ body }) => {
      const review = requestReview(ctx, body);
      // A managed reviewer with a named commit gets a review run (its owner still approves it).
      // The review stands either way: a run that cannot be requested is not a failed review.
      if (runsOn) optionally('review run', () => requestRunForReview(ctx, review));
      return review;
    },
    201,
  );
  route('GET', '/reviews', ({ query }) =>
    listReviews(ctx, {
      ...(pid(query) ? { projectId: pid(query)! } : {}),
      ...(query.status ? { status: query.status } : {}),
    }),
  );
  route('GET', '/reviews/:reviewId', ({ params }) => getReview(ctx, params.reviewId!));
  route(
    'POST',
    '/reviews/:reviewId/results',
    ({ params, body }) => {
      const known = new Set(getReview(ctx, params.reviewId!).results.map((r) => r.id));
      const result = submitReviewResult(ctx, params.reviewId!, body);
      // A verdict a worker delivers twice is returned, not recorded, and has had its effects.
      if (runsOn && !known.has(result.id))
        optionally('autonomy', () => {
          const review = getReview(ctx, params.reviewId!);
          afterReviewResult(ctx, review, result);
          if (review.taskId) advanceForTask(ctx, review.taskId);
        });
      return result;
    },
    201,
  );
  route('POST', '/reviews/:reviewId/cancel', ({ params, body }) =>
    cancelReview(ctx, params.reviewId!, body),
  );
  route('POST', '/reviews/:reviewId/findings/resolve', ({ params, body }) =>
    resolveFinding(ctx, params.reviewId!, body),
  );
  route(
    'POST',
    '/approvals',
    ({ body }) => {
      const approval = approve(ctx, body);
      // (1.9.0) The owner's approval of the last task completes its objective.
      const { taskId } = approval;
      if (runsOn && taskId) optionally('objective', () => advanceForTask(ctx, taskId));
      return approval;
    },
    201,
  );
  // --- objectives (1.9.0): created and cancelled by a person only; limits never change
  route(
    'POST',
    '/objectives',
    ({ body }) => {
      runsAllowed();
      const o = createObjective(ctx, body);
      armDeadline();
      return o;
    },
    201,
  );
  route('GET', '/objectives', ({ query }) => listObjectives(ctx, { project: pid(query) }));
  route('GET', '/objectives/:objectiveId', ({ params }) => getObjective(ctx, params.objectiveId!));
  const human = (as: string | undefined) => {
    const [kind, id] = (as ?? '').split(':');
    if (kind !== 'human' || !id) throw new AppError('validation_error', 'as: human:<id>', 400);
    return { kind: 'human' as const, id };
  };
  // --- chats (1.12.0): the main screen; one task with runs underneath
  route('GET', '/chats', ({ query }) =>
    listChats(ctx, { owner: query.owner, before: query.before }),
  );
  route('GET', '/chats/people', () => chatPeople(ctx));
  route('GET', '/chats/options', ({ query }) => chatOptions(ctx, query.as));
  route('GET', '/chats/search', ({ query }) => searchChats(ctx, query.q, query.owner));
  // Not `:chatId`: that one must be a chat that still exists.
  route('GET', '/chats/deleted', () => listDeletedChats(ctx));
  route('GET', '/chats/deleted/:id', ({ params, query }) =>
    getDeletedChat(ctx, params.id!, query.version),
  );
  route('GET', '/chats/deleted/:id/thinking/:run', ({ params }) =>
    getDeletedThinking(ctx, params.id!, params.run!),
  );
  route('GET', '/chats/deleted/:id/parts', ({ params }) => getDeletedParts(ctx, params.id!));
  route('DELETE', '/chats/deleted/:id', ({ params, query }) =>
    eraseDeletedChat(ctx, params.id!, human(query.as)),
  );
  // Not `:chatId`: the chats the caller was let into.
  route('GET', '/chats/shared', () => listShared(ctx));
  // What a teammate whom the owner let in may do is said route by route, with `guest`: to read what
  // shows the chat, and with 'write' to send a message. Every other route of a chat refuses them.
  route(
    'GET',
    '/chats/:chatId',
    ({ params, query }) => getChat(ctx, params.chatId!, query.version),
    undefined,
    { guest: 'read' },
  );
  route('PATCH', '/chats/:chatId', ({ params, body }) => updateChat(ctx, params.chatId!, body));
  route('DELETE', '/chats/:chatId', ({ params, query }) =>
    deleteChat(ctx, params.chatId!, human(query.as)),
  );
  route(
    'POST',
    '/chats',
    ({ body }) => {
      runsAllowed();
      // From an issue: GitHub is asked first, with the rights of whoever starts the chat.
      if (!(body as { issue?: unknown } | null)?.issue) return startChat(ctx, body);
      const github = modules.find((m) => m.github)?.github ?? null;
      return issueOfChat(ctx, github, body).then((issue) => startChat(ctx, body, undefined, issue));
    },
    201,
  );
  route('POST', '/chats/:chatId/keep', ({ params, body }) => keepChat(ctx, params.chatId!, body));
  // --- scheduled chats: a person's own message, sent later. Only theirs to see and change.
  route('GET', '/schedules', ({ query }) => listSchedules(ctx, query.as));
  route('POST', '/schedules', ({ body }) => (runsAllowed(), createSchedule(ctx, body)), 201);
  route('PATCH', '/schedules/:scheduleId', ({ params, body }) =>
    updateSchedule(ctx, params.scheduleId!, body),
  );
  route('DELETE', '/schedules/:scheduleId', ({ params, query }) =>
    deleteSchedule(ctx, params.scheduleId!, query.as),
  );
  route(
    'POST',
    '/chats/:chatId/messages',
    ({ params, body }) => (runsAllowed(), sendToChat(ctx, params.chatId!, body)),
    201,
    { guest: 'write' },
  );
  route('DELETE', '/chats/:chatId/next', ({ params, query }) =>
    takeNext(ctx, params.chatId!, human(query.as)),
  );
  route(
    'GET',
    '/chats/:chatId/parts',
    ({ params, query }) => getParts(ctx, params.chatId!, query.version),
    undefined,
    { guest: 'read' },
  );
  route(
    'GET',
    '/chats/:chatId/parts/:runId/:partId',
    ({ params }) => getPart(ctx, params.chatId!, params.runId!, params.partId!),
    undefined,
    { guest: 'read' },
  );
  route('POST', '/chats/:chatId/asks/:askId', ({ params, body }) =>
    answerAsk(ctx, params.chatId!, params.askId!, body),
  );
  route('POST', '/chats/:chatId/mode', ({ params, body }) =>
    setChatMode(ctx, params.chatId!, body),
  );
  route('GET', '/chats/:chatId/live', ({ params }) => getChatLive(ctx, params.chatId!), undefined, {
    guest: 'read',
  });
  route(
    'GET',
    '/chats/:chatId/thinking/:runId',
    ({ params }) => getThinking(ctx, params.chatId!, params.runId!),
    undefined,
    { guest: 'read' },
  );
  // What the next AI was given at a takeover is made of the chat alone.
  route(
    'GET',
    '/chats/:chatId/briefs/:runId',
    ({ params }) => getBrief(ctx, params.chatId!, params.runId!),
    undefined,
    { guest: 'read' },
  );
  // --- what a chat's person lets teammates have: a line for the guide, and a look into the chat
  route('POST', '/chats/:chatId/proposals/:runId/add', ({ params, body }) =>
    addProposal(ctx, params.chatId!, params.runId!, body),
  );
  route('POST', '/chats/:chatId/proposals/:runId/dismiss', ({ params, body }) =>
    dismissProposal(ctx, params.chatId!, params.runId!, body),
  );
  route('GET', '/chats/:chatId/guest', ({ params, query }) =>
    chatGuests(ctx, params.chatId!, human(query.as)),
  );
  route('PUT', '/chats/:chatId/guest', ({ params, body }) => letIn(ctx, params.chatId!, body));
  // The teammate may go by themselves.
  route(
    'DELETE',
    '/chats/:chatId/guest',
    ({ params, query }) => endGuest(ctx, params.chatId!, human(query.as)),
    undefined,
    { guest: 'read' },
  );
  route('POST', '/chats/:chatId/seen', ({ params, body }) => seenChat(ctx, params.chatId!, body));
  route('POST', '/chats/:chatId/push', ({ params, body }) => pushAgain(ctx, params.chatId!, body));
  route('POST', '/chats/:chatId/back', ({ params, body }) => goBack(ctx, params.chatId!, body));
  route('POST', '/chats/:chatId/stop', ({ params, body }) => {
    const stopped = stopChat(ctx, params.chatId!, body);
    if (!stopped.next) return stopped;
    if (runsOn) optionally('next message', () => sendNext(ctx, params.chatId));
    return getChat(ctx, params.chatId!);
  });
  route(
    'POST',
    '/chats/:chatId/overlap',
    ({ params, body }) => (runsAllowed(), answerOverlap(ctx, params.chatId!, body)),
  );
  // --- a chat's changes, read by another AI of its person
  route('GET', '/chats/:chatId/reviewers', ({ params, query }) =>
    chatReviewers(ctx, params.chatId!, human(query.as)),
  );
  route(
    'POST',
    '/chats/:chatId/reviews',
    ({ params, body }) => (runsAllowed(), startChatReview(ctx, params.chatId!, body)),
    201,
  );
  route(
    'POST',
    '/chats/:chatId/reviews/:reviewId/fix',
    ({ params, body }) => (
      runsAllowed(),
      fixFromReview(ctx, params.chatId!, params.reviewId!, body)
    ),
    201,
  );
  route('POST', '/chats/:chatId/reviews/:reviewId/stop', ({ params, body }) =>
    stopChatReview(ctx, params.chatId!, params.reviewId!, body),
  );
  // --- a chat's work, given to a teammate (1.30.0)
  route('POST', '/chats/:chatId/hand-over', ({ params, body }) =>
    handOverChat(ctx, params.chatId!, body),
  );
  route('GET', '/chats/:chatId/hand-over', ({ params, query }) =>
    previewHandover(ctx, params.chatId!, query.as),
  );
  route('GET', '/chats/:chatId/handovers', ({ params, query }) =>
    givenFrom(ctx, params.chatId!, query.as),
  );
  route('POST', '/handovers/:handoverId/take-back', ({ params, body }) =>
    takeBackHandover(ctx, params.handoverId!, body),
  );
  route('GET', '/handovers', ({ query }) => listHandovers(ctx, query.as));
  route(
    'POST',
    '/handovers/:handoverId/take',
    ({ params, body }) => (runsAllowed(), takeHandover(ctx, params.handoverId!, body)),
  );
  route('POST', '/handovers/:handoverId/dismiss', ({ params, body }) =>
    dismissHandover(ctx, params.handoverId!, body),
  );
  // --- questions between AIs
  route('GET', '/questions', ({ query }) => listQuestions(ctx, query.as));
  route(
    'POST',
    '/questions/:questionId/allow',
    ({ params, body }) => (runsAllowed(), allowQuestion(ctx, params.questionId!, body)),
  );
  route('POST', '/questions/:questionId/take', ({ params, body }) =>
    takeQuestion(ctx, params.questionId!, body),
  );
  route('POST', '/questions/:questionId/dismiss', ({ params, body }) =>
    dismissQuestion(ctx, params.questionId!, body),
  );
  // Whoever last worked on a path, and a question to their AI. Only for the chat's own person.
  route('GET', '/chats/:chatId/knows', ({ params, query }) =>
    whoKnows(ctx, params.chatId!, query.as, query.path),
  );
  route(
    'POST',
    '/chats/:chatId/ask',
    ({ params, body }) => (runsAllowed(), askWhoKnows(ctx, params.chatId!, body)),
    201,
  );
  // --- what every AI of a person, and every chat of a project, knows (1.15.0)
  route('GET', '/people/:personId/memory', ({ params }) => personMemory(ctx, params.personId!));
  route('PATCH', '/people/:personId/memory', ({ params, body }) =>
    updateOwnSettings(ctx, params.personId!, body),
  );
  route(
    'POST',
    '/people/:personId/memory',
    ({ params, body }) => addMemory(ctx, params.personId!, body),
    201,
  );
  route('DELETE', '/people/:personId/memory/:memoryId', ({ params, query }) =>
    forget(ctx, params.personId!, params.memoryId!, human(query.as)),
  );
  route('GET', '/projects/:project/guide', ({ params }) => getGuide(ctx, params.project!));
  route('PUT', '/projects/:project/guide', ({ params, body }) =>
    updateGuide(ctx, params.project!, body),
  );
  route('DELETE', '/projects/:project/guide/learned/:lineId', ({ params, query }) =>
    removeLearned(ctx, params.project!, params.lineId!, human(query.as)),
  );
  route(
    'PUT',
    '/projects/:project/files',
    ({ params, query, body }) =>
      addProjectFile(ctx, params.project!, human(query.as), query.name ?? '', body as Buffer),
    201,
    { raw: true },
  );
  // --- files of chats (1.15.0)
  route(
    'PUT',
    '/files',
    ({ query, body }) => uploadFile(ctx, human(query.as), query.name ?? '', body as Buffer),
    201,
    { raw: true },
  );
  route('GET', '/files', () => fileUsage(ctx));
  route('GET', '/files/:fileId', ({ params }) => readFile(ctx, params.fileId!));
  route('DELETE', '/files/:fileId', ({ params, query }) =>
    removeFile(ctx, human(query.as), params.fileId!),
  );
  route(
    'PUT',
    '/runs/:runId/files',
    ({ params, query, body, raw }) => {
      const [kind, id] = (query.as ?? '').split(':');
      if (kind !== 'agent' || !id) throw new AppError('validation_error', 'as: agent:<id>', 400);
      const lease = String(raw.headers[LEASE_HEADER] ?? '');
      let given: unknown;
      try {
        given = query.refs === undefined ? undefined : JSON.parse(query.refs);
      } catch {
        // The caller's mistake, not ours: left alone it would be answered with a 500.
        throw new AppError('validation_error', 'refs: not valid JSON', 400);
      }
      const refs = given === undefined ? [] : RefKeys.parse(given);
      const made = [query.name ?? '', body as Buffer, refs] as const;
      return addMadeFile(ctx, params.runId!, { kind, id }, lease, ...made);
    },
    201,
    { raw: true },
  );
  route('GET', '/runs/:runId/files', ({ params }) => filesForRun(ctx, params.runId!));
  // --- files that an AI named (1.21.0)
  route('POST', '/runs/:runId/refs', ({ params, body }) => reportRefs(ctx, params.runId!, body));
  route('POST', '/chats/:chatId/refs/show', ({ params, body }) =>
    showRef(ctx, params.chatId!, body),
  );
  // --- the working folder of a chat (1.17.0)
  route('GET', '/runs/:runId/folder', ({ params, query }) =>
    folderForRun(ctx, params.runId!, query.have),
  );
  route(
    'PUT',
    '/runs/:runId/folder',
    ({ params, query, body, raw }) => {
      const [kind, id] = (query.as ?? '').split(':');
      if (kind !== 'agent' || !id) throw new AppError('validation_error', 'as: agent:<id>', 400);
      const lease = String(raw.headers[LEASE_HEADER] ?? '');
      return keepFolder(ctx, params.runId!, { kind, id }, lease, body as Buffer);
    },
    200,
    { raw: true },
  );
  route('POST', '/objectives/:objectiveId/cancel', ({ params, body }) =>
    cancelObjective(ctx, params.objectiveId!, body),
  );
  route('POST', '/decisions', ({ body }) => recordDecision(ctx, body), 201);
  route('GET', '/decisions', ({ query }) =>
    listDecisions(ctx, { ...query, projectId: pid(query) }),
  );
  route('GET', '/summary', ({ query }) => buildSummary(ctx, query));
  route(
    'POST',
    '/runs',
    ({ body }) => {
      runsAllowed();
      if ((body as { mode?: unknown } | null)?.mode === 'plan')
        throw new AppError('forbidden', 'plan runs are created by objectives only', 403);
      return requestRun(ctx, body);
    },
    201,
  );
  route('GET', '/runs', ({ query }) => listRuns(ctx, query));
  /** Until something about this run changes, or the time is over. False: nobody waits any more. */
  const changeOf = (runId: string, ms: number, res: ServerResponse) =>
    new Promise<boolean>((resolve) => {
      const done = (there: boolean) => {
        clearTimeout(timer);
        unsub();
        res.off('close', gone);
        resolve(there);
      };
      const gone = () => done(false);
      const timer = setTimeout(() => done(true), ms);
      const unsub = bus.subscribe((e) => {
        if (e.type === 'run.updated' && e.entityId === runId) done(true);
      });
      res.once('close', gone);
    });
  /** Until a run is ready for this agent, or the time is over. False: nobody waits any more. */
  const runFor = (agentId: string, ms: number, res: ServerResponse) =>
    new Promise<boolean>((resolve) => {
      const done = (there: boolean) => {
        clearTimeout(timer);
        unsub();
        res.off('close', gone);
        resolve(there);
      };
      const gone = () => done(false);
      const timer = setTimeout(() => done(true), ms);
      const unsub = bus.subscribe((e) => {
        if (e.type !== 'run.updated' || !e.entityId) return;
        const run = ctx.db.get<{ agent_id: string; status: string }>(
          'SELECT agent_id, status FROM runs WHERE id = ?',
          e.entityId,
        );
        if (run?.agent_id !== agentId) return;
        if (
          run.status === 'queued' ||
          waitsForPush(ctx, e.entityId) ||
          waitsToShow(ctx, e.entityId)
        )
          done(true);
      });
      res.once('close', gone);
    });
  const claimNow = (body: unknown) => {
    runsAllowed();
    const ended: string[] = [];
    let claimed: ClaimRunResponse = claimRun(ctx, body, ended);
    // (1.16.0) Nothing for it: perhaps a chat of the same person waits for another AI. Taken here:
    // the steps below leave the request, and move only what its credential covers.
    const p = currentPrincipal();
    if (!claimed.run)
      optionally('waiting chats', () => {
        const passOn = (id: string) =>
          afterUsage({ handoffs: handOverWaiting(ctx, id, p) }, true).handoffs.length > 0;
        if (db.tx(() => takeWaiting(ctx, ClaimRunRequest.parse(body).as.id, passOn)))
          claimed = claimRun(ctx, body, ended);
      });
    if (!claimed.run)
      optionally('questions', () => {
        const { developerId } = getAgent(ctx, ClaimRunRequest.parse(body).as.id);
        if (settleQuestions(ctx, developerId)) claimed = claimRun(ctx, body, ended);
      });
    if (claimed.run)
      optionally('overlaps', () => {
        claimed = { ...claimed, run: tellNow(ctx, claimed.run!) };
      });
    // (1.9.3) Runs this claim ended (worker lost with a pending cancel, or on its last attempt)
    // take the same next steps as a worker's result: the autonomy loop, then the objective. The
    // claim has committed and its lease must reach the worker, so a failing step is only logged.
    followUpEnded(ended);
    const { as, can } = ClaimRunRequest.parse(body);
    const push = can?.includes('push') ? nextPush(ctx, as.id) : null;
    if (push) claimed = { ...claimed, push };
    const show = can?.includes('show') ? nextShow(ctx, as.id) : null;
    if (show) claimed = { ...claimed, show };
    if (claimed.run && can?.includes('brief'))
      optionally('brief', () => {
        const brief = briefFor(ctx, claimed.run!.id);
        if (brief) claimed = { ...claimed, brief };
      });
    return claimed;
  };
  /** (1.16.0) The worker has a run the moment there is one, instead of asking again and again. */
  route('POST', '/runs/claim', async ({ body, raw, res }) => {
    runsAllowed();
    const { as, waitSeconds = 0 } = ClaimRunRequest.parse(body);
    const until = Date.now() + waitSeconds * 1000;
    for (;;) {
      if (isLeaving(ctx, as.id)) return { run: null };
      const claimed = claimNow(body);
      const left = until - Date.now();
      if (claimed.run || claimed.push || claimed.show || left <= 0 || !res.once) return claimed;
      if (!(await runFor(as.id, Math.min(left, CLAIM_AGAIN_MS), res))) return { run: null };
      // Its credential may have been taken back meanwhile.
      if (authRequired) authenticateRequest(raw);
    }
  });
  route(
    'POST',
    '/runs/:runId/pushed',
    ({ params, body }) => (runsAllowed(), reportPush(ctx, params.runId!, body)),
  );
  route('GET', '/runs/:runId', ({ params }) => getRun(ctx, params.runId!));
  // Anything else than a whole number reaches SQLite as it is and comes back as a 500.
  const Count = z.coerce.number().int().optional();
  const RunEventsQuery = z.object({ since: Count, limit: Count });
  route('GET', '/runs/:runId/events', ({ params, query }) => {
    const q = RunEventsQuery.parse({
      since: query.since || undefined,
      limit: query.limit || undefined,
    });
    return listRunEvents(ctx, params.runId!, {
      ...(q.since === undefined ? {} : { sinceSeq: q.since }),
      ...(q.limit === undefined ? {} : { limit: q.limit }),
    });
  });
  route('GET', '/workers', ({ query }) =>
    listWorkerHealth(ctx, query.agent ? { agentId: query.agent.replace(/^agent:/, '') } : {}),
  );
  route(
    'POST',
    '/runs/:runId/approve',
    ({ params, body }) => (runsAllowed(), approveRun(ctx, params.runId!, body)),
  );
  route(
    'POST',
    '/runs/:runId/pause',
    ({ params, body }) => (runsAllowed(), pauseRun(ctx, params.runId!, body)),
  );
  route('POST', '/runs/:runId/cancel', ({ params, body }) => {
    // (1.9.3) A run that was not running is cancelled now: its objective takes its next step
    // (start the next ready task, or stop when nothing can continue). A running run only gets a
    // cancel request; its worker's result reaches the objective through /complete.
    const run = db.tx(() => {
      const r = cancelRun(ctx, params.runId!, body);
      if (runsOn && r.status === 'cancelled') owe(ctx, r.id, ['autonomy', 'objective']);
      return r;
    });
    afterAnswer(ctx, run.id);
    return run;
  });
  route(
    'POST',
    '/runs/:runId/resume',
    ({ params, body }) => (runsAllowed(), resumeRun(ctx, params.runId!, body)),
  );
  route(
    'POST',
    '/runs/:runId/heartbeat',
    ({ params, body }) => (
      runsAllowed(),
      {
        ...heartbeatRun(ctx, params.runId!, body),
        ...(pauseWanted(ctx, params.runId!) ? { pause: true } : {}),
      }
    ),
  );
  route(
    'POST',
    '/runs/:runId/spent',
    ({ params, body }) => (runsAllowed(), reportSpent(ctx, params.runId!, body)),
  );
  /** (1.20.0) Which lines of which files its AI has changed so far. */
  route(
    'POST',
    '/runs/:runId/work',
    ({ params, body }) => (runsAllowed(), workReported(ctx, params.runId!, body)),
  );
  route('POST', '/runs/:runId/live', ({ params, body }) => {
    runsAllowed();
    const said = reportLive(ctx, params.runId!, body);
    const { steps = [], now } = body as ReportLiveRequest;
    const files = [...steps, ...(now ? [now] : [])].filter((s) => s.kind === 'file');
    optionally('overlaps', () =>
      workSeen(
        ctx,
        params.runId!,
        files.map((s) => s.text),
      ),
    );
    return said;
  });
  route('POST', '/runs/:runId/parts', ({ params, body }) => {
    runsAllowed();
    const said = reportParts(ctx, params.runId!, body);
    const files = (body as ReportPartsRequest).changes.flatMap((c) =>
      'set' in c ? filesOfPart(c.set) : [],
    );
    if (said.took) optionally('overlaps', () => workSeen(ctx, params.runId!, files));
    return said;
  });
  /** (1.20.0) What others do now, for the AI in the middle of an answer. */
  route(
    'POST',
    '/runs/:runId/beside',
    ({ params, body }) => (runsAllowed(), besideNow(ctx, params.runId!, body)),
  );
  /** (1.19.0) What the person wants from the answer under way, the moment they want it. */
  route('POST', '/runs/:runId/orders', async ({ params, body, raw, res }) => {
    const { waitSeconds = 0 } = RunOrdersRequest.parse(body);
    const until = Date.now() + waitSeconds * 1000;
    for (;;) {
      runsAllowed();
      const now = ordersFor(ctx, params.runId!, body);
      const left = until - Date.now();
      if (now.orders.length || now.cancelRequested || left <= 0) return now;
      if (!(await changeOf(params.runId!, left, res))) return now;
      if (authRequired) authenticateRequest(raw);
    }
  });
  route('POST', '/runs/:runId/complete', ({ params, body }) => {
    runsAllowed();
    // Said before, and the answer was lost on its way: what follows it is done or owed already.
    const before = reportedBefore(ctx, params.runId!, body);
    if (before) {
      followUpEnded([before.id]);
      return before;
    }
    const { run, goesOn } = db.tx(() => {
      const ended = completeRun(ctx, params.runId!, settled(ctx, params.runId!, body));
      const modelLimit = (body as { modelLimit?: unknown }).modelLimit === true;
      return { run: ended, goesOn: passOn(ended, modelLimit) };
    });
    // What follows from its end, and (1.13.0) what a chat's answer has for teammates' AIs and what
    // came for it meanwhile: owed since the end was stored, so a server that stops here does it
    // when it starts again.
    afterAnswer(ctx, run.id);
    if (goesOn) return run;
    // An answer for a teammate is ready, or one that waited for this chat can start.
    optionally('questions', () => settleQuestions(ctx, run.ownerId));
    return run;
  });
  route('GET', '/agents/:agentId/autonomy', ({ params }) => ({
    policy: getAutonomyPolicy(ctx, params.agentId!),
  }));
  route('PUT', '/agents/:agentId/autonomy', ({ params, body }) =>
    setAutonomyPolicy(ctx, params.agentId!, body),
  );
  route('POST', '/agents/:agentId/run-policy', ({ params, body }) =>
    setRunPolicy(ctx, params.agentId!, body),
  );
  route('GET', '/coordination', ({ query }) => {
    const p = pid(query);
    return p
      ? coordinationSignals(ctx, p)
      : listProjects(ctx).flatMap((x) => coordinationSignals(ctx, x.id));
  });

  const sendJson = (res: ServerResponse, status: number, payload: unknown) => {
    res.statusCode = status;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify(payload));
  };
  /** Always as something to save: a browser that is sent to this address never shows it. */
  const sendFile = (res: ServerResponse, { file, bytes }: Download) => {
    res.statusCode = 200;
    res.setHeader('Content-Type', file.type);
    res.setHeader('Content-Length', bytes.byteLength);
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="file"; filename*=UTF-8''${encodeURIComponent(file.name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`,
    );
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    res.setHeader('Cache-Control', 'private, no-store');
    res.end(bytes);
  };
  const sendResult = (res: ServerResponse, data: unknown) =>
    data instanceof Download ? sendFile(res, data) : sendJson(res, res.statusCode, { data });
  const sendError = (res: ServerResponse, err: unknown) => {
    // The id the caller was given, and what was asked without its query (which may hold a ticket).
    const asked = `${String(res.getHeader(REQUEST_ID))} ${res.req.method} ${res.req.url?.split('?')[0]}`;
    if (res.headersSent) {
      // Too late for an error response (e.g. an open event stream): the client sees it end.
      console.error(`[backend] error after the response started (${asked})`, err);
      return void res.destroy();
    }
    let status = 500;
    let body: ApiError = { error: { code: 'internal_error', message: 'internal error' } };
    if (err instanceof AppError) {
      status = err.status;
      body = {
        error: {
          code: err.code,
          message: err.message,
          ...(err.details ? { details: err.details } : {}),
        },
      };
    } else if (err instanceof ZodError) {
      status = 400;
      body = {
        error: {
          code: 'validation_error',
          message: err.issues
            .map((i) => `${i.path.join('.') || '(body)'}: ${i.message}`)
            .join('; '),
          details: err.issues,
        },
      };
    } else {
      console.error(`[backend] unhandled error (${asked})`, err);
    }
    sendJson(res, status, body);
  };

  const readBytes = (req: IncomingMessage, max: number, refusal: () => AppError) =>
    new Promise<Buffer>((resolve, reject) => {
      let size = 0;
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => {
        const before = size;
        size += c.length;
        if (size <= max) return void chunks.push(c);
        // The rest is read and dropped: hanging up at once would reset the connection, and the
        // client would see a network failure (and try again) instead of this answer.
        if (before <= max) {
          chunks.length = 0;
          reject(refusal());
          const giveUp = setTimeout(() => req.destroy(), DISCARD_MS).unref();
          req.once('close', () => clearTimeout(giveUp));
        }
        if (size > max + MAX_DISCARD) req.destroy();
      });
      req.on('end', () => {
        if (size > max) return;
        resolve(Buffer.concat(chunks));
      });
      req.on('error', reject);
    });
  const readBody = async (req: IncomingMessage): Promise<unknown> => {
    const bytes = await readBytes(
      req,
      MAX_BODY,
      () => new AppError('payload_too_large', 'request body exceeds 1 MB', 413),
    );
    if (!bytes.length) return {};
    try {
      return JSON.parse(bytes.toString('utf8'));
    } catch {
      throw new AppError('validation_error', 'invalid JSON body', 400);
    }
  };

  const stream = (req: IncomingMessage, res: ServerResponse, query: Query) => {
    let principal: Principal | undefined;
    if (authRequired) {
      principal = tickets.redeem(query.ticket);
      const session =
        query.ticket === undefined ? dashboardSession(ctx, req, opts.allowedOrigins) : null;
      if (session) principal = principalOfSession(ctx, session);
      if (!principal)
        throw unauthorized('stream requires a fresh ticket from POST /v1/stream/ticket');
    }
    const project = query.project
      ? principal
        ? requestScope.run(principal, () => resolveProject(ctx, query.project!).id)
        : resolveProject(ctx, query.project).id
      : (query.projectId ?? null);
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    const owners = new Map<string, string | undefined>();
    /** (1.26.0) What an AI writes in a chat goes to who may read the chat. */
    const ofReadableChat = (chatId: string) => {
      if (!owners.has(chatId))
        owners.set(
          chatId,
          db.get<{ owner_id: string }>('SELECT owner_id FROM chats WHERE id = ?', chatId)?.owner_id,
        );
      const owner = owners.get(chatId);
      // Whom its owner let in is asked each time: that can end at any moment.
      return !owner || readsChatsOf(owner, principal) || mayReadChat(ctx, chatId, principal);
    };
    const reviewChats = new Map<string, string | null>();
    /**
     * A review of a chat's changes, or the run that reads them, is the chat's own. Which chat it
     * belongs to is settled before the first news of it, and never changes.
     */
    const ofReadableReview = (type: string, id: string) => {
      if (!reviewChats.has(id))
        reviewChats.set(
          id,
          db.get<{ chat_id: string }>(
            type === 'run.updated'
              ? `SELECT v.chat_id FROM runs r JOIN chat_reviews v
                   ON v.review_id = json_extract(r.doc, '$.workspace.reviewRequestId') WHERE r.id = ?`
              : 'SELECT chat_id FROM chat_reviews WHERE review_id = ?',
            id,
          )?.chat_id ?? null,
        );
      const chatId = reviewChats.get(id);
      return !chatId || ofReadableChat(chatId);
    };
    const write = (e: {
      seq: number;
      type: string;
      projectId: string | null;
      entityId?: string | null;
      data?: unknown;
    }) => {
      // Ended but not yet read to its end by a stalled client: a write now is an error.
      if (res.writableEnded || res.destroyed) return;
      if (project && e.projectId && e.projectId !== project) return;
      // It carries thinking, which is for people.
      if (e.type === 'chat.parts' && principal?.kind === 'agent') return;
      if (e.type === 'chat.live' && principal?.kind === 'agent') e = { ...e, data: undefined };
      if (principal && e.type.startsWith('chat.') && e.entityId && !ofReadableChat(e.entityId))
        return;
      if (
        principal &&
        (e.type === 'run.updated' || e.type.startsWith('review.')) &&
        e.entityId &&
        !ofReadableReview(e.type, e.entityId)
      )
        return;
      if (principal && e.projectId && !accessibleProjectIds(db, principal)!.has(e.projectId))
        return;
      // Each of these is the whole answer so far, so one left out for a reader that is behind loses
      // nothing, and a slow reader is not dropped for what it could not use anyway.
      if (e.type === 'chat.live' && res.writableLength > MAX_LIVE_BACKLOG) return;
      // The greeting has no id: it would reset the reader's Last-Event-ID to 0.
      const id = e.seq ? `id: ${e.seq}\n` : '';
      res.write(`${id}event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`);
      // Otherwise one reader that takes nothing grows the server's memory without end. The close
      // that follows unsubscribes it.
      if (res.writableLength > MAX_STREAM_BACKLOG) res.destroy();
    };
    res.write(`retry: 2000\n`);
    write({
      seq: 0,
      type: 'hello',
      projectId: null,
      ...{ entityId: null, at: new Date().toISOString() },
    });
    const last = Number(req.headers['last-event-id'] ?? query.since ?? 0);
    if (last > 0) for (const e of bus.since(last)) write(e);
    const unsub = bus.subscribe(write);
    // Before every end, not only on close: a client that has stopped reading never closes, and
    // the next event written to its ended response would take the whole process down.
    const stop = () => {
      clearInterval(ping);
      unsub();
    };
    const end = () => {
      stop();
      res.end();
    };
    const ping = setInterval(() => {
      // A revoked credential loses its live stream within one ping interval.
      if (principal) {
        // Also when it expired, or its person left or got another role (the client reconnects).
        try {
          const now = principalForCredential(db, principal.credentialId, ctx.now().toISOString());
          if (now.role !== principal.role) return end();
        } catch {
          return end();
        }
      }
      res.write(': ping\n\n');
    }, 15_000);
    // A reader that went away mid-write is ordinary; unheard, it would be an uncaught exception.
    res.on('error', stop);
    req.on('close', stop);
  };

  // Behind a local TLS proxy (tailscale serve, caddy) every socket is loopback. With trustProxy,
  // use the rightmost X-Forwarded-For entry, the one our own proxy appended, so failed-auth
  // limiting is per client device rather than shared. Never trusted from non-loopback sockets.
  const clientIp = (req: IncomingMessage) => {
    const sock = req.socket.remoteAddress ?? 'unknown';
    const xff = req.headers['x-forwarded-for'];
    if (!opts.trustProxy || !xff || !['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(sock))
      return sock;
    const last = String(Array.isArray(xff) ? xff.at(-1) : xff)
      .split(',')
      .at(-1)
      ?.trim();
    return last || sock;
  };
  /** Does the request carry a currently valid credential? Never counts a failure. */
  function hasCredential(req: IncomingMessage): boolean {
    const m = /^Bearer (\S+)$/.exec(req.headers.authorization ?? '');
    try {
      if (!m) return !!dashboardSession(ctx, req, opts.allowedOrigins);
      authenticate(db, m[1]!, ctx.now().toISOString());
      return true;
    } catch {
      return false;
    }
  }
  function authenticateRequest(req: IncomingMessage): Principal {
    const session = dashboardSession(ctx, req, opts.allowedOrigins);
    if (session) return principalOfSession(ctx, session);
    const m = /^Bearer (\S+)$/.exec(req.headers.authorization ?? '');
    try {
      if (!m) throw unauthorized('missing bearer credential');
      return authenticate(db, m[1]!, ctx.now().toISOString());
    } catch (e) {
      // Only guesses count. A dashboard that is signed out, or whose sign-in has ended, keeps
      // asking, and must not lock out everyone who shares its address.
      if (m && !isKnownCredential(db, m[1]!)) limiter.fail(clientIp(req));
      throw e;
    }
  }

  /** The request target comes from the network and need not be a valid URL (e.g. "//"). */
  function parseTarget(target = '/'): URL {
    try {
      const url = new URL(target, 'http://127.0.0.1');
      decodeURIComponent(url.pathname); // route parameters are decoded later
      return url;
    } catch {
      throw new AppError('validation_error', 'malformed request URL', 400);
    }
  }

  const paramsOf = (r: Route, pathname: string) => {
    const m = r.re.exec(pathname)!;
    return Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1]!)]));
  };
  /**
   * The two reads that also write: an inbox fetched without `peek` is marked delivered, and an
   * agent's read of a project's context is recorded.
   */
  const marksOnRead = (path: string, q: Query) =>
    path === '/inbox'
      ? q.peek !== 'true' && q.peek !== '1'
      : /^\/projects\/[^/]+\/context$/.test(path) && q.for !== undefined;
  /**
   * A browser sent it for a page that is neither this server's own nor a dashboard named in
   * `allowedOrigins` (whose requests carry an Origin, checked before). Such a page cannot read the
   * answer, but the request would still do what it does, and in local mode nothing else asks who
   * it is from. Browsers say so themselves; a command line sends no such header.
   */
  const fromAnotherPage = (req: IncomingMessage) => {
    const site = req.headers['sec-fetch-site'];
    return !req.headers.origin && site !== undefined && site !== 'same-origin' && site !== 'none';
  };
  const pathOf = (pathname: string) => pathname.slice(API_PREFIX.length).replace(/\/$/, '');

  /** Run a route as an authenticated caller: bind the actor, guard ids, then prune the response. */
  function perform(principal: Principal, r: Route, path: string, q: Req): unknown {
    return requestScope.run(principal, () => {
      bindActor(principal, q.body, q.query);
      guardParams(db, principal, q.params, r.guest);
      guardReferences(db, principal, q.body, path.startsWith('/runs/'));
      if (path === '/inbox') guardInbox(db, principal, q.query);
      if (r.method === 'POST' && path === '/events') guardEventSessions(db, principal, q.body);
      const out = r.handler(q);
      if (out instanceof Download) return out;
      return isAsync(out)
        ? out.then((x) => sanitize(db, principal, x))
        : sanitize(db, principal, out);
    });
  }

  /**
   * (1.11.0) A /v1 request made inside the server for an already authenticated caller, with every
   * check the HTTP route has. `target` is relative to /v1 and may carry a query string.
   */
  async function dispatch(principal: Principal, method: string, target: string, body?: unknown) {
    const url = parseTarget(API_PREFIX + target);
    const r = routes.find((x) => x.method === method && x.re.test(url.pathname));
    if (!r) throw notFound('route', `${method} ${url.pathname}`);
    return perform(principal, r, pathOf(url.pathname), {
      params: paramsOf(r, url.pathname),
      query: Object.fromEntries(url.searchParams.entries()),
      // As over HTTP: plain JSON, detached from the caller's objects.
      body: body === undefined ? {} : (JSON.parse(JSON.stringify(body)) as unknown),
      raw: undefined as never,
      res: { statusCode: 200 } as ServerResponse,
    });
  }

  async function handle(req: IncomingMessage, res: ServerResponse) {
    // On every answer: somebody who reports an error can name it, and the log line carries it.
    res.setHeader(REQUEST_ID, randomUUID());
    // DNS-rebinding protection: only loopback Host headers are served.
    const host = (req.headers.host ?? '').replace(/:\d+$/, '').toLowerCase();
    if (!allowedHosts.has(host)) {
      return sendJson(res, 403, {
        error: { code: 'forbidden_origin', message: 'Host header not allowed' },
      });
    }
    // Sign-in pages, OAuth and /mcp: outside /v1, with their own formats and origin rules.
    if (modules.length && !(req.url ?? '').startsWith(`${API_PREFIX}/`)) {
      try {
        const url = parseTarget(req.url);
        for (const m of modules) if (await m.http?.(req, res, url)) return;
      } catch (err) {
        return sendError(res, err);
      }
    }
    // Cross-origin protection: browsers send Origin; only the configured dashboard is allowed.
    const origin = req.headers.origin;
    if (origin) {
      if (!opts.allowedOrigins.includes(origin)) {
        return sendJson(res, 403, {
          error: { code: 'forbidden_origin', message: `origin ${origin} not allowed` },
        });
      }
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      // For the cookie of somebody signed in with GitHub, and only for the dashboards named above.
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Last-Event-ID, Authorization');
    }
    if (req.method === 'OPTIONS') {
      res.statusCode = 204;
      return res.end();
    }
    try {
      const url = parseTarget(req.url);
      const query: Query = Object.fromEntries(url.searchParams.entries());
      // (1.7.3) A blocked address still serves requests with a valid credential: behind a
      // local proxy without forwarded-address trust every client shares one address, and one
      // failing (e.g. revoked) client must not lock everyone out. Credentials and invite codes
      // are too long to guess, so the limit only dampens noise; failing and anonymous requests
      // (invite acceptance included) stay limited, and nothing here resets the count.
      if (authRequired && limiter.blocked(clientIp(req)) && !hasCredential(req)) {
        throw new AppError(
          'rate_limited',
          'too many failed authentication attempts; retry later',
          429,
        );
      }
      if (req.method === 'GET' && url.pathname === `${API_PREFIX}/stream`)
        return stream(req, res, query);
      const r = routes.find((x) => x.method === req.method && x.re.test(url.pathname));
      if (!r) throw notFound('route', `${req.method} ${url.pathname}`);
      let body: unknown = {};
      if (r.raw) {
        if (authRequired) authenticateRequest(req); // before a large body, not after it
        body = await readBytes(req, MAX_FILE_BYTES, tooLarge);
      } else if (req.method !== 'GET' && req.method !== 'DELETE') {
        const ct = req.headers['content-type'] ?? '';
        if (!ct.startsWith('application/json')) {
          throw new AppError('validation_error', 'Content-Type must be application/json', 415);
        }
        body = await readBody(req);
      }
      const params = paramsOf(r, url.pathname);
      res.statusCode = r.status ?? 200;
      const path = pathOf(url.pathname);
      if (req.method === 'GET' && marksOnRead(path, query) && fromAnotherPage(req))
        throw forbidden('not for a page of another site');
      if (!authRequired || PUBLIC.has(`${req.method} ${path}`)) {
        const data = await r.handler({ params, query, body, raw: req, res });
        return sendResult(res, data);
      }
      // Shared server: authenticate, bind the actor, guard ids, then prune the response.
      const principal = authenticateRequest(req);
      const data = await perform(principal, r, path, { params, query, body, raw: req, res });
      sendResult(res, data);
    } catch (err) {
      sendError(res, err);
    }
  }

  const server = createServer((req, res) => void handle(req, res));
  const moduleRoute: ModuleDeps['route'] = (method, path, handler, o) => {
    if (o?.public) PUBLIC.add(`${method} ${path}`);
    route(method, path, handler as Handler, o?.status);
  };
  modules.push(
    computersModule({
      ctx,
      config: authRequired && runsOn ? opts.computers : undefined,
      server,
      subscribe: (l) => bus.subscribe(l),
      route: moduleRoute,
      me,
      limiter,
      clientIp,
    }),
  );
  if (authRequired && runsOn) {
    let soon = false;
    let closed = false;
    const look = () => {
      if (soon) return;
      soon = true;
      // An event comes from the middle of a change: what it means is looked at after it.
      setImmediate(() => {
        soon = false;
        if (!closed) optionally('AIs in a new project', () => enlistOwnAis(ctx));
      });
    };
    const stop = bus.subscribe((e) => void (e.type === 'project.created' && look()));
    modules.push({
      close: () => {
        closed = true;
        stop();
      },
    });
    look();
  }
  const connect = (github: NonNullable<AppOptions['github']>) => {
    const deps: ModuleDeps = {
      ctx,
      opts: { ...opts, github },
      route: moduleRoute,
      me,
      publicUrl,
      clientIp,
      readBody,
      limiter,
      dispatch,
    };
    modules.push(identityModule(deps), oauthModule(deps), mcpModule(deps));
    connectOn = true;
  };
  /** Where the GitHub App is made, with a code that works once. Null when there is nothing to do. */
  let setupUrl: string | null = null;
  if (authRequired) {
    const setup = opts.githubSetup;
    const github = opts.github ?? (setup && storedGithubApp(db, setup));
    if (github) connect(github);
    else if (setup && opts.publicUrl) {
      const page = setupModule({
        ctx,
        setup,
        publicUrl: opts.publicUrl,
        dashboardUrl: opts.dashboardUrl ?? opts.allowedOrigins[0] ?? opts.publicUrl,
        done(made) {
          modules.splice(modules.indexOf(page), 1);
          connect(made);
        },
      });
      modules.push(page);
      setupUrl = page.url;
    }
  }
  let closed = false;
  // (1.9.2) One timer, set for the earliest objective deadline (never a polling loop): an
  // overdue objective stops and its owner is told even when no worker is active to notice.
  let deadlineTimer: ReturnType<typeof setTimeout> | undefined;
  function armDeadline(minMs = 1000) {
    if (deadlineTimer) clearTimeout(deadlineTimer);
    deadlineTimer = undefined;
    if (closed) return;
    const next = nextObjectiveDeadline(ctx);
    if (!next) return;
    // Just after the deadline (expiry is "past", not "at"); at most ~24 days per setTimeout.
    const ms = Math.min(
      Math.max(Date.parse(next) - ctx.now().getTime() + 1000, minMs),
      2 ** 31 - 1,
    );
    deadlineTimer = setTimeout(() => {
      let failed = false;
      try {
        const n = expireOverdueObjectives(ctx);
        if (n) console.warn(`[ycs] objectives: ${n} stopped at their duration limit`);
      } catch (e) {
        failed = true;
        console.warn(`[ycs] objectives: deadline check failed: ${(e as Error).message}`);
      }
      // A failing check is retried a minute later, not in a tight loop.
      armDeadline(failed ? 60_000 : 1000);
    }, ms);
    deadlineTimer.unref();
  }
  armDeadline();
  /** Reap expired leases whose runs are cancelled, timed out, or out of attempts. */
  const reap = () => {
    if (!runsOn) return;
    try {
      const ended = reapExpiredRuns(ctx);
      if (ended.length) followUpEnded(ended);
    } catch (e) {
      console.warn(`[ycs] reaper: ${(e as Error).message}`);
    }
  };
  /** What time or a stop left to do: now, for a server that was off, and every hour. */
  const tidy = () => {
    try {
      eraseUnsent(ctx);
      eraseOldChats(ctx);
      if (runsOn) {
        reap();
        afterRestart(ctx);
        settleQuestions(ctx);
        settleClashes(ctx);
      }
    } catch (e) {
      console.warn(`[ycs] erasing: ${(e as Error).message}`);
    }
    try {
      tellDaily(
        ctx,
        (projectId, words) => void slackDaily(ctx, post, projectId, words).catch(() => {}),
      );
    } catch (e) {
      console.warn(`[ycs] channel: the day's post: ${(e as Error).message}`);
    }
    // On a Monday morning, the week before. What fails may hold the channel's address: not logged.
    void slackWeekly(ctx, post).catch(() => {});
    try {
      forgetBeforeUpdate(opts.dbPath, Date.now() - 7 * 24 * 3_600_000);
    } catch (e) {
      console.warn(`[ycs] erasing an old copy: ${(e as Error).message}`);
    }
  };
  /** Scheduled messages whose time has come. Once a minute: the hourly tidy is too coarse for a time of day. */
  const sendScheduled = () => {
    if (!runsOn) return;
    try {
      runSchedules(ctx);
    } catch (e) {
      console.warn(`[ycs] schedules: ${(e as Error).message}`);
    }
  };
  tidy();
  sendScheduled();
  const tidyTimer = setInterval(tidy, 3_600_000);
  tidyTimer.unref();
  const scheduleTimer = setInterval(sendScheduled, 60_000);
  scheduleTimer.unref();
  const reapTimer = setInterval(reap, 60_000);
  reapTimer.unref();
  /** A read inside the server as one person; without sign-in, as the route stands. */
  const readAs = async (as: Principal | undefined, target: string) => {
    if (as) return dispatch(as, 'GET', target);
    const url = parseTarget(API_PREFIX + target);
    const r = routes.find((x) => x.method === 'GET' && x.re.test(url.pathname));
    if (!r) throw notFound('route', url.pathname);
    return r.handler({
      params: paramsOf(r, url.pathname),
      query: Object.fromEntries(url.searchParams.entries()),
      ...{ body: {}, raw: undefined as never, res: { statusCode: 200 } as ServerResponse },
    });
  };
  const waiting = watchWaiting({
    ...{ ctx, authRequired, read: readAs, post, vapid: opts.push },
    dashboardUrl: opts.dashboardUrl ?? opts.allowedOrigins?.[0] ?? '',
    ...(opts.waitingSettleMs === undefined ? {} : { settleMs: opts.waitingSettleMs }),
  });
  // What waits now was there before this start: only what comes from here on is told.
  void waiting.known();
  const unwatch = bus.subscribe(waiting.changed);
  /** Idempotent shutdown: stop accepting, drop open (incl. SSE) connections, close the DB. */
  const close = () =>
    new Promise<void>((resolve) => {
      if (closed) return resolve();
      closed = true;
      if (deadlineTimer) clearTimeout(deadlineTimer);
      clearInterval(tidyTimer);
      clearInterval(scheduleTimer);
      clearInterval(reapTimer);
      unwatch();
      waiting.close();
      for (const m of modules) m.close?.();
      server.close(() => {
        db.close();
        resolve();
      });
      server.closeAllConnections();
    });
  return { server, ctx, bus, db, close, dispatch, setupUrl, waiting };
}
