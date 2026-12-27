'use client';

import type { AgentProvider } from '@ycs/protocol';
import { useIdentity } from '@/lib/identity';
import { useResource } from '@/lib/live';
import { api } from '@/lib/api';
import { useDirectory } from './directory';
import { Menu, Select } from './ui';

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
    <>
      <Select
        aria-label="Project"
        className="w-auto max-w-40"
        value={value.projectId}
        onChange={(e) => setProjectId(e.target.value || null)}
      >
        <option value="">All projects</option>
        {(projects.data ?? []).map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
      </Select>
      <Menu label="Filter" active={!!value.provider || !!value.developerId}>
        <Select
          aria-label="AI"
          value={value.provider}
          onChange={(e) =>
            onChange({ ...value, provider: e.target.value as FilterState['provider'] })
          }
        >
          <option value="">All AIs</option>
          <option value="claude-code">Claude Code</option>
          <option value="codex">Codex</option>
          <option value="other">Other AIs</option>
        </Select>
        <Select
          aria-label="Person"
          value={value.developerId}
          onChange={(e) => onChange({ ...value, developerId: e.target.value })}
        >
          <option value="">Everyone</option>
          {developers.map((d) => (
            <option key={d.id} value={d.id}>
              {d.displayName}
            </option>
          ))}
        </Select>
      </Menu>
    </>
  );
}
