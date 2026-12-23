import { describe, expect, it } from 'vitest';
import { actorRecord, evidenceRecord, testVerdict } from '../src/lib/records';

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

describe('test results of a run', () => {
  it('a test that changed tracked files is never shown as passed', () => {
    expect(testVerdict({ exitCode: 0 })).toEqual({ tone: 'ok', label: 'passed' });
    expect(testVerdict({ exitCode: 0, modifiedFiles: ['src/a.js'] })).toMatchObject({
      tone: 'warn',
      label: expect.stringContaining('invalid'),
    });
    expect(testVerdict({ exitCode: 1, modifiedFiles: ['src/a.js'] }).tone).toBe('bad');
    expect(testVerdict({ exitCode: 0, timedOut: true }).tone).toBe('bad');
  });
});
