/** (1.19.0) What a worker asks of an AI's own program that answers with its person's setup. */
import type { AgentSetup } from '@ycs/protocol';
import type { UsageReading } from '../usage';
import type { PartBook } from './book';

/** Of the settings that a repository brings for Claude Code. */
export interface ProjectRules {
  allow: string[];
  additionalDirectories: string[];
}

export interface OwnInput {
  chatId: string;
  /** For the session that is there. */
  prompt: string;
  /** For a new one, which knows nothing of the chat. */
  whole: string;
  session?: string;
  /** Its own app may have that session open: it goes on in a copy of it, or in a new one. */
  beside?: boolean;
  /** The person's own folder. What they decided about it in the program holds. */
  theirs?: boolean;
  /** The working folder is as this session left it. A program that waits there may go on. */
  stays: boolean;
  workdir: string;
  /** Folders beside it that it may read without asking. */
  readDirs: string[];
  /** What the person and the team tell every AI, for its system prompt. */
  about: string;
  model?: string;
  effort?: string;
  mode?: string;
  /** Modes that ask nothing any more are allowed, by the person, on this computer. */
  unasked: boolean;
  /** They said no to such modes on this computer. */
  refused?: boolean;
  /** It is told words of somebody else's AI: then nothing runs unasked, whatever was allowed. */
  others?: boolean;
  /** The person trusts what this repository brings, such as its connectors. */
  trusted: boolean;
  /** What this repository allows and its person trusts, as it was when they said so. */
  rules?: ProjectRules;
  /** Somebody else's words are in it: only what its person allowed for everything holds. */
  others?: boolean;
  tools: { url: string; key: string };
  /** What lies here in the end, the person gets with the answer. */
  out?: string;
  /** A folder that nobody else reads, for what the program is started with. */
  scratch: string;
  book: PartBook;
  /** The person wants another mode from now on. */
  onMode: (f: (mode: string) => void) => void;
  /** (1.22.0) The person wrote this during the answer. `read`: the program has it now. */
  onSay?: (f: (text: string, read: () => void) => void) => void;
  signal: AbortSignal;
  onSession: (id: string) => void;
  onUsage: (u: UsageReading) => void;
  onModel: (m: string) => void;
  onSetup: (s: AgentSetup) => void;
}

export interface OwnProgram {
  /** Its modes and commands, without using any of the plan. Null: not known now. `own: false`: signed out. */
  setup(signal: AbortSignal): Promise<AgentSetup | null>;
  /** Resolves when the answer is there. Throws an `ExecutorError` when there is none. */
  answer(input: OwnInput): Promise<{ provider: string; session?: string }>;
  /** (1.22.0) It can be told more during an answer. */
  takesMore?: boolean;
  /** Its person's settings say in which mode it starts: one that asks nothing is agreed to as well. */
  startsAsSet?: boolean;
  close(): Promise<void>;
}

/** So long a person may take to answer a question. */
export const OWN_TIMEOUT_MS = 24 * 3_600_000;
/** After "stop", before it is ended. */
export const STOP_MS = 5_000;

/** A hook of the person's own ended it: one line that says why. */
export const hookStopped = (what: 'message' | 'answer', why = '') =>
  `A hook stopped this ${what}${why.trim() ? `: ${why.replace(/\s+/g, ' ').trim().slice(0, 1_000)}` : ''}`;
