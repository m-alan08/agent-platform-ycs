import type { ChatHandover, ChatListItem } from '@ycs/protocol';
import { describe, expect, it } from 'vitest';
import { isAway, waitingLine, waitsOnOthers } from '../src/lib/by-repository';
import { givenWith, receiptOf } from '../src/lib/handovers';
import { needsOf, whyOf } from '../src/lib/needs';

const chat = (more: object = {}, status: object = {}): ChatListItem =>
  ({
    id: 'c1',
    ownerId: 'me',
    title: 'Fix the total',
    waitsFor: { name: 'Bob', why: 'handover' },
    status: { state: 'done', agentId: null, agentName: null, until: null, reason: null, ...status },
    ...more,
  }) as ChatListItem;

describe('a chat that waits for another person', () => {
  it('stands in its own fold, named after whom it waits for', () => {
    expect(waitsOnOthers(chat(), '/')).toBe(true);
    expect(waitsOnOthers(chat({}, { state: 'stopped' }), '/')).toBe(true);
    expect(waitingLine(chat())).toBe('Waiting on Bob');
    expect(waitingLine(chat({ waitsFor: { name: 'Maya', why: 'question' } }))).toBe(
      'Waiting on Maya',
    );
    expect(waitsOnOthers(chat({ waitsFor: undefined }), '/')).toBe(false);
    expect(waitingLine(chat({ waitsFor: undefined }))).toBe(null);
  });

  it('stays in the list while it is open, pinned, has news or its AI is at work or needs its person', () => {
    expect(waitsOnOthers(chat(), '/chats/c1')).toBe(false);
    expect(waitsOnOthers(chat({ pinned: true }), '/')).toBe(false);
    expect(waitsOnOthers(chat({ unread: true }), '/')).toBe(false);
    for (const state of ['queued', 'working', 'limited', 'unavailable', 'failed'])
      expect(waitsOnOthers(chat({}, { state }), '/')).toBe(false);
    expect(waitsOnOthers(chat({}, { state: 'working', asks: true }), '/')).toBe(false);
  });

  it('is in one fold only: not with the merged ones as well', () => {
    expect(isAway(chat({ landed: 'merged' }), '/')).toBe(false);
    expect(isAway(chat({ landed: 'merged', waitsFor: undefined }), '/')).toBe(true);
  });

  it('is not in "Needs you" for an answer that is ready, but is for what only its person can do', () => {
    const ready = new Set(['c1']);
    expect(whyOf(chat(), ready)).toBe(null);
    expect(needsOf([chat()], 'me', ready)).toEqual([]);
    expect(whyOf(chat({ waitsFor: undefined }), ready)).toBe('ready');
    expect(whyOf(chat({}, { state: 'working', asks: true }), ready)).toBe('asks');
    expect(whyOf(chat({}, { state: 'failed' }), ready)).toBe('failed');
    expect(whyOf(chat({ unread: true }), ready)).toBe('news');
  });
});

describe('what the giver is told of a handover', () => {
  const given = (state: ChatHandover['state'], decidedAt?: string) =>
    ({ id: 'h1', state, to: { id: 'b', name: 'Bob' }, decidedAt }) as ChatHandover;
  const at = { updatedAt: '2027-01-01T10:00:00.000Z' };
  const later = '2027-01-01T11:00:00.000Z';

  it('says whom it waits for, and that it can be taken back', () => {
    expect(receiptOf([given('waiting')], at)).toEqual({ text: 'Waiting on Bob', takeBack: 'h1' });
  });
  it('says what the teammate did, without a way back', () => {
    expect(receiptOf([given('taken', later)], at)).toEqual({ text: 'Bob took it' });
    expect(receiptOf([given('dismissed', later)], at)).toEqual({ text: 'Bob dismissed it' });
  });
  it('says nothing of one taken back, of none, or once the chat was written in again', () => {
    expect(receiptOf([given('withdrawn', later)], at)).toBe(null);
    expect(receiptOf([], at)).toBe(null);
    expect(receiptOf(undefined, at)).toBe(null);
    expect(receiptOf([given('taken', '2027-01-01T09:00:00.000Z')], at)).toBe(null);
    expect(receiptOf([given('taken')], at)).toBe(null);
  });
  it('is of the newest one', () => {
    expect(receiptOf([given('waiting'), given('dismissed', later)], at)?.text).toBe(
      'Waiting on Bob',
    );
  });
});

describe('what goes along with a handover', () => {
  const preview = { title: 't', repository: null, branch: null, said: 'The end.' };
  it('is the chat’s end only when its person changed it', () => {
    expect(givenWith(preview, { said: 'The end.', tried: '' })).toEqual({});
    expect(givenWith(preview, { said: 'end.', tried: '' })).toEqual({ said: 'end.' });
    expect(givenWith(preview, { said: '', tried: '' })).toEqual({ said: '' });
  });
  it('has what was tried, and nothing for an older server without a preview', () => {
    expect(givenWith(preview, { said: 'The end.', tried: ' a\nb ' })).toEqual({ tried: 'a\nb' });
    expect(givenWith(null, { said: '', tried: '' })).toEqual({});
  });
});
