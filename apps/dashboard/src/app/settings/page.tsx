'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Button, Input, Label, Mono, PageHeader, Panel, Section, Select } from '@/components/ui';
import {
  type Connection,
  DEFAULT_API_URL,
  api,
  loadConnection,
  setConnection,
  testConnection,
} from '@/lib/api';
import { useIdentity } from '@/lib/identity';
import { useResource } from '@/lib/live';

/** Browser-only connection, read after mount so server and client render the same markup. */
function useStoredConnection(): Connection {
  const [c, setC] = useState<Connection>({ apiUrl: DEFAULT_API_URL });
  useEffect(() => {
    setC(loadConnection());
  }, []);
  return c;
}

function Code({ children }: { children: string }) {
  return (
    <pre className="overflow-x-auto rounded-md border border-line bg-raised/50 p-3 font-mono text-[12px] leading-relaxed text-fg/90">
      {children}
    </pre>
  );
}

function ServerConnection() {
  const current = useStoredConnection();
  const { session } = useIdentity();
  const [url, setUrl] = useState('');
  useEffect(() => {
    if (current.apiUrl !== DEFAULT_API_URL) setUrl(current.apiUrl);
  }, [current.apiUrl]);
  const [token, setToken] = useState('');
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const shared = !!current.token;
  return (
    <Panel className="space-y-3 p-4 text-[13px]">
      <p className="text-xs text-muted">
        {shared ? (
          <>
            Connected to a shared team server as <b>@{session?.developer?.handle ?? '…'}</b>
            {session?.workspace ? ` in workspace ${session.workspace.name}` : ''}
            {session?.role ? ` (${session.role})` : ''}. Your credential is stored in this browser
            only and is sent only to this server over https.
          </>
        ) : (
          <>
            Using the local backend on this machine. To join your team&apos;s shared server, paste
            its URL and your developer credential (from <Mono>pnpm ycs login</Mono> or{' '}
            <Mono>pnpm ycs tokens create --label dashboard</Mono>).
          </>
        )}
      </p>
      <form
        className="grid gap-2.5 sm:grid-cols-[1fr_1fr_auto]"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setStatus(null);
          try {
            const c = { apiUrl: url.replace(/\/$/, ''), token: token.trim() };
            const r = await testConnection(c);
            if (r.me.auth !== 'required' || !r.me.developer || r.me.agent) {
              throw new Error('that is not a developer credential on a shared server');
            }
            setConnection(c);
          } catch (err) {
            setStatus((err as Error).message);
          } finally {
            setBusy(false);
          }
        }}
      >
        <Input
          aria-label="Server URL"
          placeholder="https://ycs.<team>.ts.net/v1"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          required
        />
        <Input
          aria-label="Developer credential"
          type="password"
          autoComplete="off"
          placeholder="ycs_h_…"
          value={token}
          onChange={(e) => setToken(e.target.value)}
          required
        />
        <Button type="submit" disabled={busy}>
          {busy ? 'Checking…' : 'Connect'}
        </Button>
      </form>
      {status && (
        <p role="alert" className="text-xs text-bad">
          {status}
        </p>
      )}
      {shared && (
        <Button variant="ghost" size="sm" onClick={() => setConnection(null)}>
          Disconnect and use the local backend
        </Button>
      )}
    </Panel>
  );
}

