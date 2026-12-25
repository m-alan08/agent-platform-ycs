/**
 * Local session identity file for CLI-based agents. One file per worktree:
 * `<git toplevel>/.ycs/session.json` (gitignored), or $YCS_SESSION_FILE.
 * Holds ids and, on shared servers, this agent's own credential: written with mode 0600.
 */
export interface LocalSession {
  apiUrl: string;
  project: string;
  projectId: string;
  agentId: string;
  agentKey: string;
  sessionId: string;
  developerId: string;
  provider: string;
  /** (1.17.0) Which of the `other` providers it is. */
  app?: string;
  displayName: string;
  registeredAt: string;
  /** Agent credential (shared servers only). Never commit; .ycs/ is git-ignored. */
  token?: string;
  credentialId?: string;
}

/** Per-user developer credentials, one per server: ~/.config/ycs/credentials.json (mode 0600). */
export interface UserCredentials {
  default?: string;
  servers: Record<
    string,
    { token: string; credentialId: string; handle: string; workspace: string; savedAt: string }
  >;
}
