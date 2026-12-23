import { describe, expect, it } from 'vitest';
import { actorRecord, evidenceRecord } from '../src/lib/records';

describe('workflow record labels', () => {
  it('never calls a person an agent', () => {
    expect(actorRecord({ kind: 'human' })).toBe('human');
    expect(actorRecord({ kind: 'agent' })).toBe('agent');
    expect(actorRecord({ kind: 'system' })).toBe('automated');
  });

  it('labels evidence by where it came from', () => {
    expect(evidenceRecord('observed')).toBe('observed');
    expect(evidenceRecord('agent_reported')).toBe('agent');
    expect(evidenceRecord('human_entered')).toBe('human');
    expect(evidenceRecord('system_derived')).toBe('automated');
  });
});
