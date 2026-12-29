/**
 * The person's AIs on this computer: a worker for each, in each of their organizations. Knows nothing
 * of windows, so that it is tested without one.
 */
import { execFile } from 'node:child_process';
import { homedir } from 'node:os';
import {
  ACP_KINDS,
  CONSENT_STATEMENT,
  type OwnQuestion,
  agreedTo,
  bringIn,
  findProgram,
  folderOf,
  forgetRight,
  forgetAgreed,
  hasConsent,
  recordAgreed,
  recordConsent,
} from '@ycs/client/runtime';
import type { AppAi, AppAis, AppFollows, ConnectState, EarlierChat } from '@ycs/protocol';
import { type ConnectHost, Connector } from '@ycs/client/connect';
import type { YcsClient } from '@ycs/client';
import { keepRunning } from '../../../packages/client/src/start';
import {
  ASKS,
  AT_WORK,
  AiFiles,
  type AppAiFile,
  EARLIER,
  IDLE,
  KEY_ENDED,
  NOT_ODD,
  ODD,
  UP,
  computerId,
  keepStateIn,
} from './places';

export const AIS: AppAi[] = ['claude', 'codex', 'gemini', 'grok'];
export const nameOf = (ai: AppAi) =>
  ai === 'claude' ? 'Claude' : ai === 'codex' ? 'ChatGPT' : ACP_KINDS[ai].name;

