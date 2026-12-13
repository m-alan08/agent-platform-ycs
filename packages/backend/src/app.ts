import type { IncomingMessage, ServerResponse } from 'node:http';
import { createServer } from 'node:http';
import { ZodError } from 'zod';
import { type ApiError, API_PREFIX, PROTOCOL_VERSION } from '@ycs/protocol';
import {
  ackMessage,
  failMessage,
  listConversations,
  listMessages,
  readInbox,
  sendMessage,
} from '@ycs/messaging';
import { listDecisions, listHandoffs, recordDecision } from '@ycs/memory';
import { type Ctx, AppError, Db, notFound } from '@ycs/storage';
import { EventBus } from './bus';
import {
  endSession,
  getAgent,
  heartbeat,
  listAgents,
  listSessions,
  registerAgent,
  summarizeAgent,
} from './services/agents';
import { ingestEvents, listEvents } from './services/events';
import {
  approve,
  cancelReview,
  createHandoff,
  createReview,
  getReview,
  listEvidence,
  listReviews,
  recordEvidence,
  submitReviewResult,
} from './services/reviews';
import { assignTask, createTask, getTaskDetail, listTasks, updateTask } from './services/tasks';
import { coordinationSignals, overview, projectContext } from './services/views';
import { createProject, listDevelopers, listProjects, upsertDeveloper } from './services/workspace';
import { resolveProject } from '@ycs/storage';

export interface AppOptions {
  dbPath: string;
  dataMode: 'live' | 'demo';
  allowedOrigins: string[];
  now?: () => Date;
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
}

const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);
const MAX_BODY = 1_000_000;

