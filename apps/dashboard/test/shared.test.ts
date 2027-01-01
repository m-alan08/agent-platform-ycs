import { describe, expect, it } from 'vitest';
import { learnedBy, letInLine, oneLine, writesHere } from '../src/lib/shared';

describe('what a chat’s person lets teammates have, in words', () => {
  it('says who is let in and for what', () => {
    const at = '2027-01-01T00:00:00.000Z';
    expect(letInLine({ id: 'dev_1', name: 'Wes', write: false, at })).toBe('Wes can read');
    expect(letInLine({ id: 'dev_1', name: 'Wes', write: true, at })).toBe('Wes can read and write');
  });

  it('gives the box to who may write, and says whose chat it is to everybody else', () => {
    expect(writesHere({ guest: 'write', ownerName: 'Ann' })).toBeNull();
    expect(writesHere({ guest: 'read', ownerName: 'Ann' })).toBe('Only Ann can write here.');
    expect(writesHere({ ownerName: 'Ann' })).toBe('Only Ann can write here.');
  });

  it('names who added a line and when, and marks an old one', () => {
    const l = { by: { id: 'dev_1', name: 'Ann' }, at: '2027-01-01T00:00:00.000Z' };
    const day = (iso: string) => iso.slice(0, 10);
    expect(learnedBy(l, day)).toBe('Ann · 2027-01-01');
    expect(learnedBy({ ...l, old: true }, day)).toBe('Ann · 2027-01-01 · old');
  });

  it('makes one line of what is to be added', () => {
    expect(oneLine('  Tax rounding\nlives in  src/tax.ts ')).toBe(
      'Tax rounding lives in src/tax.ts',
    );
    expect(oneLine(' \n ')).toBe('');
  });
});
