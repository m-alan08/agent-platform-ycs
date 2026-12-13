'use client';

import { useState } from 'react';
import { Button, Input, Label, Mono, PageHeader, Panel, Section, Select } from '@/components/ui';
import { API_URL, api } from '@/lib/api';
import { useIdentity } from '@/lib/identity';
import { useResource } from '@/lib/live';

function Code({ children }: { children: string }) {
  return (
    <pre className="overflow-x-auto rounded-md border border-line bg-raised/50 p-3 font-mono text-[12px] leading-relaxed text-fg/90">
      {children}
    </pre>
  );
}

export default function SettingsPage() {
  const { developers, me, setMe } = useIdentity();
  const health = useResource('health', () => api.health());
  const [handle, setHandle] = useState('');
  const [name, setName] = useState('');
  return (
    <>
      <PageHeader
        title="Settings"
        description="Local workspace settings, provider connection and privacy."
      />
      <div className="max-w-3xl space-y-8 p-6">
        <Section title="Your identity">
          <Panel className="space-y-3 p-4">
            <p className="text-xs text-muted">
              The dashboard acts as a human developer. v0.1 has no authentication; this choice is
              stored in this browser only and recorded on everything you send.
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
                const d = await api.upsertDeveloper({ handle, displayName: name || handle });
                setMe(d.id);
                setHandle('');
                setName('');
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
          </Panel>
        </Section>

        <Section title="Backend">
          <Panel className="space-y-1 p-4 text-[13px]">
            <div>
              <Label>API</Label>
              <Mono>{API_URL}</Mono>
            </div>
            <div className="pt-2">
              <Label>Data mode</Label>
              {health.data?.dataMode ?? '—'}
              {health.data?.dataMode === 'demo' && ' (seeded sample data, separate database)'}
            </div>
            <div className="pt-2">
              <Label>Database</Label>
              <Mono>{health.data?.dbPath ?? '—'}</Mono>
            </div>
          </Panel>
        </Section>

        <Section title="Connect an agent">
          <Panel className="space-y-4 p-4 text-[13px]">
            <p className="text-muted">
              Any agent with a shell can participate through the CLI. Run inside the agent&apos;s
              worktree. Identity is saved to <Mono>.ycs/session.json</Mono> (gitignored, ids only).
            </p>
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
            <p>
              <span className="font-medium">Local only:</span> the backend binds to 127.0.0.1 and
              rejects foreign Host/Origin headers. No data leaves this machine.
            </p>
          </Panel>
        </Section>
      </div>
    </>
  );
}
