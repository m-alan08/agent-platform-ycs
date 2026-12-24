/** What chats and runs ask about an AI's cloud computer. Apart, so that they need nothing of the rest. */
import type { ChatStatus, Run } from '@ycs/protocol';
import type { Ctx, Db } from '@ycs/storage';

type Waiting = Pick<Run, 'agent' | 'status' | 'pause'>;
export type ComputerNote = Pick<ChatStatus, 'computer'>;

/** The computers of the server that has this database open, if it has any. */
export const computersOf = new WeakMap<
  Db,
  {
    canWake(agentId: string): boolean;
    isLeaving(agentId: string): boolean;
    note(r: Waiting): ComputerNote;
  }
>();

/** Its computer is asleep, and wakes as soon as there is work: as good as one that is on. */
export const canWake = (ctx: Ctx, agentId: string): boolean =>
  computersOf.get(ctx.db)?.canWake(agentId) ?? false;

/** It is being put to sleep. Work it took now would be lost with it. */
export const isLeaving = (ctx: Ctx, agentId: string): boolean =>
  computersOf.get(ctx.db)?.isLeaving(agentId) ?? false;

/** What a waiting chat says about its AI's cloud computer. Nothing for any other AI. */
export const computerNote = (ctx: Ctx, r: Waiting): ComputerNote =>
  computersOf.get(ctx.db)?.note(r) ?? {};
