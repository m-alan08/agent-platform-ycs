/**
 * Dictation: the app starts its helper (speech/dictate.swift), which has the microphone, and hands on the
 * words. The page never gets any sound, and there is one at a time.
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import type { Dictation, DictationEnd, DictationLanguages } from '@ycs/protocol';
import { TERMS, written } from './words';

/** To write the last words after "stop". */
const LAST_MS = 2_000;
/** To say that it listens. Loading a language takes longer, and says so. */
const START_MS = 8_000;
const MAX_WORDS = 100;
const ENDS: DictationEnd[] = [
  ...(['stopped', 'silent', 'long', 'refused', 'no-microphone', 'lost', 'no-language'] as const),
];

type Line = Record<string, unknown>;

export interface DictatingOptions {
  program: string;
  /** Where the language is kept that the person chose. */
  chosen: string;
  own: () => string;
  mayListen: () => Promise<boolean>;
  say: (d: Dictation) => void;
  log: (line: string) => void;
  startMs?: number;
  lastMs?: number;
}

export class Dictating {
  private now: { p: ChildProcess; end: (why: DictationEnd | null) => void } | undefined;
  /** Each start makes the earlier ones old, also while macOS still asks. */
  private turn = 0;
  private known: Promise<string[]> | undefined;

  constructor(private readonly o: DictatingOptions) {}

  /** Null on a Mac that is too old, or that has no such helper. */
  async languages(): Promise<DictationLanguages | null> {
    if (!existsSync(this.o.program)) return null;
    this.known ??= this.ask();
    const languages = await this.known;
    if (!languages.length) {
      this.known = undefined;
      return null;
    }
    return { language: this.language(), languages };
  }

  private ask(): Promise<string[]> {
    return new Promise((done) => {
      let out = '';
      const p = spawn(this.o.program, ['languages'], { stdio: ['ignore', 'pipe', 'ignore'] });
      const late = setTimeout(() => p.kill('SIGKILL'), 10_000);
      p.stdout.on('data', (d: Buffer) => (out += d.toString()));
      p.once('error', () => done([]));
      p.once('close', () => {
        clearTimeout(late);
        const all = lineOf(out.trim().split('\n').at(-1) ?? '')?.languages;
        done(Array.isArray(all) ? all.filter((x) => typeof x === 'string') : []);
      });
    });
  }

  private language(): string {
    try {
      const { language } = JSON.parse(readFileSync(this.o.chosen, 'utf8')) as Line;
      if (typeof language === 'string' && language) return language;
    } catch {
      // Nothing chosen.
    }
    return this.o.own();
  }

  async choose(language: string): Promise<void> {
    const all = await this.languages();
    if (all?.languages.includes(language))
      writeFileSync(this.o.chosen, JSON.stringify({ language }), { mode: 0o600 });
  }

  async start(names: string[]): Promise<void> {
    this.drop();
    const turn = ++this.turn;
    const mine = (d: Dictation) => void (turn === this.turn && this.o.say(d));
    if (!(await this.o.mayListen().catch(() => false))) return mine({ is: 'end', why: 'refused' });
    if (turn !== this.turn) return;
    const words = names.map((n) => n.slice(0, 60)).filter((n) => n.trim());
    const p = spawn(this.o.program, ['listen', this.language()], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let [done, now, second] = ['', '', ''];
    let over = false;
    let late = setTimeout(() => end('failed'), this.o.startMs ?? START_MS);
    const text = () => mine({ is: 'text', done: written(done, second, words), now });
    /** Null: dropped, so nobody is told. */
    const end = (why: DictationEnd | null) => {
      if (over) return;
      over = true;
      clearTimeout(late);
      if (this.now?.p === p) this.now = undefined;
      p.kill('SIGKILL');
      if (!why) return;
      // What was not settled in time was said all the same.
      if (now) {
        done += now;
        now = '';
        text();
      }
      mine({ is: 'end', why });
    };
    this.now = { p, end };
    const hear = (l: Line) => {
      if (over) return;
      if (l.is === 'loading') {
        clearTimeout(late);
        mine({ is: 'loading' });
      } else if (l.is === 'listening') {
        clearTimeout(late);
        mine({ is: 'listening' });
      } else if (l.is === 'level' && typeof l.level === 'number')
        mine({ is: 'level', level: Math.max(0, Math.min(1, l.level)) });
      else if (l.is === 'text' && typeof l.done === 'string' && typeof l.now === 'string') {
        ({ done, now } = l as { done: string; now: string });
        text();
      } else if (l.is === 'names' && typeof l.done === 'string') {
        second = l.done;
        text();
      } else if (l.is === 'end')
        end(ENDS.includes(l.why as DictationEnd) ? (l.why as DictationEnd) : 'failed');
    };
    let rest = '';
    p.stdout.on('data', (d: Buffer) => {
      const lines = (rest + d.toString()).split('\n');
      rest = lines.pop()!;
      for (const l of lines) {
        const o = lineOf(l);
        if (o) hear(o);
      }
    });
    p.stderr.on('data', (d: Buffer) =>
      this.o.log(`dictation: ${d.toString().slice(0, 300).trim()}`),
    );
    p.stdin.on('error', () => {});
    p.once('error', () => end('failed'));
    p.once('close', () => end('failed'));
    p.stdin.write(`${JSON.stringify({ words: [...words, ...TERMS].slice(0, MAX_WORDS) })}\n`);
    this.stopping = () => {
      clearTimeout(late);
      late = setTimeout(() => end('stopped'), this.o.lastMs ?? LAST_MS);
      p.stdin.write('stop\n');
    };
  }
  private stopping: (() => void) | undefined;

  stop(): void {
    if (this.now) return this.stopping?.();
    // macOS still asks: the answer comes too late.
    this.turn++;
    this.o.say({ is: 'end', why: 'stopped' });
  }

  drop(): void {
    this.turn++;
    this.now?.end(null);
  }
}

function lineOf(line: string): Line | undefined {
  try {
    const o: unknown = JSON.parse(line);
    return o && typeof o === 'object' ? (o as Line) : undefined;
  } catch {
    return undefined;
  }
}
