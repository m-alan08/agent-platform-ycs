/**
 * Typed client for the YCS local API. Thin: request types come from @ycs/protocol, responses are
 * the protocol record types. Works in Node >= 18 and browsers (uses global fetch).
 */
import type {
  ChannelHit,
  ChatHit,
  DeletedChat,
  DeletedChatDetail,
  UpdateChatRequest,
  ChatDetail,
  ChatFile,
  FileUsage,
  RunFiles,
  ChatLive,
  ChatBrief,
  ChatThinking,
  BesideRequest,
  BesideResponse,
  AnswerOverlapRequest,
  ReportLiveRequest,
  ReportWorkRequest,
  ReportWorkResponse,
  ReportModelsRequest,
  AgentSetup,
  AnswerAskRequest,
  ChatPart,
  ChatParts,
  ReportPartsRequest,
  ReportPartsResponse,
  FollowTurnRequest,
  Followable,
  FollowTurnResponse,
  ReportSetupRequest,
  RunOrdersRequest,
  RunOrdersResponse,
  SetChatModeRequest,
  ShowRefRequest,
  RefKey,
  ReportRefsRequest,
  NextMessage,
  ChatListItem,
  ChatPerson,
  ChatOptions,
  ChatReviewActionRequest,
  ChatReviewers,
  StartChatReviewRequest,
  SendToChatRequest,
  StartChatRequest,
  KeepChatRequest,
  ScheduleList,
  ChatSchedule,
  CreateScheduleRequest,
  UpdateScheduleRequest,
  StopChatRequest,
  GoBackRequest,
  ClaimRunRequest,
  ClaimRunResponse,
  FixPullRequestRequest,
  OpenPullRequestRequest,
  PushChatRequest,
  PushToken,
  PushTokenRequest,
  CloneTokenRequest,
  ReportPushRequest,
  CompleteRunRequest,
  CreateRunRequest,
  Run,
  RunActionRequest,
  RunEvent,
  ReportSpentRequest,
  RunHeartbeatRequest,
  RunHeartbeatResponse,
  RunPolicy,
  WorkerHealth,
  AutonomyPolicy,
  Objective,
  ObjectiveDetail,
  CreateObjectiveRequest,
  CancelObjectiveRequest,
  SetAutonomyPolicyRequest,
  SetRunPolicyRequest,
  AckMessageRequest,
  ActivityEvent,
  ActorRef,
  AddMemoryRequest,
  AgentQuestion,
  AskWhoKnowsRequest,
  IssueList,
  WhoKnows,
  ChatHandover,
  HandOverChatRequest,
  AddProposalRequest,
  ChatGuests,
  DismissProposalRequest,
  LetInRequest,
  HandoverActionRequest,
  HandoverPreview,
  Channel,
  ChannelMineRequest,
  ChannelOrganization,
  Joining,
  ChannelPost,
  ChannelsView,
  CreateChannelRequest,
  EditPostRequest,
  PostRequest,
  PostThread,
  PostsPage,
  UpdateChannelRequest,
  AllowQuestionRequest,
  QuestionActionRequest,
  SeenChatRequest,
  PersonMemory,
  ProjectGuide,
  UpdatePersonMemoryRequest,
  UpdateProjectGuideRequest,
  ApproveOwnerLookRequest,
  OwnerLook,
  OwnerLookRow,
  ProjectRules,
  SetProjectRulesRequest,
  PushInfo,
  SetSlackLinkRequest,
  SlackLink,
  SubscribePushRequest,
  UnsubscribePushRequest,
  TeamWeek,
  AgentSession,
  AgentSummary,
  AssignTaskRequest,
  CancelReviewRequest,
  ConversationSummary,
  CreateHandoffRequest,
  CreateProjectRequest,
  CreateReviewRequest,
  CreateTaskRequest,
  CoordinationSignal,
  Developer,
  ErrorCode,
  EvidenceRef,
  FailMessageRequest,
  Handoff,
  Health,
  HeartbeatRequest,
  HumanApproval,
  HumanApprovalRequest,
  InboxResponse,
  IngestEventsRequest,
  IngestEventsResponse,
  Message,
  Overview,
  Project,
  ProjectContext,
  ProjectDecision,
  RecordDecisionRequest,
  RecordEvidenceRequest,
  RegisterAgentRequest,
  RegisterAgentResponse,
  Repository,
  ReviewDetail,
  CoordinationSummary,
  ReviewRequest,
  ReviewResult,
  SendMessageRequest,
  SubmitReviewResultRequest,
  Task,
  TaskDetail,
  UpdateTaskRequest,
  UpsertDeveloperRequest,
  AcceptInviteRequest,
  AcceptInviteResponse,
  CreateCredentialResponse,
  CreateInviteRequest,
  CreateInviteResponse,
  CredentialInfo,
  Me,
  ProjectAccessEntry,
  ProjectAccessRequest,
  ClaimRequest,
  ClaimResponse,
  RelatedTask,
  ReleaseClaimRequest,
  CoordinateClaimRequest,
  TransferTaskRequest,
  ResolveFindingRequest,
  WorkClaim,
  AgentUsage,
  ReportUsageRequest,
  ReportUsageResponse,
  SetMemberRequest,
  TeamMember,
  TeamOverview,
  LimitBoard,
  Connection,
  ConnectRepoRequest,
  ConnectRepoResponse,
  AppSignInRequest,
  OwnAiKey,
  OwnAiRequest,
  ExchangeCodeRequest,
  GithubRepos,
  SignInResponse,
  StartSessionResponse,
  Computer,
  JoinComputerRequest,
  JoinComputerResponse,
  SignInCodeRequest,
  SignInOnComputerRequest,
  TeamComputer,
} from '@ycs/protocol';
import { LEASE_HEADER, actorKey } from '@ycs/protocol';

export const DEFAULT_API_URL = 'http://127.0.0.1:4317/v1';

export class YcsApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: ErrorCode | 'network_error',
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = 'YcsApiError';
  }
}

type ApiErrorBody = { code: ErrorCode; message: string };
type Q = Record<string, string | number | boolean | undefined | null>;
const qs = (q: Q = {}) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(q))
    if (v !== undefined && v !== null && v !== '') p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : '';
};
const enc = encodeURIComponent;

