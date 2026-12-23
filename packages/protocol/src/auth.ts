import { z } from 'zod';
import { Slug, Timestamp } from './common';

/** Shared-server identity and access control (protocol 1.2.0). Absent in local mode. */
/** `manager` (1.10.0) sees the people who report to them; `owner` sees everyone. */
export const WorkspaceRole = z.enum(['owner', 'manager', 'member']);
export type WorkspaceRole = z.infer<typeof WorkspaceRole>;

export const Workspace = z.object({
  id: z.string(),
  slug: z.string(),
  name: z.string(),
  createdAt: Timestamp,
});
export type Workspace = z.infer<typeof Workspace>;

/** Metadata about a credential. The secret itself is never returned after creation. */
export const CredentialInfo = z.object({
  id: z.string(),
  kind: z.enum(['human', 'agent']),
  developerId: z.string(),
  agentId: z.string().nullable(),
  label: z.string(),
  /** Project ids the credential may touch; null = every project its developer can access. */
  projectScope: z.array(z.string()).nullable(),
  createdAt: Timestamp,
  lastUsedAt: Timestamp.nullable(),
  revokedAt: Timestamp.nullable(),
  /** (1.11.0) Null or absent: valid until revoked. */
  expiresAt: Timestamp.nullable().optional(),
});
export type CredentialInfo = z.infer<typeof CredentialInfo>;

export const Me = z.object({
  auth: z.enum(['off', 'required']),
  workspace: Workspace.nullable(),
  role: WorkspaceRole.nullable(),
  developer: z.object({ id: z.string(), handle: z.string(), displayName: z.string() }).nullable(),
  /** Set when the caller is an agent credential. */
  agent: z.object({ id: z.string(), agentKey: z.string(), displayName: z.string() }).nullable(),
  credentialId: z.string().nullable(),
  /** Project ids this caller can access (all projects in local mode). */
  projects: z.array(z.string()),
  /** (1.11.0) Every organization this person is in; the credential works in `workspace` only. */
  organizations: z.array(z.object({ workspace: Workspace, role: WorkspaceRole })).optional(),
  /** (1.11.0) Set for a member who has not yet seen that these people can see all of their work. */
  founderNotice: z.object({ founders: z.array(z.string()) }).optional(),
});
export type Me = z.infer<typeof Me>;

export const CreateInviteRequest = z.object({
  role: WorkspaceRole.default('member'),
  expiresInHours: z.number().int().min(1).max(168).default(72),
  note: z.string().max(200).optional(),
});
export type CreateInviteRequest = z.input<typeof CreateInviteRequest>;
export const CreateInviteResponse = z.object({
  id: z.string(),
  /** One-time secret. Share it privately; it is never shown again. */
  code: z.string(),
  role: WorkspaceRole,
  expiresAt: Timestamp,
});
export type CreateInviteResponse = z.infer<typeof CreateInviteResponse>;

export const AcceptInviteRequest = z.object({
  code: z.string().min(20).max(200),
  handle: Slug,
  displayName: z.string().min(1).max(80),
});
export type AcceptInviteRequest = z.input<typeof AcceptInviteRequest>;
export const AcceptInviteResponse = z.object({
  token: z.string(),
  credentialId: z.string(),
  developer: z.object({ id: z.string(), handle: z.string(), displayName: z.string() }),
  workspace: Workspace,
  role: WorkspaceRole,
});
export type AcceptInviteResponse = z.infer<typeof AcceptInviteResponse>;

export const CreateCredentialRequest = z.object({
  label: z.string().min(1).max(80),
});
export type CreateCredentialRequest = z.input<typeof CreateCredentialRequest>;
export const CreateCredentialResponse = z.object({ token: z.string(), credential: CredentialInfo });
export type CreateCredentialResponse = z.infer<typeof CreateCredentialResponse>;

export const ProjectAccessRequest = z.object({
  /** Developer handle or id, who must already be a member of the workspace. */
  developer: z.string().min(1).max(64),
  revoke: z.boolean().default(false),
});
export type ProjectAccessRequest = z.input<typeof ProjectAccessRequest>;
export const ProjectAccessEntry = z.object({
  developerId: z.string(),
  handle: z.string(),
  displayName: z.string(),
  grantedAt: Timestamp,
});
export type ProjectAccessEntry = z.infer<typeof ProjectAccessEntry>;

export const AUTH_ROUTES = {
  me: { method: 'GET', path: '/me' },
  createInvite: { method: 'POST', path: '/auth/invites' },
  acceptInvite: { method: 'POST', path: '/auth/accept' },
  listCredentials: { method: 'GET', path: '/auth/credentials' },
  createCredential: { method: 'POST', path: '/auth/credentials' },
  revokeCredential: { method: 'POST', path: '/auth/credentials/:credentialId/revoke' },
  streamTicket: { method: 'POST', path: '/stream/ticket' },
  listProjectAccess: { method: 'GET', path: '/projects/:project/access' },
  setProjectAccess: { method: 'POST', path: '/projects/:project/access' },
} as const;