export default function SettingsPage() {
  const { developers, me, setMe, reloadDevelopers, auth } = useIdentity();
  const conn = useStoredConnection();
  const health = useResource('health', () => api.health());
  const [handle, setHandle] = useState('');
  const [name, setName] = useState('');
  const [addError, setAddError] = useState<string | null>(null);
  const shared = auth === 'required';
  return (
    <>
      <PageHeader
        title="Settings"
        description="Local workspace settings, provider connection and privacy."
      />
      <div className="max-w-3xl space-y-8 p-6">
        <Section title="Server">
          <ServerConnection />
        </Section>

        {shared ? (
          <Section title="Your identity">
            <Panel className="p-4 text-[13px]">
              Signed in as <b>{me?.displayName}</b> (@{me?.handle}). On a shared server your
              identity comes from your credential and cannot be changed here.
            </Panel>
          </Section>
        ) : (
          <Section title="Your identity">
            <Panel className="space-y-3 p-4">
              <p className="text-xs text-muted">
                The dashboard acts as a human developer. This local server does not check who you
                are; this choice is stored in this browser only and recorded on everything you send.
              </p>
              <div className="grid gap-2.5 sm:grid-cols-[1fr_auto]">
                <Select
                  aria-label="Identity"
                  value={me?.id ?? ''}
                  onChange={(e) => setMe(e.target.value)}
                >
                  {developers.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.displayName} (@{d.handle})
                    </option>
                  ))}
                </Select>
              </div>
              <form
                className="grid gap-2.5 sm:grid-cols-[1fr_1fr_auto]"
                onSubmit={async (e) => {
                  e.preventDefault();
                  setAddError(null);
                  try {
                    const d = await api.upsertDeveloper({ handle, displayName: name || handle });
                    setMe(d.id);
                    reloadDevelopers();
                    setHandle('');
                    setName('');
                  } catch (err) {
                    setAddError((err as Error).message);
                  }
                }}
              >
                <Input
                  aria-label="Handle"
                  placeholder="handle (e.g. sam)"
                  value={handle}
                  onChange={(e) => setHandle(e.target.value)}
                  required
                />
                <Input
                  aria-label="Display name"
                  placeholder="Display name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
                <Button type="submit">Add developer</Button>
              </form>
              {addError && (
                <p role="alert" className="text-xs text-bad">
                  {addError}
                </p>
              )}
            </Panel>
          </Section>
        )}

        <Section title="Backend">
          <Panel className="space-y-1 p-4 text-[13px]">
            <div>
              <Label>API</Label>
              <Mono>{conn.apiUrl}</Mono>
            </div>
            <div className="pt-2">
              <Label>Data mode</Label>
              {health.data?.dataMode ?? '—'}
              {health.data?.dataMode === 'demo' && ' (seeded sample data, separate database)'}
            </div>
            <div className="pt-2">
              <Label>Authentication</Label>
              {health.data?.auth === 'required' ? 'required (shared server)' : 'off (local only)'}
            </div>
            {health.data?.dbPath && (
              <div className="pt-2">
                <Label>Database</Label>
                <Mono>{health.data.dbPath}</Mono>
              </div>
            )}
          </Panel>
        </Section>

        <Section title="Connect an agent">
          <Panel className="space-y-4 p-4 text-[13px]">
            {health.data?.connect && (
              <p>
                ChatGPT, Claude, Cursor, Grok and Gemini connect without a command line, on{' '}
                <Link href="/connect" className="underline">
                  Connect
                </Link>
                .
              </p>
            )}
            <p className="text-muted">
              Any agent with a shell can participate through the CLI. Run inside the agent&apos;s
              worktree. Identity is saved to <Mono>.ycs/session.json</Mono> (gitignored, mode 0600;
              on a shared server it also holds the agent&apos;s own revocable credential).
            </p>
            <div>
              <Label>Shared server (once per machine)</Label>
              <Code>{`pnpm ycs login --server https://<host>/v1 --invite <code> --handle <you> --name "<Your Name>"`}</Code>
            </div>
            <div>
              <Label>Claude Code</Label>
              <Code>{`pnpm ycs register --provider claude-code --key claude-code:<you>:<worktree> \\
  --name "Claude Code (<worktree>)" --dev <you> --project agent-platform-ycs --repo agent-platform-ycs`}</Code>
            </div>
            <div>
              <Label>Codex</Label>
              <Code>{`pnpm ycs register --provider codex --key codex:<you>:<worktree> \\
  --name "Codex (<worktree>)" --dev <you> --project agent-platform-ycs --repo agent-platform-ycs`}</Code>
            </div>
            <div>
              <Label>Then, at checkpoints</Label>
              <Code>{`pnpm ycs context      # decisions, known issues, your tasks
pnpm ycs inbox        # retrieve messages (marks delivered)
pnpm ycs ack <id>     # acknowledge
pnpm ycs heartbeat --status working --note "..."
pnpm ycs test --task <id> -- pnpm test   # records an observed test run`}</Code>
            </div>
            <p className="text-xs text-muted">
              MCP tools for Claude Code and Codex are provided by <Mono>packages/mcp</Mono>{' '}
              (integrations). Agents are not interrupted by new messages: they see them when they
              check their inbox.
            </p>
          </Panel>
        </Section>

        <Section title="Privacy">
          <Panel className="space-y-2 p-4 text-[13px] leading-relaxed">
            <p>
              <span className="font-medium">Shared:</span> agent/session identity, branch and
              worktree label, status notes, repo-relative file paths, command labels, test counts
              and exit codes, commit SHAs, and messages, tasks, reviews and decisions you or agents
              send explicitly.
            </p>
            <p>
              <span className="font-medium">Never collected:</span> raw prompts, model responses,
              transcripts, file contents, environment variables or credentials. Absolute paths are
              rejected; messages containing credential patterns are refused.
            </p>
            <p>
              <span className="font-medium">Allowlist:</span> agents can only register into projects
              listed under Projects.
            </p>
            {shared ? (
              <p>
                <span className="font-medium">Shared server:</span> what is listed as shared above
                is stored on <Mono>{conn.apiUrl}</Mono>. The people a project is shared with can see
                what is in it; owners of the workspace can see every project.
              </p>
            ) : (
              <p>
                <span className="font-medium">Local only:</span> the backend binds to 127.0.0.1 and
                rejects foreign Host/Origin headers. No data leaves this machine.
              </p>
            )}
          </Panel>
        </Section>
      </div>
    </>
  );
}
