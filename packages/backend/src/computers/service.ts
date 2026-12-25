/**
 * Cloud computers (1.16.0): one for each person in an organization. This decides who may have one,
 * when it wakes and sleeps, and leads the person through their provider's own sign-in. What runs it
 * is behind `ComputerProvider`.
 *
 * The login stays on the computer. The code a person pastes goes from the request to the input of the
 * provider's program: it is in no record, no log and no error.
 */
import { randomBytes } from 'node:crypto';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import { join } from 'node:path';
import {
  type Agent,
  type Chat,
  type Computer,
  type ComputerSignIn,
  type ComputerState,
  type Run,
  type StreamEvent,
  type TeamComputer,
  JoinComputerRequest,
  SignInCodeRequest,
  SignInOnComputerRequest,
  newId,
} from '@ycs/protocol';
import {
  type Ctx,
  type Principal,
  AppError,
  accessibleProjectIds,
  conflict,
  doc,
  docs,
  forbidden,
  hashSecret,
  issueCredential,
  iso,
  notFound,
  requestScope,
  unauthorized,
} from '@ycs/storage';
import { registerAgent } from '../services/agents';
import { cancelRun, completeRun, getRunRecord, resumeRun } from '../services/runs';
import { itWorks } from '../services/working';
import { openGate } from './gate';
import { type ComputerNote, computersOf } from './known';
import type { ComputerProvider, ComputerRef, SignInProgram } from './provider';

const TIMES = {
  /** Without work for this long, it sleeps. */
  idleMs: 5 * 60_000,
  /** Not there after this long: it did not start. */
  startMs: 60_000,
  signInMs: 10 * 60_000,
  /** The provider's program has the code, and has this long to say what it thinks of it. */
  checkMs: 60_000,
  codeMs: 10 * 60_000,
  tickMs: 30_000,
};
export type ComputerTimes = typeof TIMES;

/** System users of computers. The image knows these numbers (deploy/computer/Dockerfile). */
const UIDS = { from: 20_001, to: 20_999 };

interface Row extends ComputerRef {
  workspace_id: string;
  developer_id: string;
  agent_id: string | null;
  signed_in_at: string | null;
  code_hash: string | null;
  code_expires_at: string | null;
  joined_at: string | null;
  removed_at: string | null;
}

/** What is true only while this server runs. */
interface Live {
  up: boolean;
  /** Told to stop, and perhaps not gone yet. */
  leaving?: boolean;
  /** When it was last told to wake. */
  since: number;
  /** It has spoken to the server since then. */
  contact: boolean;
  failed: boolean;
  lastWork: number;
  /** One thing at a time is done to a computer. */
  queue: Promise<void>;
  closeGate?: () => void;
  signIn?: SignIn;
  problem?: ComputerSignIn['problem'];
}
interface SignIn {
  state: 'preparing' | 'open' | 'checking';
  url?: string;
  program?: SignInProgram;
  timer?: ReturnType<typeof setTimeout>;
  over: boolean;
}

export interface ComputersOptions {
  provider: ComputerProvider;
  /** Parent of the computers' own folders. */
  folder: string;
  server: Server;
  /** Everybody may sign in. Otherwise only the server's founder, for themselves. */
  signInForAll: boolean;
  times?: Partial<ComputerTimes>;
}

