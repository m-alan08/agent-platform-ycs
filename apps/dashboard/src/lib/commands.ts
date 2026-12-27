import type { AgentCommand } from '@ycs/protocol';

/** Those that "/" and what follows it can mean, the ones that begin with it first. */
export function commandsFor(text: string, all: AgentCommand[] | undefined): AgentCommand[] {
  const typed = /^\/(\S*)$/.exec(text)?.[1]?.toLowerCase();
  if (typed === undefined || !all) return [];
  const at = (c: AgentCommand) => c.name.toLowerCase().indexOf(typed);
  return all
    .filter((c) => at(c) >= 0)
    .sort((a, b) => Number(at(a) > 0) - Number(at(b) > 0))
    .slice(0, 100);
}
