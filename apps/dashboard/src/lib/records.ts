import type { ActorRef, ProvenanceSource, RunTestResult } from '@ycs/protocol';

export type RecordKind = 'automated' | 'worker' | 'agent' | 'observed' | 'human';

/** The kind of record that something a participant did is. */
export const actorRecord = (a: Pick<ActorRef, 'kind'>): RecordKind =>
  a.kind === 'human' ? 'human' : a.kind === 'agent' ? 'agent' : 'automated';

const EVIDENCE: Record<ProvenanceSource, RecordKind> = {
  observed: 'observed',
  agent_reported: 'agent',
  human_entered: 'human',
  system_derived: 'automated',
};
export const evidenceRecord = (source: ProvenanceSource): RecordKind => EVIDENCE[source];

/** A passing exit code alone is no pass: a test that changed the code did not test the commit. */
export function testVerdict(t: Pick<RunTestResult, 'exitCode' | 'timedOut' | 'modifiedFiles'>): {
  tone: 'ok' | 'warn' | 'bad';
  label: string;
} {
  if (t.timedOut) return { tone: 'bad', label: 'timed out' };
  if (t.exitCode !== 0) return { tone: 'bad', label: `failed (exit ${t.exitCode})` };
  if (t.modifiedFiles?.length) return { tone: 'warn', label: 'invalid, changed tracked files' };
  return { tone: 'ok', label: 'passed' };
}
