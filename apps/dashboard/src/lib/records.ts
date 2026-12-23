import type { ActorRef, ProvenanceSource } from '@ycs/protocol';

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