export interface ClientOptions {
  baseUrl?: string;
  fetch?: typeof fetch;
  /** Bearer credential for shared servers (developer `ycs_h_…` or agent `ycs_a_…`). */
  token?: string;
  /** Retries for network failures on safe requests (GET, idempotent message sends). Default 2. */
  retries?: number;
  /**
   * How long one request may take before it counts as a network failure. Default 30 s. One that the
   * server holds (`waitSeconds`) has that long more, and a file twenty times as long.
   */
  timeoutMs?: number;
}

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);
/** Refuse to send a credential in clear text anywhere but this machine. */
export function assertSafeTransport(baseUrl: string, token: string | undefined): void {
  if (!token) return;
  const u = new URL(baseUrl);
  if (u.protocol !== 'https:' && !LOOPBACK.has(u.hostname)) {
    throw new YcsApiError(
      0,
      'forbidden',
      `refusing to send a credential over ${u.protocol}// to ${u.hostname}: shared servers must use https`,
    );
  }
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** A file or a whole folder on a slow line: ten minutes with the default limit. */
const FILE_TIMES = 20;

export class YcsClient {
  readonly baseUrl: string;
  readonly token: string | undefined;
  private readonly f: typeof fetch;
  private readonly retries: number;
  private readonly timeoutMs: number;

  constructor(opts: ClientOptions = {}) {
    this.baseUrl = (opts.baseUrl ?? DEFAULT_API_URL).replace(/\/$/, '');
    this.token = opts.token;
    this.retries = opts.retries ?? 2;
    this.timeoutMs = opts.timeoutMs ?? 30_000;
    this.f = opts.fetch ?? globalThis.fetch.bind(globalThis);
    assertSafeTransport(this.baseUrl, this.token);
  }

  /** `body` is sent as JSON, or as it is when it is the contents of a file. */
  async request<T>(
    method: string,
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
    signal?: AbortSignal,
  ): Promise<T> {
    const raw = body instanceof Uint8Array || body instanceof Blob;
    // A network that went silent closes nothing: without a limit a sign of life would hang for
    // minutes while its lease runs out. Each try has its own.
    const held = raw ? 0 : ((body as { waitSeconds?: unknown } | undefined)?.waitSeconds ?? 0);
    const limit = () =>
      AbortSignal.timeout(
        raw ? this.timeoutMs * FILE_TIMES : this.timeoutMs + (Number(held) || 0) * 1000,
      );
    let res: Response;
    let text: string;
    // Retrying is safe for reads and for message sends carrying a clientMessageId (deduplicated).
    const idempotent =
      method === 'GET' ||
      (method === 'POST' &&
        path === '/messages' &&
        !!(body as { clientMessageId?: string } | undefined)?.clientMessageId);
    for (let attempt = 0; ; attempt++) {
      try {
        res = await this.f(this.baseUrl + path, {
          method,
          // The YCS API never redirects. Refusing redirects keeps a bearer token from following
          // one to another origin, whatever the server or a man-in-the-middle answers.
          redirect: 'error',
          signal: signal ? AbortSignal.any([signal, limit()]) : limit(),
          headers: {
            ...(body !== undefined
              ? { 'Content-Type': raw ? 'application/octet-stream' : 'application/json' }
              : {}),
            ...headers,
            ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}),
          },
          ...(body !== undefined ? { body: raw ? (body as Blob) : JSON.stringify(body) } : {}),
        });
        // A TLS proxy (tailscale serve, caddy) answers 502-504 while the backend restarts.
        if (idempotent && [502, 503, 504].includes(res.status) && attempt < this.retries) {
          await sleep(300 * 3 ** attempt);
          continue;
        }
        // Inside the try: the connection can also break while the answer is being read.
        text = await res.text();
        break;
      } catch (e) {
        if (idempotent && attempt < this.retries) {
          await sleep(300 * 3 ** attempt);
          continue;
        }
        throw new YcsApiError(
          0,
          'network_error',
          `cannot reach YCS backend at ${this.baseUrl}: ${(e as Error).message}`,
        );
      }
    }
    let json: { data?: T; error?: { code: ErrorCode; message: string; details?: unknown } } = {};
    try {
      json = text ? JSON.parse(text) : {};
    } catch {
      throw new YcsApiError(res.status, 'internal_error', `non-JSON response (${res.status})`);
    }
    if (!res.ok || json.error) {
      throw new YcsApiError(
        res.status,
        json.error?.code ?? 'internal_error',
        json.error?.message ?? res.statusText,
        json.error?.details,
      );
    }
    return json.data as T;
  }

  /** The contents of a file. */
  download = (fileId: string): Promise<Blob> => this.contents(`/files/${enc(fileId)}`);
  /** (1.17.0) The working folder that a run starts from. `have`: the run that left the one here. */
  runFolder = (runId: string, have?: string): Promise<Blob> =>
    this.contents(`/runs/${enc(runId)}/folder${qs({ have })}`);

  private async contents(path: string): Promise<Blob> {
    for (let attempt = 0; ; attempt++) {
      try {
        const res = await this.f(this.baseUrl + path, {
          redirect: 'error',
          signal: AbortSignal.timeout(this.timeoutMs * FILE_TIMES),
          headers: this.token ? { Authorization: `Bearer ${this.token}` } : {},
        });
        if (res.ok) return await res.blob();
        const e = ((await res.json().catch(() => null)) as { error?: ApiErrorBody } | null)?.error;
        throw new YcsApiError(res.status, e?.code ?? 'internal_error', e?.message ?? 'no file');
      } catch (e) {
        if (e instanceof YcsApiError && e.status < 500) throw e;
        if (attempt >= this.retries)
          throw e instanceof YcsApiError
            ? e
            : new YcsApiError(
                0,
                'network_error',
                `the file did not arrive: ${(e as Error).message}`,
              );
        await sleep(300 * 3 ** attempt);
      }
    }
  }

  // system
  health = () => this.request<Health>('GET', '/health');
  me = () => this.request<Me>('GET', '/me');

  // identity & access (shared servers)
  // sign-in with GitHub, repositories and connected AI apps (1.11.0)
  appSignIn = (body: AppSignInRequest) =>
    this.request<StartSessionResponse>('POST', '/auth/app', body);
  addOwnAi = (body: OwnAiRequest) => this.request<OwnAiKey>('POST', '/ais', body);
  removeOwnAi = (agentId: string) => this.request<{ removed: true }>('DELETE', `/ais/${agentId}`);
  exchangeCode = (body: ExchangeCodeRequest) =>
    this.request<SignInResponse>('POST', '/auth/github/exchange', body);
  /** (1.16.0) A browser's cookie in place of its key. */
  keyToCookie = () => this.request<StartSessionResponse>('POST', '/auth/session', {});
  signOut = () => this.request<{ ok: true }>('DELETE', '/auth/session');
  linkGithub = () => this.request<{ url: string }>('POST', '/auth/github/link', {});
  switchOrganization = (workspaceId: string) =>
    this.request<SignInResponse>('POST', '/auth/switch', { workspaceId });
  acknowledgeNotice = () => this.request<{ ok: true }>('POST', '/me/notice', {});
  githubRepos = () => this.request<GithubRepos>('GET', '/github/repos');
  connectRepo = (body: ConnectRepoRequest) =>
    this.request<ConnectRepoResponse>('POST', '/github/connect', body);
  connections = () => this.request<Connection[]>('GET', '/connections');
  revokeConnection = (id: string) =>
    this.request<Connection>('POST', `/connections/${enc(id)}/revoke`, {});
  createInvite = (body: CreateInviteRequest = {}) =>
    this.request<CreateInviteResponse>('POST', '/auth/invites', body);
  acceptInvite = (body: AcceptInviteRequest) =>
    this.request<AcceptInviteResponse>('POST', '/auth/accept', body);
  listCredentials = () => this.request<CredentialInfo[]>('GET', '/auth/credentials');
  createCredential = (label: string) =>
    this.request<CreateCredentialResponse>('POST', '/auth/credentials', { label });
  revokeCredential = (id: string) =>
    this.request<CredentialInfo>('POST', `/auth/credentials/${enc(id)}/revoke`, {});
  streamTicket = () =>
    this.request<{ ticket: string; expiresInSeconds: number }>('POST', '/stream/ticket', {});
  projectAccess = (project: string) =>
    this.request<ProjectAccessEntry[]>('GET', `/projects/${enc(project)}/access`);
  setProjectAccess = (project: string, body: ProjectAccessRequest) =>
    this.request<ProjectAccessEntry[]>('POST', `/projects/${enc(project)}/access`, body);
  /** (1.24.0) For the founder: who can push on GitHub and has not joined. */
  joining = (project: string) => this.request<Joining>('GET', `/projects/${enc(project)}/joining`);
  /** (1.24.0) In which of the caller's organizations a channel is. */
  channelOrganization = (id: string) =>
    this.request<ChannelOrganization>('GET', `/channels/${enc(id)}/organization`);
  overview = (q: { project?: string; provider?: string; developerId?: string } = {}) =>
    this.request<Overview>('GET', `/overview${qs(q)}`);

  // workspace
  listProjects = () => this.request<Project[]>('GET', '/projects');
  createProject = (body: CreateProjectRequest) =>
    this.request<{ project: Project; repositories: Repository[] }>('POST', '/projects', body);
  projectContext = (project: string, forActor?: ActorRef) =>
    this.request<ProjectContext>(
      'GET',
      `/projects/${enc(project)}/context${qs({ for: forActor ? actorKey(forActor) : undefined })}`,
    );
  listDevelopers = () => this.request<Developer[]>('GET', '/developers');
  upsertDeveloper = (body: UpsertDeveloperRequest) =>
    this.request<Developer>('POST', '/developers', body);

  // chats (1.12.0)
  /** `owner`: one person's, 50 at a time; `before`: the last one shown. */
  listChats = (o: { owner?: string; before?: Pick<ChatListItem, 'id' | 'updatedAt'> } = {}) =>
    this.request<ChatListItem[]>(
      'GET',
      `/chats${qs({ owner: o.owner, before: o.before && `${o.before.updatedAt},${o.before.id}` })}`,
    );
  chatPeople = () => this.request<ChatPerson[]>('GET', '/chats/people');
  /** `version` (1.15.0): any message of the version to show. Absent: the newest. */
  getChat = (chatId: string, version?: string) =>
    this.request<ChatDetail>('GET', `/chats/${enc(chatId)}${qs({ version })}`);
  updateChat = (chatId: string, body: UpdateChatRequest) =>
    this.request<ChatListItem>('PATCH', `/chats/${enc(chatId)}`, body);
  deleteChat = (chatId: string, as: string) =>
    this.request<{ ok: true }>('DELETE', `/chats/${enc(chatId)}${qs({ as })}`);
  searchChats = (q: string, owner?: string) =>
    this.request<ChatHit[]>('GET', `/chats/search${qs({ q, owner })}`);
  /** (1.27.0) Messages in channels. */
  searchChannels = (q: string) => this.request<ChannelHit[]>('GET', `/channels/search${qs({ q })}`);
  // For the founder, until they are erased.
  deletedChats = () => this.request<DeletedChat[]>('GET', '/chats/deleted');
  deletedChat = (chatId: string, version?: string) =>
    this.request<DeletedChatDetail>('GET', `/chats/deleted/${enc(chatId)}${qs({ version })}`);
  deletedThinking = (chatId: string, runId: string) =>
    this.request<ChatThinking>('GET', `/chats/deleted/${enc(chatId)}/thinking/${enc(runId)}`);
  eraseDeletedChat = (chatId: string, as: string) =>
    this.request<{ ok: true }>('DELETE', `/chats/deleted/${enc(chatId)}${qs({ as })}`);
  /** `as` is "human:<id>": the person whose AIs are asked for. */
  chatOptions = (as: string) => this.request<ChatOptions>('GET', `/chats/options${qs({ as })}`);
  startChat = (body: StartChatRequest) => this.request<ChatDetail>('POST', '/chats', body);
  /** Of a set of chats that got the same first message: this one is kept. */
  keepChat = (chatId: string, body: KeepChatRequest) =>
    this.request<ChatDetail>('POST', `/chats/${enc(chatId)}/keep`, body);
  /** Scheduled chats: the caller's own messages that are sent later. `as` is "human:<id>". */
  schedules = (as: string) => this.request<ScheduleList>('GET', `/schedules${qs({ as })}`);
  createSchedule = (body: CreateScheduleRequest) =>
    this.request<ChatSchedule>('POST', '/schedules', body);
  updateSchedule = (scheduleId: string, body: UpdateScheduleRequest) =>
    this.request<ChatSchedule>('PATCH', `/schedules/${enc(scheduleId)}`, body);
  deleteSchedule = (scheduleId: string, as: string) =>
    this.request<{ ok: true }>('DELETE', `/schedules/${enc(scheduleId)}${qs({ as })}`);
  sendToChat = (chatId: string, body: SendToChatRequest) =>
    this.request<ChatDetail>('POST', `/chats/${enc(chatId)}/messages`, body);
  /** (1.14.0) The answer being written; null when there is none. */
  chatLive = (chatId: string) => this.request<ChatLive | null>('GET', `/chats/${enc(chatId)}/live`);
  chatThinking = (chatId: string, runId: string) =>
    this.request<ChatThinking>('GET', `/chats/${enc(chatId)}/thinking/${enc(runId)}`);
  /** What the AI of this answer was given when it took over at a limit. For people only. */
  chatBrief = (chatId: string, runId: string) =>
    this.request<ChatBrief>('GET', `/chats/${enc(chatId)}/briefs/${enc(runId)}`);
  reportLive = (runId: string, body: ReportLiveRequest) =>
    this.request<{ ok: true; cancelRequested?: true }>('POST', `/runs/${enc(runId)}/live`, body);
  /** (1.20.0) Which lines its AI has changed so far. */
  reportWork = (runId: string, body: ReportWorkRequest) =>
    this.request<ReportWorkResponse>('POST', `/runs/${enc(runId)}/work`, body);
  /** (1.19.0) The parts of an answer, for its worker. */
  reportParts = (runId: string, body: ReportPartsRequest, signal?: AbortSignal) =>
    this.request<ReportPartsResponse>('POST', `/runs/${enc(runId)}/parts`, body, {}, signal);
  runOrders = (runId: string, body: RunOrdersRequest, signal?: AbortSignal) =>
    this.request<RunOrdersResponse>('POST', `/runs/${enc(runId)}/orders`, body, {}, signal);
  /** (1.20.0) What other chats in the same place do now. `files`: what this one is about to change. */
  besideRun = (runId: string, body: BesideRequest) =>
    this.request<BesideResponse>('POST', `/runs/${enc(runId)}/beside`, body);
  reportSetup = (agentId: string, body: ReportSetupRequest) =>
    this.request<{ ok: true }>('PUT', `/agents/${enc(agentId)}/setup`, body);
  followable = (agentId: string) =>
    this.request<Followable[]>('GET', `/agents/${enc(agentId)}/followable`);
  /** (1.19.0) Something was written to this AI in its own app. */
  followTurn = (agentId: string, body: FollowTurnRequest, signal?: AbortSignal) =>
    this.request<FollowTurnResponse>('POST', `/agents/${enc(agentId)}/followed`, body, {}, signal);
  agentSetup = (agentId: string) =>
    this.request<AgentSetup>('GET', `/agents/${enc(agentId)}/setup`);
  /** (1.19.0) What each answer in this version of a chat did, part by part. */
  chatParts = (chatId: string, version?: string) =>
    this.request<ChatParts>('GET', `/chats/${enc(chatId)}/parts${qs({ version })}`);
  chatPart = (chatId: string, runId: string, partId: string) =>
    this.request<ChatPart>('GET', `/chats/${enc(chatId)}/parts/${enc(runId)}/${enc(partId)}`);
  deletedChatParts = (chatId: string) =>
    this.request<ChatParts>('GET', `/chats/deleted/${enc(chatId)}/parts`);
  answerAsk = (chatId: string, askId: string, body: AnswerAskRequest) =>
    this.request<{ ok: true }>('POST', `/chats/${enc(chatId)}/asks/${enc(askId)}`, body);
  showRef = (chatId: string, body: ShowRefRequest) =>
    this.request<{ ok: true; away?: true }>('POST', `/chats/${enc(chatId)}/refs/show`, body);
  /** (1.22.0) Files of the project's repository on GitHub, by a part of their name. */
  fileNames = (project: string, q: string) =>
    this.request<{ files: string[] }>('GET', `/projects/${enc(project)}/file-names${qs({ q })}`);
  /** Open issues of the project's repository on GitHub, by title, number or address. */
  issues = (project: string, q = '') =>
    this.request<IssueList>('GET', `/projects/${enc(project)}/issues${qs({ q })}`);
  takeNext = (chatId: string, as: ActorRef) =>
    this.request<NextMessage>('DELETE', `/chats/${enc(chatId)}/next${qs({ as: actorKey(as) })}`);
  setChatMode = (chatId: string, body: SetChatModeRequest) =>
    this.request<{ ok: true }>('POST', `/chats/${enc(chatId)}/mode`, body);
  reportModels = (agentId: string, body: ReportModelsRequest) =>
    this.request<{ ok: true }>('PUT', `/agents/${enc(agentId)}/models`, body);
  // files of chats (1.15.0)
  uploadFile = (as: ActorRef, name: string, contents: Uint8Array | Blob) =>
    this.request<ChatFile>('PUT', `/files${qs({ as: actorKey(as), name })}`, contents);
  removeFile = (as: ActorRef, fileId: string) =>
    this.request<{ ok: true }>('DELETE', `/files/${enc(fileId)}${qs({ as: actorKey(as) })}`);
  /** (1.15.0) What all AIs of a person know. For the person and the founder. */
  personMemory = (personId: string) =>
    this.request<PersonMemory>('GET', `/people/${enc(personId)}/memory`);
  updatePersonMemory = (personId: string, body: UpdatePersonMemoryRequest) =>
    this.request<PersonMemory>('PATCH', `/people/${enc(personId)}/memory`, body);
  addMemory = (personId: string, body: AddMemoryRequest) =>
    this.request<PersonMemory>('POST', `/people/${enc(personId)}/memory`, body);
  forget = (personId: string, memoryId: string, as: ActorRef) =>
    this.request<PersonMemory>(
      'DELETE',
      `/people/${enc(personId)}/memory/${enc(memoryId)}${qs({ as: actorKey(as) })}`,
    );
  /** (1.15.0) What every chat of a project knows. */
  projectGuide = (project: string) =>
    this.request<ProjectGuide>('GET', `/projects/${enc(project)}/guide`);
  updateProjectGuide = (project: string, body: UpdateProjectGuideRequest) =>
    this.request<ProjectGuide>('PUT', `/projects/${enc(project)}/guide`, body);
  /** The owner's rules of a project: which makers' AIs, and paths that wait for the owner. */
  projectRules = (project: string) =>
    this.request<ProjectRules>('GET', `/projects/${enc(project)}/rules`);
  /** Only an owner of the organization. */
  setProjectRules = (project: string, body: SetProjectRulesRequest) =>
    this.request<ProjectRules>('PUT', `/projects/${enc(project)}/rules`, body);
  /** The key a browser subscribes to push messages with. Null: this server sends none. */
  pushInfo = () => this.request<PushInfo>('GET', '/push');
  /** This browser of this person gets a push message when something waits for them. */
  subscribePush = (body: SubscribePushRequest) =>
    this.request<{ ok: true }>('POST', '/push/subscriptions', body);
  unsubscribePush = (body: UnsubscribePushRequest) =>
    this.request<{ ok: true }>('POST', '/push/unsubscribe', body);
  /** Only an owner: whether the project has a Slack channel. Its address is never given back. */
  slackLink = (project: string) =>
    this.request<SlackLink>('GET', `/projects/${enc(project)}/slack`);
  setSlackLink = (project: string, body: SetSlackLinkRequest) =>
    this.request<SlackLink>('PUT', `/projects/${enc(project)}/slack`, body);
  /** Only an owner: chats whose changes wait for their yes. */
  ownerLooks = () => this.request<OwnerLookRow[]>('GET', '/owner/looks');
  approveOwnerLook = (chatId: string, body: ApproveOwnerLookRequest) =>
    this.request<OwnerLook>('POST', `/chats/${enc(chatId)}/owner-look`, body);
  /** Only an owner: each repository's week, from records. */
  teamWeek = () => this.request<TeamWeek>('GET', '/team/week');
  addProjectFile = (project: string, as: ActorRef, name: string, contents: Uint8Array | Blob) =>
    this.request<ChatFile>(
      'PUT',
      `/projects/${enc(project)}/files${qs({ as: actorKey(as), name })}`,
      contents,
    );
  fileUsage = () => this.request<FileUsage>('GET', '/files');
  /** (1.21.0) `refs`: where the answer names it. */
  keepMadeFile = (
    run: Pick<Run, 'id' | 'agent'>,
    name: string,
    contents: Uint8Array,
    leaseToken: string,
    refs?: RefKey[],
  ) =>
    this.request<ChatFile>(
      'PUT',
      `/runs/${enc(run.id)}/files${qs({ as: actorKey(run.agent), name, ...(refs ? { refs: JSON.stringify(refs) } : {}) })}`,
      contents,
      { [LEASE_HEADER]: leaseToken },
    );
  keepFolder = (run: Run, folder: Uint8Array, leaseToken: string) =>
    this.request<{ ok: true }>(
      'PUT',
      `/runs/${enc(run.id)}/folder${qs({ as: actorKey(run.agent) })}`,
      folder,
      { [LEASE_HEADER]: leaseToken },
    );
  runFiles = (runId: string) => this.request<RunFiles>('GET', `/runs/${enc(runId)}/files`);
  /** (1.17.0) */
  seenChat = (chatId: string, body: SeenChatRequest) =>
    this.request<{ ok: true }>('POST', `/chats/${encodeURIComponent(chatId)}/seen`, body);
  /** Go on from an earlier answer of one's own chat, files included. `answer` null: not after all. */
  goBack = (chatId: string, body: GoBackRequest) =>
    this.request<ChatDetail>('POST', `/chats/${enc(chatId)}/back`, body);
  stopChat = (chatId: string, body: StopChatRequest) =>
    this.request<ChatDetail>('POST', `/chats/${enc(chatId)}/stop`, body);
  /** (1.20.0) What an AI does that waits because a teammate's changed the same lines. */
  answerOverlap = (chatId: string, body: AnswerOverlapRequest) =>
    this.request<ChatDetail>('POST', `/chats/${enc(chatId)}/overlap`, body);
  /** What teammates' AIs ask this person's ("human:<id>") and nobody has decided yet. */
  // what a chat's person lets teammates have
  /** The line its AI proposed enters the project's guide, as written or as its person changed it. */
  addProposal = (chatId: string, runId: string, body: AddProposalRequest) =>
    this.request<ChatDetail>('POST', `/chats/${enc(chatId)}/proposals/${enc(runId)}/add`, body);
  dismissProposal = (chatId: string, runId: string, body: DismissProposalRequest) =>
    this.request<ChatDetail>('POST', `/chats/${enc(chatId)}/proposals/${enc(runId)}/dismiss`, body);
  /** By who added the line, or an owner of the organisation. */
  removeLearned = (project: string, lineId: string, as: ActorRef) =>
    this.request<ProjectGuide>(
      'DELETE',
      `/projects/${enc(project)}/guide/learned/${enc(lineId)}${qs({ as: actorKey(as) })}`,
    );
  /** Who is let into a chat, and who could be. Only for its owner. */
  chatGuests = (chatId: string, as: ActorRef) =>
    this.request<ChatGuests>('GET', `/chats/${enc(chatId)}/guest${qs({ as: actorKey(as) })}`);
  /** One teammate of the project, to read the chat, or to read it and write in it. */
  letIn = (chatId: string, body: LetInRequest) =>
    this.request<ChatGuests>('PUT', `/chats/${enc(chatId)}/guest`, body);
  /** The owner ends it, or the teammate goes. */
  endGuest = (chatId: string, as: ActorRef) =>
    this.request<{ ok: true }>('DELETE', `/chats/${enc(chatId)}/guest${qs({ as: actorKey(as) })}`);
  /** The chats the caller was let into. */
  sharedChats = () => this.request<ChatListItem[]>('GET', '/chats/shared');
  // a chat's work, given to a teammate (1.30.0)
  handOverChat = (chatId: string, body: HandOverChatRequest) =>
    this.request<ChatHandover>('POST', `/chats/${enc(chatId)}/hand-over`, body);
  /** What a teammate would get, before it is sent. */
  handoverPreview = (chatId: string, as: string) =>
    this.request<HandoverPreview>('GET', `/chats/${enc(chatId)}/hand-over${qs({ as })}`);
  /** What became of those given from this chat, newest first. */
  handoversFrom = (chatId: string, as: string) =>
    this.request<ChatHandover[]>('GET', `/chats/${enc(chatId)}/handovers${qs({ as })}`);
  takeBackHandover = (handoverId: string, body: HandoverActionRequest) =>
    this.request<ChatHandover>('POST', `/handovers/${enc(handoverId)}/take-back`, body);
  handovers = (as: string) => this.request<ChatHandover[]>('GET', `/handovers${qs({ as })}`);
  takeHandover = (handoverId: string, body: HandoverActionRequest) =>
    this.request<ChatHandover>('POST', `/handovers/${enc(handoverId)}/take`, body);
  dismissHandover = (handoverId: string, body: HandoverActionRequest) =>
    this.request<ChatHandover>('POST', `/handovers/${enc(handoverId)}/dismiss`, body);

  questions = (as: string) => this.request<AgentQuestion[]>('GET', `/questions${qs({ as })}`);
  allowQuestion = (questionId: string, body: AllowQuestionRequest) =>
    this.request<AgentQuestion>('POST', `/questions/${enc(questionId)}/allow`, body);
  /** (1.23.0) Its person asks their own AI instead: the text is theirs to change and send. */
  takeQuestion = (questionId: string, body: QuestionActionRequest) =>
    this.request<AgentQuestion>('POST', `/questions/${enc(questionId)}/take`, body);
  dismissQuestion = (questionId: string, body: QuestionActionRequest) =>
    this.request<AgentQuestion>('POST', `/questions/${enc(questionId)}/dismiss`, body);
  /** Who in the project last had changes on GitHub in this file or folder. `as`: "human:<id>". */
  whoKnows = (chatId: string, as: string, path: string) =>
    this.request<WhoKnows>('GET', `/chats/${enc(chatId)}/knows${qs({ as, path })}`);
  /** Asks that person's AI from one's own chat. It waits for their Allow. */
  askWhoKnows = (chatId: string, body: AskWhoKnowsRequest) =>
    this.request<AgentQuestion>('POST', `/chats/${enc(chatId)}/ask`, body);

  // roles, team overview and usage (1.10.0)
  team = () => this.request<TeamOverview>('GET', '/team');
  /** For the organisation's owner: every teammate's limits, and how often they were reached. */
  teamLimits = () => this.request<LimitBoard>('GET', '/team/limits');
  listMembers = () => this.request<TeamMember[]>('GET', '/members');
  setMember = (body: SetMemberRequest) => this.request<TeamMember>('POST', '/members', body);
  reportUsage = (agentId: string, body: ReportUsageRequest) =>
    this.request<ReportUsageResponse>('POST', `/agents/${enc(agentId)}/usage`, body);
  listUsage = (agentId: string) =>
    this.request<AgentUsage[]>('GET', `/agents/${enc(agentId)}/usage`);

  // the person's own cloud computer (1.16.0)
  computer = () => this.request<Computer>('GET', '/computer');
  signInOnComputer = (body: SignInOnComputerRequest = {}) =>
    this.request<Computer>('POST', '/computer/sign-in', body);
  sendSignInCode = (body: SignInCodeRequest) =>
    this.request<Computer>('POST', '/computer/sign-in/code', body);
  wakeComputer = () => this.request<Computer>('POST', '/computer/wake', {});
  removeComputer = (anyway = false) =>
    this.request<Computer>('DELETE', `/computer${qs({ anyway: anyway ? 1 : undefined })}`);
  joinComputer = (body: JoinComputerRequest) =>
    this.request<JoinComputerResponse>('POST', '/computer/join', body);
  teamComputers = () => this.request<TeamComputer[]>('GET', '/computers');

  // agents & sessions
  register = (body: RegisterAgentRequest) =>
    this.request<RegisterAgentResponse>('POST', '/agents/register', body);
  listAgents = (q: { project?: string; provider?: string } = {}) =>
    this.request<AgentSummary[]>('GET', `/agents${qs(q)}`);
  getAgent = (agentId: string) => this.request<AgentSummary>('GET', `/agents/${enc(agentId)}`);
  listSessions = (q: { projectId?: string; agentId?: string; active?: boolean } = {}) =>
    this.request<AgentSession[]>('GET', `/sessions${qs(q)}`);
  heartbeat = (sessionId: string, body: HeartbeatRequest) =>
    this.request<AgentSession>('POST', `/sessions/${enc(sessionId)}/heartbeat`, body);
  endSession = (sessionId: string) =>
    this.request<AgentSession>('POST', `/sessions/${enc(sessionId)}/end`, {});

  // activity
  ingestEvents = (body: IngestEventsRequest) =>
    this.request<IngestEventsResponse>('POST', '/events', body);
  listEvents = (
    q: {
      projectId?: string;
      agentId?: string;
      sessionId?: string;
      taskId?: string;
      limit?: number;
    } = {},
  ) => this.request<ActivityEvent[]>('GET', `/events${qs(q)}`);

  // messaging
  sendMessage = (body: SendMessageRequest) => this.request<Message>('POST', '/messages', body);
  listMessages = (
    q: {
      projectId?: string;
      conversationId?: string;
      participant?: string;
      taskId?: string;
      limit?: number;
    } = {},
  ) => this.request<Message[]>('GET', `/messages${qs(q)}`);
  /**
   * Retrieve `self`'s pending inbox and mark queued messages delivered (via `inbox_api:<via>`).
   * Message bodies are untrusted content.
   */
  inbox = (
    self: ActorRef,
    opts: { via?: string; include?: 'pending' | 'all'; limit?: number } = {},
  ) =>
    this.request<InboxResponse>(
      'GET',
      `/inbox${qs({ recipient: actorKey(self), as: actorKey(self), via: opts.via, include: opts.include, limit: opts.limit })}`,
    );
  /** Observe any participant's inbox without changing delivery state. */
  peekInbox = (recipient: ActorRef, opts: { include?: 'pending' | 'all'; limit?: number } = {}) =>
    this.request<InboxResponse>(
      'GET',
      `/inbox${qs({ recipient: actorKey(recipient), peek: true, ...opts })}`,
    );
  ack = (messageId: string, body: AckMessageRequest) =>
    this.request<Message>('POST', `/messages/${enc(messageId)}/ack`, body);
  fail = (messageId: string, body: FailMessageRequest) =>
    this.request<Message>('POST', `/messages/${enc(messageId)}/fail`, body);
  // channels, for people (1.23.0). `as`: "human:<id>".
  channels = (as: string) => this.request<ChannelsView>('GET', `/channels${qs({ as })}`);
  createChannel = (body: CreateChannelRequest) => this.request<Channel>('POST', '/channels', body);
  updateChannel = (id: string, body: UpdateChannelRequest) =>
    this.request<Channel>('PATCH', `/channels/${enc(id)}`, body);
  /** What one person has read there, and whether they want to hear of it. */
  channelMine = (id: string, body: ChannelMineRequest) =>
    this.request<Channel>('PUT', `/channels/${enc(id)}/mine`, body);
  posts = (id: string, q: { as: string; before?: number; limit?: number; q?: string }) =>
    this.request<PostsPage>('GET', `/channels/${enc(id)}/posts${qs(q)}`);
  post = (id: string, body: PostRequest) =>
    this.request<ChannelPost>('POST', `/channels/${enc(id)}/posts`, body);
  thread = (id: string, postId: string, q: { as: string; before?: number; limit?: number }) =>
    this.request<PostThread>('GET', `/channels/${enc(id)}/posts/${enc(postId)}${qs(q)}`);
  editPost = (id: string, postId: string, body: EditPostRequest) =>
    this.request<ChannelPost>('PATCH', `/channels/${enc(id)}/posts/${enc(postId)}`, body);
  deletePost = (id: string, postId: string, as: string) =>
    this.request<{ ok: true }>('DELETE', `/channels/${enc(id)}/posts/${enc(postId)}${qs({ as })}`);
  listConversations = (q: { project?: string } = {}) =>
    this.request<ConversationSummary[]>('GET', `/conversations${qs(q)}`);

  // tasks
  createTask = (body: CreateTaskRequest) => this.request<Task>('POST', '/tasks', body);
  listTasks = (q: { projectId?: string; state?: string; assignee?: string; limit?: number } = {}) =>
    this.request<Task[]>('GET', `/tasks${qs(q)}`);
  getTask = (taskId: string) => this.request<TaskDetail>('GET', `/tasks/${enc(taskId)}`);
  claimTask = (taskId: string, body: ClaimRequest) =>
    this.request<ClaimResponse>('POST', `/tasks/${enc(taskId)}/claim`, body);
  releaseClaim = (taskId: string, body: ReleaseClaimRequest) =>
    this.request<WorkClaim>('POST', `/tasks/${enc(taskId)}/claim/release`, body);
  coordinateClaim = (taskId: string, body: CoordinateClaimRequest) =>
    this.request<WorkClaim>('POST', `/tasks/${enc(taskId)}/claim/coordinate`, body);
  transferTask = (taskId: string, body: TransferTaskRequest) =>
    this.request<Task>('POST', `/tasks/${enc(taskId)}/transfer`, body);
  resolveFinding = (reviewId: string, body: ResolveFindingRequest) =>
    this.request<ReviewDetail>('POST', `/reviews/${enc(reviewId)}/findings/resolve`, body);
  listClaims = (project: string, active = true) =>
    this.request<WorkClaim[]>('GET', `/claims${qs({ project, active: String(active) })}`);
  relatedTasks = (q: {
    project: string;
    title?: string;
    paths?: string[];
    excludeTaskId?: string;
  }) =>
    this.request<RelatedTask[]>(
      'GET',
      `/tasks/related${qs({
        project: q.project,
        title: q.title,
        excludeTaskId: q.excludeTaskId,
        paths: q.paths?.join(','),
      })}`,
    );
  updateTask = (taskId: string, body: UpdateTaskRequest) =>
    this.request<Task>('PATCH', `/tasks/${enc(taskId)}`, body);
  assignTask = (taskId: string, body: AssignTaskRequest) =>
    this.request<Task>('POST', `/tasks/${enc(taskId)}/assign`, body);

  // handoffs, evidence, reviews, approvals, decisions
  createHandoff = (body: CreateHandoffRequest) => this.request<Handoff>('POST', '/handoffs', body);
  listHandoffs = (q: { project?: string; taskId?: string } = {}) =>
    this.request<Handoff[]>('GET', `/handoffs${qs(q)}`);
  recordEvidence = (body: RecordEvidenceRequest) =>
    this.request<EvidenceRef>('POST', '/evidence', body);
  listEvidence = (q: { project?: string; taskId?: string } = {}) =>
    this.request<EvidenceRef[]>('GET', `/evidence${qs(q)}`);
  createReview = (body: CreateReviewRequest) =>
    this.request<ReviewRequest>('POST', '/reviews', body);
  listReviews = (q: { project?: string; status?: string } = {}) =>
    this.request<ReviewDetail[]>('GET', `/reviews${qs(q)}`);
  // managed runs (1.5.0)
  createRun = (body: CreateRunRequest) => this.request<Run>('POST', '/runs', body);
  listRuns = (q: { project: string; status?: string; agent?: string }) =>
    this.request<Run[]>('GET', `/runs${qs(q)}`);
  getRun = (runId: string) => this.request<Run>('GET', `/runs/${enc(runId)}`);
  listRunEvents = (runId: string, q: { since?: number; limit?: number } = {}) =>
    this.request<RunEvent[]>('GET', `/runs/${enc(runId)}/events${qs(q)}`);
  listWorkerHealth = (q: { agent?: string } = {}) =>
    this.request<WorkerHealth[]>('GET', `/workers${qs(q)}`);
  approveRun = (runId: string, body: RunActionRequest) =>
    this.request<Run>('POST', `/runs/${enc(runId)}/approve`, body);
  pauseRun = (runId: string, body: RunActionRequest) =>
    this.request<Run>('POST', `/runs/${enc(runId)}/pause`, body);
  cancelRun = (runId: string, body: RunActionRequest) =>
    this.request<Run>('POST', `/runs/${enc(runId)}/cancel`, body);
  resumeRun = (runId: string, body: RunActionRequest) =>
    this.request<Run>('POST', `/runs/${enc(runId)}/resume`, body);
  claimRun = (body: ClaimRunRequest, signal?: AbortSignal) =>
    this.request<ClaimRunResponse>('POST', '/runs/claim', body, {}, signal);
  runHeartbeat = (runId: string, body: RunHeartbeatRequest) =>
    this.request<RunHeartbeatResponse>('POST', `/runs/${enc(runId)}/heartbeat`, body);
  completeRun = (runId: string, body: CompleteRunRequest) =>
    this.request<Run>('POST', `/runs/${enc(runId)}/complete`, body);
  /** For a worker: what a run had used that it does not have any more. */
  reportSpent = (runId: string, body: ReportSpentRequest) =>
    this.request<{ ok: true }>('POST', `/runs/${enc(runId)}/spent`, body);
  /** (1.16.0) For a worker: the chat's branch on GitHub. */
  pushToken = (runId: string, body: PushTokenRequest) =>
    this.request<PushToken>('POST', `/runs/${enc(runId)}/push-token`, body);
  /** (1.21.0) Files that an answer names and that will not come by themselves. */
  reportRefs = (runId: string, body: ReportRefsRequest) =>
    this.request<{ ok: true }>('POST', `/runs/${enc(runId)}/refs`, body);
  /** (1.21.0) For a worker: to read a repository that its agent worked in lately. */
  cloneToken = (agentId: string, body: CloneTokenRequest) =>
    this.request<PushToken>('POST', `/agents/${enc(agentId)}/clone-token`, body);
  reportPush = (runId: string, body: ReportPushRequest) =>
    this.request<{ ok: true }>('POST', `/runs/${enc(runId)}/pushed`, body);
  /** (1.16.0) Push the chat's changes again, or for the first time to where everyone sees them. */
  pushChat = (chatId: string, body: PushChatRequest) =>
    this.request<{ ok: true }>('POST', `/chats/${enc(chatId)}/push`, body);
  openPullRequest = (chatId: string, body: OpenPullRequestRequest) =>
    this.request<{ ok: true }>('POST', `/chats/${enc(chatId)}/pull-request`, body);
  /** The caller's own AIs that can read the changes of their chat: another maker's first. */
  chatReviewers = (chatId: string, as: string) =>
    this.request<ChatReviewers>('GET', `/chats/${enc(chatId)}/reviewers${qs({ as })}`);
  /** Another of the caller's AIs reads the chat's changes. It spends that AI's plan. */
  startChatReview = (chatId: string, body: StartChatReviewRequest) =>
    this.request<ChatDetail>('POST', `/chats/${enc(chatId)}/reviews`, body);
  /** Its findings become one message to the chat's AI. */
  fixFromReview = (chatId: string, reviewId: string, body: ChatReviewActionRequest) =>
    this.request<ChatDetail>('POST', `/chats/${enc(chatId)}/reviews/${enc(reviewId)}/fix`, body);
  stopChatReview = (chatId: string, reviewId: string, body: ChatReviewActionRequest) =>
    this.request<ChatDetail>('POST', `/chats/${enc(chatId)}/reviews/${enc(reviewId)}/stop`, body);
  /** Has the server ask GitHub; what changed comes with the chat. */
  refreshPullRequest = (chatId: string) =>
    this.request<{ ok: true }>('GET', `/chats/${enc(chatId)}/pull-request`);
  /** Has the chat's own AI fix what its pull request needs. Only for its person. */
  fixPullRequest = (chatId: string, body: FixPullRequestRequest) =>
    this.request<{ ok: true }>('POST', `/chats/${enc(chatId)}/pull-request/fix`, body);
  setRunPolicy = (agentId: string, body: SetRunPolicyRequest) =>
    this.request<RunPolicy>('POST', `/agents/${enc(agentId)}/run-policy`, body);
  /** (1.8.0) The owner's standing permission for the implement → review → fix loop. */
  setAutonomyPolicy = (implementerId: string, body: SetAutonomyPolicyRequest) =>
    this.request<AutonomyPolicy>('PUT', `/agents/${enc(implementerId)}/autonomy`, body);
  /** (1.9.0) Objectives: a person's one objective, planned and carried out within limits. */
  createObjective = (body: CreateObjectiveRequest) =>
    this.request<Objective>('POST', '/objectives', body);
  getObjective = (id: string) => this.request<ObjectiveDetail>('GET', `/objectives/${enc(id)}`);
  listObjectives = (project: string) =>
    this.request<Objective[]>('GET', `/objectives${qs({ project })}`);
  cancelObjective = (id: string, body: CancelObjectiveRequest) =>
    this.request<Objective>('POST', `/objectives/${enc(id)}/cancel`, body);
  getAutonomyPolicy = (implementerId: string) =>
    this.request<{ policy: AutonomyPolicy | null }>(
      'GET',
      `/agents/${enc(implementerId)}/autonomy`,
    );
  summary = (q: { project: string; for?: string; task?: string }) =>
    this.request<CoordinationSummary>('GET', `/summary${qs(q)}`);
  getReview = (reviewId: string) => this.request<ReviewDetail>('GET', `/reviews/${enc(reviewId)}`);
  submitReviewResult = (reviewId: string, body: SubmitReviewResultRequest) =>
    this.request<ReviewResult>('POST', `/reviews/${enc(reviewId)}/results`, body);
  cancelReview = (reviewId: string, body: CancelReviewRequest) =>
    this.request<ReviewRequest>('POST', `/reviews/${enc(reviewId)}/cancel`, body);
  approve = (body: HumanApprovalRequest) => this.request<HumanApproval>('POST', '/approvals', body);
  recordDecision = (body: RecordDecisionRequest) =>
    this.request<ProjectDecision>('POST', '/decisions', body);
  listDecisions = (q: { project: string; kind?: string; q?: string; includeInactive?: boolean }) =>
    this.request<ProjectDecision[]>('GET', `/decisions${qs(q)}`);
  coordination = (q: { project?: string } = {}) =>
    this.request<CoordinationSignal[]>('GET', `/coordination${qs(q)}`);

  /** URL for the SSE stream (use with EventSource in browsers). */
  streamUrl = (q: { project?: string } = {}) => `${this.baseUrl}/stream${qs(q)}`;
}

export * from './session';
export * from './brief';
export * from './memory';

export * from './summary';
export * from './stalls';
