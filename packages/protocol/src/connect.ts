import { z } from 'zod';
import { Workspace, WorkspaceRole } from './auth';
import { AgentId, DeveloperId, ProjectId, Timestamp } from './common';
import { ConnectedApp, GithubLink } from './entities';

/** Sign-in with GitHub, organizations by repository, and connected AI apps (protocol 1.11.0). */

/** The one-time code the dashboard gets back after a GitHub sign-in. */
export const ExchangeCodeRequest = z.object({
  code: z.string().min(20).max(200),
  /** Which organization to open. Default: the one the person joined first. */
  workspaceId: z.string().optional(),
});
export type ExchangeCodeRequest = z.input<typeof ExchangeCodeRequest>;

/**
 * (1.18.0) The Agentycs app: the code from the page that its sign-in ended on, and the secret that the
 * app made up before (`/auth/github/start?app=<base64url of its SHA-256>`). The answer sets the cookie.
 */
export const AppSignInRequest = z.object({
  code: z.string().trim().min(20).max(200),
  verifier: z.string().regex(/^[A-Za-z0-9_-]{43,128}$/),
});
export type AppSignInRequest = z.input<typeof AppSignInRequest>;

/** An AI that the app runs on this person's computer. The key replaces the one it had before. */
export const OwnAiRequest = z.object({
  ai: z.enum(['claude', 'codex', 'gemini', 'grok', 'cursor']),
  computer: z.object({
    /** Made up by the app, once for each computer. */
    id: z.string().regex(/^[a-z0-9]{16,40}$/),
    name: z.string().trim().min(1).max(64),
  }),
});
export type OwnAiRequest = z.input<typeof OwnAiRequest>;
export const OwnAiKey = z.object({
  agentId: z.string(),
  token: z.string(),
  credentialId: z.string(),
  workspaceId: z.string(),
});
export type OwnAiKey = z.infer<typeof OwnAiKey>;

/** Where the page with the code leads: `agentycs://signed-in#<code>`. */
export const APP_LINK = 'agentycs://signed-in';

/** A dashboard credential for one organization. */
export const SignInResponse = z.object({
  /**
   * Null when the person is in no organization yet; `reason` then says what to do. Also null for a
   * browser signed in by cookie (1.16.0): the cookie moved, and no script gets to see a key.
   */
  token: z.string().nullable(),
  expiresAt: Timestamp.nullable(),
  developer: z.object({ id: DeveloperId, handle: z.string(), displayName: z.string() }),
  organizations: z.array(z.object({ workspace: Workspace, role: WorkspaceRole })),
  reason: z.string().optional(),
  /**
   * Present exactly when `reason` is. A Bearer token for `listRepos` and `connectRepo` only,
   * valid for 30 minutes or until an organization credential is issued from it.
   */
  setupToken: z.string().optional(),
});
export type SignInResponse = z.infer<typeof SignInResponse>;

/** Where a signed-in person goes to link their GitHub account. Works once, for 10 minutes. */
export const LinkGithubResponse = z.object({ url: z.string() });
export type LinkGithubResponse = z.infer<typeof LinkGithubResponse>;

export const SwitchOrganizationRequest = z.object({ workspaceId: z.string() });
export type SwitchOrganizationRequest = z.input<typeof SwitchOrganizationRequest>;

/** A repository the GitHub App can see and the person could push to when they signed in. */
export const GithubRepo = z.object({
  /** GitHub's numeric id, which survives renames. */
  id: z.number().int().positive(),
  fullName: z.string(),
  private: z.boolean(),
  /** Only an admin of the repository can connect it. */
  admin: z.boolean(),
  /** The project it is connected to, when the person can see that project. */
  projectId: ProjectId.nullable(),
  connected: z.boolean(),
  /** Who will see everything in it, once connected. Empty: whoever connects it. */
  founders: z.array(z.string()),
  /** What the platform knows about its access, when the person can see the project. */
  link: GithubLink.optional(),
});
export type GithubRepo = z.infer<typeof GithubRepo>;

export const GithubRepos = z.object({
  repos: z.array(GithubRepo),
  /** Where to install the GitHub App on more repositories. */
  installUrl: z.string(),
  /**
   * (1.16.0) Why `repos` is empty: the App is on no repository this person can see, or only on some
   * that they cannot push to. As of the last sign-in.
   */
  missing: z.enum(['app', 'push']).optional(),
});
export type GithubRepos = z.infer<typeof GithubRepos>;

export const ConnectRepoRequest = z.object({
  repoId: z.number().int().positive(),
  /** Link the caller's present workspace (owners only) instead of creating an organization. */
  useCurrentWorkspace: z.boolean().default(false),
});
export type ConnectRepoRequest = z.input<typeof ConnectRepoRequest>;
export const ConnectRepoResponse = z.object({
  workspace: Workspace,
  role: WorkspaceRole,
  projectId: ProjectId,
  created: z.boolean(),
  /** A dashboard credential for this organization. Null for a browser signed in by cookie (1.16.0). */
  token: z.string().nullable(),
  expiresAt: Timestamp,
});
export type ConnectRepoResponse = z.infer<typeof ConnectRepoResponse>;

/** (1.16.0) False: this credential did not come from GitHub and stays where it is. */
export const StartSessionResponse = z.object({ cookie: z.boolean() });
export type StartSessionResponse = z.infer<typeof StartSessionResponse>;

/** An AI app a person approved. It acts as `agentId`. */
export const Connection = z.object({
  /** The credential id: revoking either revokes both. */
  id: z.string(),
  agentId: AgentId,
  developerId: DeveloperId,
  app: ConnectedApp,
  /** What the app calls itself. */
  clientName: z.string(),
  /** The app proved that it belongs to the provider it names. */
  verified: z.boolean(),
  /** Null: every project of the person in this organization, later ones included. */
  projectScope: z.array(ProjectId).nullable(),
  createdAt: Timestamp,
  lastUsedAt: Timestamp.nullable(),
  revokedAt: Timestamp.nullable(),
});
export type Connection = z.infer<typeof Connection>;

export const CONNECT_ROUTES = {
  exchange: { method: 'POST', path: '/auth/github/exchange' },
  linkGithub: { method: 'POST', path: '/auth/github/link' },
  /** (1.16.0) Trade the dashboard credential of a GitHub sign-in for a cookie, and sign out. */
  startSession: { method: 'POST', path: '/auth/session' },
  endSession: { method: 'DELETE', path: '/auth/session' },
  switchOrganization: { method: 'POST', path: '/auth/switch' },
  acknowledgeNotice: { method: 'POST', path: '/me/notice' },
  listRepos: { method: 'GET', path: '/github/repos' },
  connectRepo: { method: 'POST', path: '/github/connect' },
  listConnections: { method: 'GET', path: '/connections' },
  revokeConnection: { method: 'POST', path: '/connections/:connectionId/revoke' },
} as const;
