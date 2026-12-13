'use client';

import type { AgentProvider } from '@ycs/protocol';
import { useIdentity } from '@/lib/identity';
import { useResource } from '@/lib/live';
import { api } from '@/lib/api';
import { useDirectory } from './directory';
import { Select } from './ui';

export interface FilterState {
  projectId: string;
  provider: '' | AgentProvider;
  developerId: string;
}

export function Filters({
  value,
  onChange,
}: {
  value: FilterState;
  onChange: (v: FilterState) => void;
}) {
  const projects = useResource('projects', () => api.listProjects());
  const { developers } = useDirectory();
  const { setProjectId } = useIdentity();
  return (
    <div className="flex flex-wrap items-center gap-2 px-6 pb-3">
      <Select
        aria-label="Project"
        className="w-auto"
        value={value.projectId}
        onChange={(e) => (
          setProjectId(e.target.value || null),
          onChange({ ...value, projectId: e.target.value })
        )}
      >
        <option value="">All projects</option>
        {(projects.data ?? []).map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
      </Select>
      <Select
        aria-label="Provider"
        className="w-auto"
        value={value.provider}
        onChange={(e) =>
          onChange({ ...value, provider: e.target.value as FilterState['provider'] })
        }
      >
        <option value="">All providers</option>
        <option value="claude-code">Claude Code</option>
        <option value="codex">Codex</option>
        <option value="other">Other</option>
      </Select>
      <Select
        aria-label="Developer"
        className="w-auto"
        value={value.developerId}
        onChange={(e) => onChange({ ...value, developerId: e.target.value })}
      >
        <option value="">All developers</option>
        {developers.map((d) => (
          <option key={d.id} value={d.id}>
            {d.displayName}
          </option>
        ))}
      </Select>
    </div>
  );
}