/** What `ycs runtime consent` shows, without the commands. */
const consentText = (ai: AppAi) =>
  CONSENT_STATEMENT[ai].replace(/ (\(`ycs worker[^)]*\)|with `ycs run policy`)/g, '');

/** Names out of a repository, in a question of ours: nothing in them passes for our own words. */
const plain = (s: string) => s.replace(/[^\w./@ -]/g, '?').slice(0, 80);

function ownText(
  ai: AppAi,
  q: OwnQuestion,
): { title: string; text: string; yes: string; no?: string } {
  const name = nameOf(ai);
  if (q.right === 'setup')
    return {
      title: `Use your own ${name} setup here?`,
      text: `${name} answers with your settings, skills and connectors, and asks you in the chat before it changes or runs something. Your team can read its answers.`,
      yes: 'Use mine',
    };
  if (q.right === 'unasked')
    return {
      title: `May ${name} work without asking?`,
      text: 'In this mode it changes files and runs commands on this computer without asking you first.',
      yes: 'Allow',
    };
  if (q.right === 'folder')
    return {
      title: 'Go on in your own folder?',
      text: `This chat began in ${name}, in ${plain((q.folder ?? '').replace(homedir(), '~'))}. There, ${name} works on your files as they are. In a copy it does not touch them.`,
      yes: 'My folder',
      no: 'A copy',
    };
  const files = (q.files ?? []).map(plain);
  const more = files.length > 5 ? ` and ${files.length - 5} more` : '';
  return {
    title: `Trust ${plain(q.repository ?? 'this repository')}?`,
    text: `It brings files that can run programs on this computer: ${files.slice(0, 5).join(', ')}${more}.`,
    yes: 'Trust',
  };
}

/** So often in a row at once, and it is said that it does not start. It is still tried. */
const TOO_OFTEN = 3;

export interface AisOptions {
  apiUrl: string;
  /** As the person who is signed in to the window. */
  client: Pick<YcsClient, 'me' | 'addOwnAi' | 'removeOwnAi'>;
  /** Keys and what the person agreed to. */
  state: string;
  /** Copies of repositories, and what is worked on. */
  work: string;
  node: string;
  worker: string;
  computer: string;
  open: (url: string) => void;
  /** For the person to paste. */
  copy: (text: string) => void;
  /** The app's own question, never the page's. */
  ask: (q: {
    title: string;
    text: string;
    more?: string;
    yes: string;
    no?: string;
  }) => Promise<boolean>;
  changed: (ais: AppAis) => void;
  /** Something answers now, or nothing any more. */
  atWork?: (some: boolean) => void;
  log: (line: string) => void;
  connector?: ConstructorParameters<typeof Connector>[1];
}

interface Running {
  file: AppAiFile;
  stop: AbortController;
  over: Promise<void>;
  busy: boolean;
  failing: boolean;
  /** Its AI's own app keeps chats in a way that is not known here. */
  odd: boolean;
}

export class Ais {
  private files: AiFiles;
  private running = new Map<string, Running>();
  private connector: Connector;
  private workspace: string | null = null;
  private person: string | null = null;
  /** What changes the keys here happens one after the other. */
  private last: Promise<unknown> = Promise.resolve();
  /** Raised by a sign-out: what was begun before it is not finished. */
  private round = 0;
  private closed = false;

  constructor(private o: AisOptions) {
    keepStateIn(o.state);
    this.files = new AiFiles(o.state);
    const host: ConnectHost = {
      open: o.open,
      mayInstall: (ai, installer) =>
        o.ask({
          title: `Install ${nameOf(ai)}?`,
          text: `Its maker's own installer comes from ${new URL(installer).hostname}.`,
          yes: 'Install',
        }),
      agree: (ai) => this.agree(ai),
      registered: (ai) => !!this.fileOf(ai),
      register: (ai) => this.inTurn(() => this.register(ai)),
      unregister: (ai) =>
        this.inTurn(async () => {
          for (const f of this.files.all(o.apiUrl).filter((x) => x.ai === ai)) await this.end(f);
          forgetAgreed(ai);
        }),
      changed: () => void this.say(),
    };
    this.connector = new Connector(host, o.connector);
  }

  private async agree(ai: AppAi, why = ''): Promise<boolean> {
    const yes = await this.o.ask({
      title: `May ${nameOf(ai)} answer here?`,
      text: `${why}It uses your account and your plan on this computer. It works only in its own folders.`,
      more: consentText(ai),
      yes: 'Allow',
    });
    if (yes) recordConsent(ai);
    return yes;
  }

  /** A newer version may do more than its person agreed to. Without a question they only see that nobody answers. */
  private async agreeAgain(ai: AppAi): Promise<void> {
    // Not `fileOf`: the organization is not known yet when the app starts.
    const mine = () => this.files.all(this.o.apiUrl).filter((f) => f.ai === ai);
    if (this.closed || hasConsent(ai) || !mine().length) return;
    if (!(await this.agree(ai, 'It needs your yes again. '))) return;
    if (this.closed) return;
    for (const f of mine()) this.run(f);
    await this.say();
  }

  /** One at a time, and once for all organizations. */
  private questions = new Map<string, Promise<void>>();
  private asking: Promise<unknown> = Promise.resolve();
  private decide(ai: AppAi, q: OwnQuestion): void {
    const key = `${ai} ${q.right}`;
    if (this.questions.has(key)) return;
    const one = this.asking
      .then(async () => {
        if (this.closed || !hasConsent(ai) || agreedTo(ai, q.right) !== undefined) return;
        const yes = await this.o.ask({ no: 'No', ...ownText(ai, q) });
        if (!this.closed && hasConsent(ai)) recordAgreed(ai, q.right, yes);
      })
      .catch((e: Error) => this.o.log(`not asked (${e.message})`))
      .finally(() => this.questions.delete(key));
    this.questions.set(key, one);
    this.asking = one;
  }

  /** Those that were connected before go on, whether or not somebody opens the window. */
  start(): void {
    const all = this.files.all(this.o.apiUrl);
    for (const f of all) if (hasConsent(f.ai)) this.run(f);
    for (const ai of new Set(all.map((f) => f.ai)))
      if (!hasConsent(ai))
        this.asking = this.asking
          .then(() => this.agreeAgain(ai))
          .catch((e: Error) => this.o.log(`not asked (${e.message})`));
  }

  private inTurn<T>(what: () => Promise<T>): Promise<T> {
    const mine = this.last.then(what);
    this.last = mine.catch(() => {});
    return mine;
  }

  private fileOf = (ai: AppAi) =>
    this.files
      .all(this.o.apiUrl)
      .find(
        (f) => f.ai === ai && f.workspaceId === this.workspace && f.developerId === this.person,
      );

  /** Who is signed in to the window, and in which organization. Offline, nothing changes. */
  private async look(): Promise<void> {
    const s = await this.o.client.me().catch(() => null);
    if (!s) return;
    this.workspace = s.workspace?.id ?? null;
    this.person = s.developer?.id ?? null;
    // Somebody else signed in without a sign-out before: the AIs of the other one stop here.
    if (this.person)
      for (const f of this.files.all(this.o.apiUrl))
        if (f.developerId !== this.person) {
          await this.stop(this.files.file(f));
          this.files.remove(f);
        }
  }

  private async register(ai: AppAi): Promise<void> {
    const { round } = this;
    await this.look();
    if (!this.person) throw new Error('nobody is signed in');
    const key = await this.o.client.addOwnAi({
      ai,
      computer: { id: computerId(this.o.state), name: this.o.computer.slice(0, 64) || 'Computer' },
    });
    const file: AppAiFile = { ...key, ai, apiUrl: this.o.apiUrl, developerId: this.person };
    if (round !== this.round) return this.end(file);
    this.workspace = key.workspaceId;
    await this.stop(this.files.file(file));
    this.files.save(file);
    this.run(file);
  }

  /** Its key ends too. Offline, that waits: without its file nothing here uses it any more. */
  private async end(f: AppAiFile): Promise<void> {
    await this.stop(this.files.file(f));
    this.files.remove(f);
    await this.o.client
      .removeOwnAi(f.agentId)
      .catch((e: Error) => this.o.log(`${nameOf(f.ai)} is still in the list (${e.message})`));
  }

  private async stop(file: string): Promise<void> {
    const r = this.running.get(file);
    this.running.delete(file);
    r?.stop.abort();
    await r?.over;
  }

  private run(f: AppAiFile): void {
    const file = this.files.file(f);
    if (this.closed || this.running.has(file)) return;
    const name = nameOf(f.ai);
    const stop = new AbortController();
    const r: Running = {
      file: f,
      stop,
      busy: false,
      failing: false,
      odd: false,
      over: Promise.resolve(),
    };
    this.running.set(file, r);
    const busy = (now: boolean) => {
      r.busy = now;
      this.o.atWork?.(this.answering().length > 0);
    };
    r.over = keepRunning(
      [
        {
          name,
          node: this.o.node,
          args: [this.o.worker, file, this.o.state, this.o.work],
          cwd: this.o.state,
          onLine: (l) => {
            if (l.startsWith(ASKS))
              return this.decide(f.ai, JSON.parse(l.slice(ASKS.length)) as OwnQuestion);
            if (l === AT_WORK || l === IDLE) busy(l === AT_WORK);
            else if (l === ODD || l === NOT_ODD) {
              r.odd = l === ODD;
              return void this.say();
            } else if (l !== UP) return this.o.log(`${name}: ${l}`);
            if (!r.failing) return;
            r.failing = false;
            void this.say();
          },
          again: (code, quick) => {
            busy(false);
            // Its person left the organization, or connected it anew elsewhere.
            if (code === KEY_ENDED) {
              this.running.delete(file);
              this.files.remove(f);
            }
            r.failing = quick >= TOO_OFTEN;
            void this.say();
            return code !== KEY_ENDED;
          },
        },
      ],
      { signal: stop.signal, log: this.o.log },
    );
  }

  answering = () => [...this.running.values()].filter((r) => r.busy).map((r) => nameOf(r.file.ai));

  async list(): Promise<AppAis> {
    await this.inTurn(async () => {
      await this.look();
      const has = (ai: AppAi) => this.files.all(this.o.apiUrl).some((f) => f.ai === ai);
      // Their other organizations have it already: here nothing is left to ask.
      if (this.workspace)
        for (const ai of AIS)
          if (hasConsent(ai) && !this.fileOf(ai) && has(ai))
            await this.register(ai).catch((e: Error) => this.o.log(e.message));
    });
    return this.now();
  }

  private async now(): Promise<AppAis> {
    const one = async (ai: AppAi): Promise<ConnectState> => {
      const s = await this.connector.look(ai);
      const f = s.state === 'connected' && this.fileOf(ai);
      return f && this.running.get(this.files.file(f))?.failing
        ? { state: 'off', problem: 'failed' }
        : s;
    };
    return Object.fromEntries(await Promise.all(AIS.map(async (ai) => [ai, await one(ai)])));
  }
  private say = async () => {
    if (!this.closed) this.o.changed(await this.now());
  };

  // --- the chats of their own apps

  follows(): AppFollows {
    const odd = (ai: AppAi) => {
      const f = this.fileOf(ai);
      return !!f && !!this.running.get(this.files.file(f))?.odd;
    };
    return Object.fromEntries(
      AIS.filter((ai) => hasConsent(ai) && this.fileOf(ai)).map((ai) => [
        ai,
        agreedTo(ai, 'follow') ? (odd(ai) ? 'odd' : 'on') : 'off',
      ]),
    );
  }

  async follow(ai: AppAi, on: boolean): Promise<AppFollows> {
    if (hasConsent(ai) && this.fileOf(ai) && on !== !!agreedTo(ai, 'follow')) {
      const name = nameOf(ai);
      const yes =
        on &&
        (await this.o.ask({
          title: `Show your ${name} chats here?`,
          text: `What you write in ${name} on this computer, in folders of connected repositories, appears in Agentycs with its answers. Your team can read it. Earlier chats and all other folders stay private.`,
          yes: 'Show',
        }));
      if (hasConsent(ai) && (yes || !on)) {
        recordAgreed(ai, 'follow', yes);
        // Where such a chat goes on is asked anew.
        forgetRight(ai, 'folder');
      }
    }
    return this.follows();
  }

  /** What the page was given: it can ask for nothing else. */
  private listed = new Map<AppAi, Map<string, EarlierChat>>();
  async earlier(ai: AppAi): Promise<EarlierChat[]> {
    const f = this.fileOf(ai);
    if (!f || !hasConsent(ai) || !agreedTo(ai, 'follow')) return [];
    const args = [this.o.worker, this.files.file(f), this.o.state, this.o.work, 'earlier'];
    const said = await new Promise<string>((done, fail) => {
      const p = execFile(
        this.o.node,
        args,
        { cwd: this.o.state, timeout: 70_000, maxBuffer: 16 * 1024 * 1024 },
        (e, out) =>
          e ? fail(new Error(`${nameOf(ai)}: the chats could not be listed`)) : done(out),
      );
      p.once('error', () => {});
    });
    const line = said.split('\n').find((l) => l.startsWith(EARLIER));
    const all = line ? (JSON.parse(line.slice(EARLIER.length)) as EarlierChat[]) : [];
    this.listed.set(ai, new Map(all.map((c) => [c.id, c])));
    return all;
  }

  async bringIn(ai: AppAi, ids: string[]): Promise<boolean> {
    const f = this.fileOf(ai);
    const picked = [...new Set(ids)].flatMap((id) => this.listed.get(ai)?.get(id) ?? []);
    if (!f || !picked.length || !agreedTo(ai, 'follow')) return false;
    const names = picked.slice(0, 5).map((c) => `“${c.title.slice(0, 60)}”`);
    const more = picked.length > 5 ? ` and ${picked.length - 5} more` : '';
    const yes = await this.o.ask({
      title: picked.length === 1 ? 'Bring in this chat?' : `Bring in ${picked.length} chats?`,
      text: `${names.join(', ')}${more}. Your team can read all that is in ${picked.length === 1 ? 'it' : 'them'}.`,
      yes: 'Bring in',
    });
    if (yes && agreedTo(ai, 'follow')) {
      bringIn(
        ai,
        f.agentId,
        picked.map((c) => c.id),
      );
      this.listed.delete(ai);
    }
    return yes;
  }

  /** Only chats that were shown or answered on this computer: their folder is known from there. */
  async openIn(ai: AppAi, session: string): Promise<'opened' | 'copied' | 'missing'> {
    if (!/^[\w-]{8,100}$/.test(session)) return 'missing';
    const at = folderOf(ai, session);
    if (!at) return 'missing';
    if (ai === 'codex') {
      this.o.open(`codex://threads/${session}`);
      return 'opened';
    }
    if (ai === 'claude')
      return new Promise((done) =>
        execFile(
          findProgram('claude') ?? 'claude',
          ['--desktop', '--resume', session],
          { cwd: at, timeout: 20_000 },
          (e) => done(e ? 'missing' : 'opened'),
        ).once('error', () => {}),
      );
    const quoted = `'${at.replaceAll("'", `'\\''`)}'`;
    this.o.copy(
      `cd ${quoted} && ${ai === 'gemini' ? 'agy --conversation' : 'grok --resume'} ${session}`,
    );
    return 'copied';
  }

  async connect(ai: AppAi, again: boolean): Promise<ConnectState> {
    const s = await this.connector.connect(ai, { again });
    // It may have its key already, and only have waited for the person's yes. That yes stays, also when
    // they stopped what came after it.
    if ([s, await this.connector.look(ai)].some((x) => x.state === 'connected') && hasConsent(ai))
      for (const f of this.files.all(this.o.apiUrl)) if (f.ai === ai) this.run(f);
    return s;
  }
  code = (ai: AppAi, code: string) => this.connector.code(ai, code);
  cancel = (ai: AppAi) => this.connector.cancel(ai);
  disconnect = (ai: AppAi) => this.connector.disconnect(ai);

  /** Of every organization: this computer is no longer theirs. The makers' sign-ins stay. */
  async signOut(): Promise<void> {
    this.round++;
    await this.connector.close();
    await this.inTurn(async () => {
      await Promise.all(this.files.all(this.o.apiUrl).map((f) => this.end(f)));
      this.workspace = this.person = null;
    });
  }

  async close(): Promise<void> {
    this.closed = true;
    await this.connector.close();
    await Promise.all([...this.running.keys()].map((f) => this.stop(f)));
  }
}
