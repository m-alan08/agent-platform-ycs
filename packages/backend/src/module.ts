/**
 * (1.11.0) Parts of the server that are only there when a GitHub App is configured: sign-in,
 * OAuth for AI apps, and MCP over HTTP. Each registers its own routes, so they stay out of app.ts.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Ctx, Principal } from '@ycs/storage';
import type { AppOptions } from './app';
import type { FailureLimiter } from './auth-http';
import type { Github } from './identity/github';

export interface AppModule {
  /**
   * Requests outside /v1. Return true when the request was answered. Only the Host header has
   * been checked: origin rules, content types and cookies are the module's own business.
   */
  http?(req: IncomingMessage, res: ServerResponse, url: URL): boolean | Promise<boolean>;
  close?(): void;
  /** (1.24.0) The GitHub that people sign in with. */
  github?: Github;
}

export interface ModuleRequest {
  params: Record<string, string>;
  query: Record<string, string>;
  body: unknown;
  raw: IncomingMessage;
  /** For headers only: the handler's result is the body. */
  res: ServerResponse;
}

export interface ModuleDeps {
  ctx: Ctx;
  opts: AppOptions & { github: NonNullable<AppOptions['github']> };
  /** A JSON route under /v1. `public` skips authentication. Handlers may be async. */
  route(
    method: string,
    path: string,
    handler: (r: ModuleRequest) => unknown,
    o?: { status?: number; public?: boolean },
  ): void;
  /** The authenticated caller of a /v1 route. */
  me(): Principal;
  /** Origin of this server as clients see it: no path, no trailing slash. Known once listening. */
  publicUrl(): string;
  clientIp(req: IncomingMessage): string;
  /** The parsed JSON body: 413 above 1 MB, 400 when it is not JSON. */
  readBody(req: IncomingMessage): Promise<unknown>;
  /** Shared count of failed attempts per address. */
  limiter: FailureLimiter;
  /** Run a /v1 request for an authenticated caller, with every check the HTTP route has. */
  dispatch(principal: Principal, method: string, target: string, body?: unknown): Promise<unknown>;
}

export const isAsync = (v: unknown): v is Promise<unknown> => v instanceof Promise;