export function createApp(opts: AppOptions) {
  const db = new Db(opts.dbPath);
  const bus = new EventBus();
  const ctx: Ctx = {
    db,
    emit: (t, p, e) => bus.emit(t, p, e),
    now: opts.now ?? (() => new Date()),
  };
  const startedAt = new Date().toISOString();
  const routes: Route[] = [];

  const route = (method: string, path: string, handler: Handler, status?: number) => {
    const keys: string[] = [];
    const re = new RegExp(
      '^' +
        API_PREFIX +
        path.replace(/:([a-zA-Z]+)/g, (_, k: string) => (keys.push(k), '([^/]+)')) +
        '/?$',
    );
    routes.push({ method, re, keys, handler, ...(status ? { status } : {}) });
  };
  const pid = (q: Query) => (q.project ? resolveProject(ctx, q.project).id : q.projectId);

  // --- system
  route('GET', '/health', () => ({
    ok: true,
    protocolVersion: PROTOCOL_VERSION,
    dataMode: opts.dataMode,
    startedAt,
    dbPath: opts.dbPath,
  }));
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
  route('GET', '/projects/:project/context', ({ params, query }) =>
    projectContext(ctx, params.project!, query.for),
  );
  route('GET', '/developers', () => listDevelopers(ctx));
  route('POST', '/developers', ({ body }) => upsertDeveloper(ctx, body));
  // --- agents & sessions
  route('POST', '/agents/register', ({ body }) => registerAgent(ctx, body), 201);
  route('GET', '/agents', ({ query }) =>
    listAgents(ctx, {
      ...(pid(query) ? { projectId: pid(query)! } : {}),
      ...(query.provider ? { provider: query.provider } : {}),
    }),
  );
  route('GET', '/agents/:agentId', ({ params }) =>
    summarizeAgent(ctx, getAgent(ctx, params.agentId!)),
  );
  route('GET', '/sessions', ({ query }) => listSessions(ctx, query));
  route('POST', '/sessions/:sessionId/heartbeat', ({ params, body }) =>
    heartbeat(ctx, params.sessionId!, body),
  );
  route('POST', '/sessions/:sessionId/end', ({ params }) => endSession(ctx, params.sessionId!));
  // --- activity
  route('POST', '/events', ({ body }) => ingestEvents(ctx, body));
  route('GET', '/events', ({ query }) => listEvents(ctx, query));
  // --- messaging
  route('POST', '/messages', ({ body, res }) => {
    const { message, duplicate } = sendMessage(ctx, body);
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
  // --- tasks
  route('POST', '/tasks', ({ body }) => createTask(ctx, body), 201);
  route('GET', '/tasks', ({ query }) => listTasks(ctx, query));
  route('GET', '/tasks/:taskId', ({ params }) => getTaskDetail(ctx, params.taskId!));
  route('PATCH', '/tasks/:taskId', ({ params, body }) => updateTask(ctx, params.taskId!, body));
  route('POST', '/tasks/:taskId/assign', ({ params, body }) =>
    assignTask(ctx, params.taskId!, body),
  );
  // --- handoffs, evidence, reviews, approvals, decisions
  route('POST', '/handoffs', ({ body }) => createHandoff(ctx, body), 201);
  route('GET', '/handoffs', ({ query }) =>
    listHandoffs(ctx, {
      ...(pid(query) ? { projectId: pid(query)! } : {}),
      ...(query.taskId ? { taskId: query.taskId } : {}),
    }),
  );
  route('POST', '/evidence', ({ body }) => recordEvidence(ctx, body), 201);
  route('GET', '/evidence', ({ query }) =>
    listEvidence(ctx, {
      ...(pid(query) ? { projectId: pid(query)! } : {}),
      ...(query.taskId ? { taskId: query.taskId } : {}),
    }),
  );
  route('POST', '/reviews', ({ body }) => createReview(ctx, body), 201);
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
    ({ params, body }) => submitReviewResult(ctx, params.reviewId!, body),
    201,
  );
  route('POST', '/reviews/:reviewId/cancel', ({ params, body }) =>
    cancelReview(ctx, params.reviewId!, body),
  );
  route('POST', '/approvals', ({ body }) => approve(ctx, body), 201);
  route('POST', '/decisions', ({ body }) => recordDecision(ctx, body), 201);
  route('GET', '/decisions', ({ query }) =>
    listDecisions(ctx, { ...query, projectId: pid(query) }),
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
  const sendError = (res: ServerResponse, err: unknown) => {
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
      console.error('[backend] unhandled error', err);
    }
    sendJson(res, status, body);
  };

  const readBody = (req: IncomingMessage) =>
    new Promise<unknown>((resolve, reject) => {
      let size = 0;
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => {
        size += c.length;
        if (size > MAX_BODY) {
          reject(new AppError('payload_too_large', 'request body exceeds 1 MB', 413));
          req.destroy();
        } else chunks.push(c);
      });
      req.on('end', () => {
        if (!chunks.length) return resolve({});
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
        } catch {
          reject(new AppError('validation_error', 'invalid JSON body', 400));
        }
      });
      req.on('error', reject);
    });

  const stream = (req: IncomingMessage, res: ServerResponse, query: Query) => {
    const project = query.project
      ? resolveProject(ctx, query.project).id
      : (query.projectId ?? null);
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    const write = (e: { seq: number; type: string; projectId: string | null }) => {
      if (project && e.projectId && e.projectId !== project) return;
      res.write(`id: ${e.seq}\nevent: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`);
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
    const ping = setInterval(() => res.write(': ping\n\n'), 15_000);
    req.on('close', () => {
      clearInterval(ping);
      unsub();
    });
  };

  async function handle(req: IncomingMessage, res: ServerResponse) {
    // DNS-rebinding protection: only loopback Host headers are served.
    const host = (req.headers.host ?? '').replace(/:\d+$/, '');
    if (!LOCAL_HOSTS.has(host)) {
      return sendJson(res, 403, {
        error: { code: 'forbidden_origin', message: 'non-local Host header rejected' },
      });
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
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Last-Event-ID');
    }
    if (req.method === 'OPTIONS') {
      res.statusCode = 204;
      return res.end();
    }
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const query: Query = Object.fromEntries(url.searchParams.entries());
    try {
      if (req.method === 'GET' && url.pathname === `${API_PREFIX}/stream`)
        return stream(req, res, query);
      const r = routes.find((x) => x.method === req.method && x.re.test(url.pathname));
      if (!r) throw notFound('route', `${req.method} ${url.pathname}`);
      let body: unknown = {};
      if (req.method !== 'GET') {
        const ct = req.headers['content-type'] ?? '';
        if (!ct.startsWith('application/json')) {
          throw new AppError('validation_error', 'Content-Type must be application/json', 415);
        }
        body = await readBody(req);
      }
      const m = r.re.exec(url.pathname)!;
      const params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1]!)]));
      res.statusCode = r.status ?? 200;
      const data = r.handler({ params, query, body, raw: req, res });
      sendJson(res, res.statusCode, { data });
    } catch (err) {
      sendError(res, err);
    }
  }

  const server = createServer((req, res) => void handle(req, res));
  let closed = false;
  /** Idempotent shutdown: stop accepting, drop open (incl. SSE) connections, close the DB. */
  const close = () =>
    new Promise<void>((resolve) => {
      if (closed) return resolve();
      closed = true;
      server.close(() => {
        db.close();
        resolve();
      });
      server.closeAllConnections();
    });
  return { server, ctx, bus, db, close };
}
