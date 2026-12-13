/**
 * Local session identity file for CLI-based agents. One file per worktree:
 * `<git toplevel>/.ycs/session.json` (gitignored), or $YCS_SESSION_FILE.
 * Contains ids only, never credentials.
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
  displayName: string;
  registeredAt: string;
}