/** Only Anthropic's own pages: a person is sent there to type their password. */
export function signInAddress(text: string): string | null {
  // The end of the address must be there too. A terminal's colours begin with an escape character.
  // eslint-disable-next-line no-control-regex
  for (const [, found] of text.matchAll(/(https:\/\/[^\s"'<>\u001b]+)(?=[\s"'<>\u001b])/g)) {
    const url = URL.parse(found!);
    if (
      url &&
      ['claude.ai', 'claude.com'].includes(url.hostname) &&
      !url.port &&
      !url.username &&
      !url.password
    )
      return url.href;
  }
  return null;
}

export class Computers {
  private readonly live = new Map<string, Live>();
  private readonly times: ComputerTimes;
  private readonly timers = new Set<ReturnType<typeof setTimeout>>();
  private readonly stopListening: () => void;
  private usable = false;
  private closed = false;

  constructor(
    private readonly ctx: Ctx,
    subscribe: (l: (e: StreamEvent) => void) => () => void,
    private readonly o: ComputersOptions,
  ) {
    this.times = { ...TIMES, ...o.times };
    computersOf.set(ctx.db, this);
    // Nobody else on this machine gets to a computer's sockets.
    mkdirSync(o.folder, { recursive: true, mode: 0o700 });
    // An event comes from the middle of a change: what it means is looked at after it.
    this.stopListening = subscribe((e) => {
      if (e.type === 'run.updated' && e.entityId) this.later(() => this.onRun(e.entityId!));
      if (e.type === 'project.created') this.later(() => this.onAccess());
    });
    const tick = setInterval(() => void this.tick(), this.times.tickMs);
    tick.unref();
    this.timers.add(tick);
    void this.tick();
  }

  // --- for the person

  async get(p: Principal): Promise<Computer> {
    this.human(p);
    await this.look();
    return this.view(p);
  }

  async signIn(p: Principal, input: unknown): Promise<Computer> {
    this.human(p);
    const { onlyMe } = SignInOnComputerRequest.parse(input);
    await this.look();
    if (!this.usable) throw conflict('This server has no cloud computers.');
    const allowed = this.allowed(p);
    if (allowed === 'no' || (allowed === 'only_me' && !onlyMe))
      throw forbidden('Signing in on a cloud computer is not turned on here.');
    const old = this.rowOf(p);
    if (old?.removed_at) await this.erase(old);
    const row = this.rowOf(p) ?? this.newRow(p);
    const l = this.of(row);
    // One sign-in, however many tabs ask for it.
    if (!l.signIn) {
      delete l.problem;
      const s: SignIn = { state: 'preparing', over: false };
      l.signIn = s;
      s.timer = this.after(this.times.signInMs, () => this.endSignIn(row, s, 'expired'));
      void this.prepare(row, s).catch((e: unknown) => {
        if (!s.over) this.warn(row, 'sign-in', e);
        this.endSignIn(row, s, 'failed');
      });
    }
    return this.view(p);
  }

  private async prepare(row: Row, s: SignIn): Promise<void> {
    await this.wake(row);
    await this.until(row, s);
    if (s.over) return;
    const program = this.o.provider.signIn(row);
    s.program = program;
    program.onText((text) => {
      if (s.url || s.over) return;
      const url = signInAddress(text);
      if (!url) return;
      s.url = url;
      s.state = 'open';
      this.changed();
    });
    await program.ended;
    // It ended by itself before it had a code.
    if (s.state !== 'checking') this.endSignIn(row, s, 'failed');
  }

  code(p: Principal, input: unknown): Computer {
    this.human(p);
    const { code } = SignInCodeRequest.parse(input);
    const row = this.rowOf(p);
    const l = row && this.of(row);
    const s = l?.signIn;
    if (!row || !s?.program || s.state !== 'open')
      throw conflict('This sign-in is over. Start it again.');
    s.state = 'checking';
    s.program.answer(code);
    void this.check(row, s).catch((e: unknown) => {
      this.warn(row, 'sign-in', e);
      this.endSignIn(row, s, 'failed');
    });
    return this.view(p);
  }

  private async check(row: Row, s: SignIn): Promise<void> {
    await Promise.race([
      s.program!.ended,
      new Promise<void>((done) => this.after(this.times.checkMs, done)),
    ]);
    // Whatever it said: signed in is who its own program calls signed in.
    const { signedIn, plan } = await this.o.provider.account(row);
    if (s.over || this.closed) return;
    if (!signedIn || !plan) return this.endSignIn(row, s, signedIn ? 'plan' : 'code');
    this.enlist(row);
    const l = this.of(row);
    // From here on it is waited for its worker, not for the person.
    l.since = this.now();
    if (row.agent_id && !this.hasKey(row)) {
      this.giveCode(row);
      // Until it has its key, no chat could use it.
      while (!s.over && !this.closed && !this.hasKey(row) && !this.hasFailed(this.row(row.id)!))
        await this.pause();
    }
    this.endSignIn(row, s);
    this.goOn(row);
  }

  private endSignIn(row: Row, s: SignIn, problem?: ComputerSignIn['problem']): void {
    if (s.over) return;
    s.over = true;
    clearTimeout(s.timer);
    s.program?.stop();
    const l = this.of(row);
    if (l.signIn === s) delete l.signIn;
    if (problem) l.problem = problem;
    l.lastWork = this.now();
    this.changed();
  }

  /** The person looks at a chat, or presses "Try again". */
  wakeFor(p: Principal): Computer {
    this.human(p);
    const row = this.rowOf(p);
    if (row && !row.removed_at && row.signed_in_at) void this.wake(row, true);
    return this.view(p);
  }

  async remove(p: Principal, anyway: boolean): Promise<Computer> {
    this.human(p);
    const row = this.rowOf(p);
    if (!row || row.removed_at) throw notFound('computer', 'yours');
    const chats = this.unsaved(row);
    if (chats.length && !anyway)
      throw conflict('Changes in these chats are only on this computer.', { chats });
    await this.drop(row);
    return this.view(p);
  }

  /** The computer itself, once, in place of the person. `from`: which computer's way in it used. */
  join(input: unknown, from: string | undefined) {
    const { code } = JoinComputerRequest.parse(input);
    const { db } = this.ctx;
    const now = iso(this.ctx);
    const row = this.rows('code_hash = ?', hashSecret(code))[0];
    if (
      !row?.agent_id ||
      row.removed_at ||
      row.code_expires_at! <= now ||
      from !== nameFor(row) ||
      !this.principal(row)
    )
      throw unauthorized('this code is invalid, used or expired');
    const agentId = row.agent_id;
    const token = db.tx(() => {
      db.run(
        `UPDATE computers SET code_hash = NULL, code_expires_at = NULL, joined_at = ?
          WHERE id = ?`,
        now,
        row.id,
      );
      this.revoke(row);
      return issueCredential(db, {
        kind: 'agent',
        workspaceId: row.workspace_id,
        developerId: row.developer_id,
        agentId,
        label: 'Cloud computer',
        nowIso: now,
      }).token;
    });
    rmSync(join(row.folder, 'code'), { force: true });
    return { token, agentId };
  }

  /** For the founder: which computers there are and what they do. Nothing about a login. */
  team(p: Principal): TeamComputer[] {
    if (p.kind !== 'human' || p.role !== 'owner') throw forbidden('only the founder can see this');
    return this.rows('workspace_id = ?', p.workspaceId).map((row) => ({
      developerId: row.developer_id,
      state: this.stateOf(row),
      chat: this.chatOf(row),
    }));
  }

  // --- for the rest of the server

  canWake(agentId: string): boolean {
    const row = this.usable ? this.rowOfAgent(agentId) : undefined;
    return !!row?.signed_in_at && !this.hasFailed(row);
  }

  isLeaving(agentId: string): boolean {
    const row = this.rowOfAgent(agentId);
    return !!row && !!this.of(row).leaving;
  }

  note(r: Pick<Run, 'agent' | 'status' | 'pause'>): ComputerNote {
    const signedOut = r.status === 'paused' && r.pause?.kind === 'auth';
    if (r.status !== 'queued' && !signedOut) return {};
    const row = this.rowOfAgent(r.agent.id);
    if (!row) return {};
    if (signedOut || !row.signed_in_at) return { computer: 'signed_out' };
    if (this.hasFailed(row)) return { computer: 'failed' };
    return this.works(row) ? {} : { computer: 'starting' };
  }

  close(): void {
    this.closed = true;
    this.stopListening();
    for (const t of this.timers) clearTimeout(t);
    for (const l of this.live.values()) {
      l.signIn?.program?.stop();
      l.closeGate?.();
    }
    computersOf.delete(this.ctx.db);
  }

  // --- waking and sleeping

  /** `again`: also when it failed before. */
  private async wake(row: Row, again = true): Promise<void> {
    const l = this.of(row);
    l.lastWork = this.now();
    if (this.hasFailed(row)) {
      if (!again) return;
    } else if (l.up) return;
    l.up = true;
    l.failed = false;
    l.contact = false;
    l.since = this.now();
    this.changed(row);
    this.after(this.times.startMs + 50, () => {
      if (this.hasFailed(row)) this.changed(row);
    });
    await this.next(row, async () => {
      try {
        l.closeGate ??= await openGate({
          folder: row.folder,
          name: nameFor(row),
          server: this.o.server,
          onContact: () => this.onContact(l),
        });
        this.enlist(row, false);
        this.letIn(row.id, true);
        if ((await this.o.provider.status(row)) === 'none') await this.o.provider.create(row);
        await this.o.provider.wake(row);
      } catch (e) {
        l.failed = true;
        this.warn(row, 'start', e);
        this.changed(row);
      }
    });
  }

  private onContact(l: Live): void {
    if (l.contact) return;
    l.contact = true;
    this.later(() => this.changed());
  }

  private async sleep(row: Row): Promise<void> {
    await this.next(row, async () => {
      const l = this.of(row);
      if (!this.isIdle(row, l)) return; // something came while this waited
      l.up = false;
      l.leaving = true;
      await this.o.provider.sleep(row).catch((e: unknown) => this.warn(row, 'sleep', e));
      l.leaving = false;
    });
    this.changed();
    // A message that came while it fell asleep.
    if (!this.closed && this.hasWork(row)) void this.wake(row, false);
  }

  private isIdle = (row: Row, l: Live) =>
    l.up &&
    !l.signIn &&
    !this.isAtWork(row) &&
    !this.hasWork(row) &&
    this.now() - l.lastWork >= this.times.idleMs;

  /** Every half minute, and when the server starts. */
  async tick(): Promise<void> {
    await this.look();
    if (this.closed || !this.usable) return;
    this.onAccess();
    await Promise.all(
      this.rows('1 = 1').map(async (row) => {
        if (row.removed_at) return this.erase(row).catch((e) => this.warn(row, 'removal', e));
        const l = this.of(row);
        if (l.signIn || (l.up && !this.works(row) && !this.hasFailed(row))) return;
        const { up, since } = l;
        const is = await this.o.provider.status(row).catch(() => null);
        // Woken or put to sleep meanwhile: what was seen is no longer so.
        if (this.closed || !is || l.up !== up || l.since !== since || l.leaving) return;
        if (is === 'awake' && !l.up) await this.adopt(row, l);
        // It ended by itself, or this machine was restarted.
        else if (is !== 'awake' && l.up && !this.hasFailed(row)) l.up = false;
        if (this.isAtWork(row)) l.lastWork = this.now();
        if (!l.up && this.hasWork(row)) void this.wake(row, false);
        else if (this.isIdle(row, l)) void this.sleep(row);
      }),
    );
  }

  /** It went on while the server was off. */
  private adopt = (row: Row, l: Live) =>
    this.next(row, async () => {
      if (l.up) return;
      l.closeGate ??= await openGate({
        folder: row.folder,
        name: nameFor(row),
        server: this.o.server,
        onContact: () => this.onContact(l),
      });
      Object.assign(l, { up: true, contact: true, since: 0, lastWork: this.now() });
    }).catch((e: unknown) => this.warn(row, 'connection', e));

  private onRun(id: string): void {
    let r: Run;
    try {
      r = getRunRecord(this.ctx, id);
    } catch {
      return; // its chat was deleted
    }
    const row = this.rowOfAgent(r.agent.id);
    if (!row) return;
    if (r.status === 'running') this.of(row).lastWork = this.now();
    if (r.status === 'paused' && r.pause?.kind === 'auth' && row.signed_in_at) {
      this.ctx.db.run('UPDATE computers SET signed_in_at = NULL WHERE id = ?', row.id);
      this.changed();
    }
    // One that failed is tried again by its person, or it would be tried for ever.
    if ((r.status === 'queued' || this.hasPush(row)) && row.signed_in_at && this.hasWork(row))
      void this.wake(row, false);
  }

  /** Somebody joined a project, or left the organization. */
  private onAccess(): void {
    for (const row of this.rows('removed_at IS NULL')) {
      if (!this.principal(row)) void this.drop(row).catch((e) => this.warn(row, 'removal', e));
      else {
        this.enlist(row, false);
        this.letIn(row.id);
      }
    }
  }

  // --- the AI on it

  /** Its agent, in every project its person can use now. With `signedIn`, also a way to get in. */
  private enlist(row: Row, signedIn = true): void {
    if (!signedIn && !row.agent_id && !row.signed_in_at) return;
    const p = this.principal(row);
    if (!p) return;
    const { db } = this.ctx;
    const now = iso(this.ctx);
    db.tx(() => {
      const missing = [...accessibleProjectIds(db, p)!].filter(
        (id) =>
          !row.agent_id ||
          !db.get(
            'SELECT 1 AS x FROM sessions WHERE agent_id = ? AND project_id = ? AND ended_at IS NULL',
            row.agent_id,
            id,
          ),
      );
      const { handle } = doc<{ handle: string }>(
        db.get('SELECT doc FROM developers WHERE id = ?', row.developer_id),
      )!;
      for (const project of missing) {
        const r = requestScope.run(p, () =>
          registerAgent(this.ctx, {
            agent: {
              // The same AI again when somebody removes their computer and gets a new one.
              agentKey: `cloud:${row.workspace_id}:${row.developer_id}`,
              provider: 'claude-code',
              displayName: 'Claude',
              origin: 'live',
              capabilities: ['inbox', 'tasks', 'reviews', 'managed_runs'],
            },
            developer: { handle },
            session: { project, status: 'idle' },
            via: 'cloud',
          }),
        );
        // It has one key for all of its projects, and only the computer ever sees that.
        db.run('DELETE FROM credentials WHERE id = ?', r.credential!.id);
        row.agent_id = r.agent.id;
      }
      db.run('UPDATE computers SET agent_id = ? WHERE id = ?', row.agent_id, row.id);
      if (signedIn) db.run('UPDATE computers SET signed_in_at = ? WHERE id = ?', now, row.id);
    });
  }

  private hasKey = (row: Row) =>
    !!this.ctx.db.get(
      'SELECT 1 AS x FROM credentials WHERE agent_id = ? AND revoked_at IS NULL',
      row.agent_id,
    );

  /**
   * One that never got its key, or stopped before it had put it away, gets another code. A key that
   * was in use and that somebody revoked is not replaced.
   */
  private letIn(id: string, waking = false): void {
    const row = this.row(id);
    if (!row?.signed_in_at || !row.agent_id) return;
    if (row.code_expires_at && row.code_expires_at > iso(this.ctx)) return;
    const unused =
      waking &&
      this.ctx.db.get(
        `SELECT 1 AS x FROM credentials
          WHERE agent_id = ? AND revoked_at IS NULL AND last_used_at IS NULL`,
        row.agent_id,
      );
    if (!row.joined_at || unused) this.giveCode(row);
  }

  private giveCode(row: Row): void {
    const code = `ycs_cmp_${randomBytes(24).toString('base64url')}`;
    this.ctx.db.run(
      'UPDATE computers SET code_hash = ?, code_expires_at = ? WHERE id = ?',
      hashSecret(code),
      new Date(this.now() + this.times.codeMs).toISOString(),
      row.id,
    );
    mkdirSync(row.folder, { recursive: true, mode: 0o755 });
    // Not an argument or a variable: those stay readable for as long as the container is there.
    writeFileSync(join(row.folder, 'code'), code, { mode: 0o644 });
  }

  /** Signed in again: what stopped for that goes on. */
  private goOn(row: Row): void {
    const as = { kind: 'human' as const, id: row.developer_id };
    if (row.agent_id) itWorks(this.ctx, row.agent_id);
    for (const r of this.runs(row, "status = 'paused'"))
      if (r.pause?.kind === 'auth')
        requestScope.exit(() => resumeRun(this.ctx, r.id, { as, note: 'signed in again' }));
  }

  private revoke(row: Row): void {
    if (row.agent_id)
      this.ctx.db.run(
        'UPDATE credentials SET revoked_at = ? WHERE agent_id = ? AND revoked_at IS NULL',
        iso(this.ctx),
        row.agent_id,
      );
  }

  // --- removing

  /** Its key ends now. Its disk is erased now, or as soon as that works. */
  private async drop(row: Row): Promise<void> {
    const l = this.of(row);
    if (l.signIn) this.endSignIn(row, l.signIn);
    const { db } = this.ctx;
    const as = { kind: 'human' as const, id: row.developer_id };
    db.tx(() => {
      db.run(
        'UPDATE computers SET removed_at = ?, signed_in_at = NULL, code_hash = NULL WHERE id = ?',
        iso(this.ctx),
        row.id,
      );
      this.revoke(row);
      if (!row.agent_id) return;
      // It stays in what it wrote, and is offered nowhere.
      const agent = doc<Agent>(db.get('SELECT doc FROM agents WHERE id = ?', row.agent_id))!;
      agent.capabilities = agent.capabilities.filter((c) => c !== 'managed_runs');
      db.run('UPDATE agents SET doc = ? WHERE id = ?', JSON.stringify(agent), agent.id);
      db.run(
        `UPDATE sessions SET ended_at = ?1, doc = json_set(doc, '$.endedAt', ?1)
          WHERE agent_id = ?2 AND ended_at IS NULL`,
        iso(this.ctx),
        agent.id,
      );
      for (const r of this.runs(row, "status IN ('queued', 'running', 'paused')"))
        requestScope.exit(() => {
          const left = cancelRun(this.ctx, r.id, { as, note: 'its computer was removed' });
          // Nobody is there to stop it, so it ends here.
          if (left.status === 'running')
            completeRun(this.ctx, r.id, {
              as: { kind: 'agent', id: agent.id },
              leaseToken: getRunRecord(this.ctx, r.id).lease!.token!,
              outcome: 'cancelled',
              message: 'its computer was removed',
            });
        });
    });
    this.changed();
    await this.erase(row);
  }

  private erase = (row: Row) =>
    this.next(row, async () => {
      if (!this.ctx.db.get('SELECT 1 AS x FROM computers WHERE id = ?', row.id)) return;
      await this.o.provider.remove(row);
      const l = this.of(row);
      l.closeGate?.();
      rmSync(row.folder, { recursive: true, force: true });
      this.live.delete(row.id);
      if (!this.closed) this.ctx.db.run('DELETE FROM computers WHERE id = ?', row.id);
      this.changed();
    });

  /** Chats whose last changes from here are not on GitHub. */
  private unsaved(row: Row): Array<{ id: string; title: string }> {
    if (!row.agent_id) return [];
    return docs<Chat>(
      this.ctx.db.all(
        `SELECT c.doc FROM chats c WHERE c.id IN (
           SELECT json_extract(r.doc, '$.chatId') FROM runs r WHERE r.agent_id = ?
             AND (json_extract(r.doc, '$.result.workspace.commit')
                    != json_extract(r.doc, '$.result.workspace.baseCommit')
               OR json_extract(r.doc, '$.checkpoint.workspace.commit')
                    != json_extract(r.doc, '$.checkpoint.workspace.baseCommit'))
             AND NOT EXISTS (SELECT 1 FROM run_pushes p
                             WHERE p.run_id = r.id AND p.state IN ('pushed', 'replaced')))
         ORDER BY c.updated_at DESC`,
        row.agent_id,
      ),
    ).map((c) => ({ id: c.id, title: c.title }));
  }

  // --- what is so

  private stateOf(row: Row): ComputerState {
    const l = this.of(row);
    if (row.removed_at) return 'none';
    if (this.hasFailed(row)) return 'failed';
    if (l.up) return l.contact ? 'awake' : 'starting';
    return row.signed_in_at || l.signIn ? 'asleep' : 'none';
  }

  private hasFailed(row: Row): boolean {
    const l = this.of(row);
    return (
      l.failed ||
      (l.up && !(l.contact && this.works(row)) && this.now() - l.since > this.times.startMs)
    );
  }

  /** Its worker has asked for work since it woke. Before the sign-in there is none to wait for. */
  private works(row: Row): boolean {
    const l = this.of(row);
    if (!l.up || !l.contact) return false;
    if (!row.signed_in_at || !row.agent_id) return true;
    const seen = this.ctx.db.get<{ seen_at: string }>(
      'SELECT seen_at FROM agent_workers WHERE agent_id = ?',
      row.agent_id,
    );
    return !!seen && Date.parse(seen.seen_at) >= l.since;
  }

  private view(p: Principal): Computer {
    const row = this.rowOf(p);
    const l = row && this.of(row);
    const s = l?.signIn;
    return {
      available: this.usable,
      allowed: this.allowed(p),
      state: row ? this.stateOf(row) : 'none',
      signIns: [
        {
          provider: 'claude-code',
          state: s?.state ?? (row?.signed_in_at && !row.removed_at ? 'done' : 'none'),
          ...(s?.url && s.state === 'open' ? { url: s.url } : {}),
          ...(l?.problem && !s ? { problem: l.problem } : {}),
        },
      ],
    };
  }

  /**
   * The founder of the server is who has owned its first organization the longest. Not any owner:
   * whoever connects a repository owns an organization of their own.
   */
  private allowed(p: Principal): Computer['allowed'] {
    if (this.o.signInForAll) return 'yes';
    const founder = this.ctx.db.get<{ id: string }>(
      `SELECT developer_id AS id FROM workspace_members WHERE role = 'owner' AND workspace_id =
         (SELECT id FROM workspaces ORDER BY created_at, rowid LIMIT 1)
       ORDER BY created_at, rowid LIMIT 1`,
    );
    return founder?.id === p.developerId ? 'only_me' : 'no';
  }

  private hasWork = (row: Row) => this.hasRun(row) || this.hasPush(row);

  /** The runs a worker would be given now, as `claimRun` sees it. */
  private hasRun = (row: Row) =>
    !!row.agent_id &&
    !!this.ctx.db.get(
      `SELECT 1 AS x FROM runs WHERE agent_id = ?1 AND (
         (status = 'queued' AND run_at <= ?2) OR (status = 'running' AND lease_expires_at < ?2) OR
         (status = 'paused' AND json_extract(doc, '$.pause.kind') IN ('usage_limit', 'rate_limit')
           AND json_extract(doc, '$.pause.until') <= ?2)) LIMIT 1`,
      row.agent_id,
      iso(this.ctx),
    );

  /** Changes that only this computer has, on their way to GitHub. */
  private hasPush = (row: Row) =>
    !!row.agent_id &&
    !!this.ctx.db.get(
      "SELECT 1 AS x FROM run_pushes WHERE agent_id = ? AND state = 'waiting' LIMIT 1",
      row.agent_id,
    );

  private isAtWork = (row: Row) =>
    this.runs(row, "status = 'running' AND lease_expires_at >= ?", iso(this.ctx)).length > 0;

  private chatOf(row: Row): string | null {
    const id = this.runs(row, "status = 'running'")[0]?.chatId;
    return id
      ? (doc<Chat>(this.ctx.db.get('SELECT doc FROM chats WHERE id = ?', id))?.title ?? null)
      : null;
  }

  private runs = (row: Row, where: string, ...params: string[]) =>
    row.agent_id
      ? docs<Run>(
          this.ctx.db.all(
            `SELECT doc FROM runs WHERE agent_id = ? AND ${where}`,
            row.agent_id,
            ...params,
          ),
        )
      : [];

  // --- small things

  private human(p: Principal): void {
    if (p.kind !== 'human') throw forbidden('only a person has a computer');
  }

  private rows = (where: string, ...params: string[]): Row[] =>
    this.ctx.db
      .all<Omit<Row, 'folder'>>(
        `SELECT * FROM computers WHERE ${where} ORDER BY created_at, rowid`,
        ...params,
      )
      .map((r) => ({ ...r, folder: join(this.o.folder, String(r.uid)) }));
  private row = (id: string): Row | undefined => this.rows('id = ?', id)[0];
  private rowOf = (p: Principal): Row | undefined =>
    this.rows('workspace_id = ? AND developer_id = ?', p.workspaceId, p.developerId)[0];
  private rowOfAgent = (agentId: string): Row | undefined =>
    this.rows('agent_id = ? AND removed_at IS NULL', agentId)[0];

  private newRow(p: Principal): Row {
    const { db } = this.ctx;
    return db.tx(() => {
      const taken = new Set(db.all<{ uid: number }>('SELECT uid FROM computers').map((r) => r.uid));
      let uid = UIDS.from;
      while (taken.has(uid)) uid++;
      if (uid > UIDS.to) throw new AppError('conflict', 'This server has no room for more.', 409);
      db.run(
        'INSERT INTO computers (id, workspace_id, developer_id, uid, created_at) VALUES (?, ?, ?, ?, ?)',
        newId('computer'),
        p.workspaceId,
        p.developerId,
        uid,
        iso(this.ctx),
      );
      return this.rowOf(p)!;
    });
  }

  /** Its person, as a caller. Undefined once they are no longer in the organization. */
  private principal(row: Row): Principal | undefined {
    const m = this.ctx.db.get<{ role: Principal['role'] }>(
      'SELECT role FROM workspace_members WHERE workspace_id = ? AND developer_id = ?',
      row.workspace_id,
      row.developer_id,
    );
    return (
      m && {
        kind: 'human',
        credentialId: '',
        workspaceId: row.workspace_id,
        developerId: row.developer_id,
        role: m.role,
        agentId: null,
        projectScope: null,
      }
    );
  }

  private of(row: Row): Live {
    let l = this.live.get(row.id);
    if (!l) {
      l = {
        up: false,
        since: 0,
        contact: false,
        failed: false,
        lastWork: this.now(),
        queue: Promise.resolve(),
      };
      this.live.set(row.id, l);
    }
    return l;
  }

  private now = () => this.ctx.now().getTime();

  private next(row: Row, step: () => Promise<void>): Promise<void> {
    const l = this.of(row);
    const mine = l.queue.then(() => (this.closed ? undefined : step()));
    l.queue = mine.catch(() => {});
    return mine;
  }

  private async look(): Promise<void> {
    this.usable = await this.o.provider.available();
  }

  /** Waits until the computer has spoken, or has not. */
  private async until(row: Row, s: SignIn): Promise<void> {
    const l = this.of(row);
    while (!l.contact && !s.over && !this.closed) {
      if (this.hasFailed(row)) throw new Error('the computer did not start');
      await this.pause();
    }
  }
  private pause = () => new Promise<void>((done) => this.after(100, done));

  private after(ms: number, then: () => void) {
    const t = setTimeout(() => {
      this.timers.delete(t);
      if (!this.closed) then();
    }, ms);
    t.unref();
    this.timers.add(t);
    return t;
  }
  private later = (then: () => void) => void this.after(0, then);

  /** Whoever looks at it, or at a chat that waits for it, sees that it changed. */
  private changed(row?: Row): void {
    if (this.closed) return;
    const waiting = row ? this.runs(row, "status = 'queued'") : [];
    for (const r of waiting) this.ctx.emit('run.updated', r.projectId, r.id);
    if (!waiting.length) this.ctx.emit('session.updated', null, null);
  }

  private warn(row: Row, what: string, e: unknown): void {
    if (!this.closed) console.warn(`[ycs] computer ${row.id}: ${what}: ${(e as Error).message}`);
  }
}

const nameFor = (row: Pick<Row, 'id'>) => `computer:${row.id}`;
