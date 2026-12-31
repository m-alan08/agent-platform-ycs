/**
 * (1.18.0) What the Agentycs app gives the pages of the server that it shows, as `window.agentycs`.
 * It names no program, no address and no file, and it cannot agree for the person: whatever the page
 * becomes, it can start a sign-in or end one, and the app's own dialogs ask the rest. Types only: an
 * older app may lack what is newer.
 */
import type { OwnAiRequest } from './connect';
import type { EarlierChat } from './followed';

export type ConnectProblem =
  /** The provider did not take the code. */
  | 'code'
  /** Nobody finished it in time. */
  | 'expired'
  /** The account has no plan that includes the program. */
  | 'plan'
  | 'install'
  | 'network'
  | 'failed';

export type ConnectState =
  | {
      state: 'off' | 'installing' | 'agreeing' | 'opening' | 'checking' | 'connected';
      problem?: ConnectProblem;
    }
  | {
      state: 'waiting';
      /** The provider's own page. */
      url: string;
      /** What it shows is wanted here. `perhaps`: only when the page does not come back by itself. */
      wantsCode: 'yes' | 'perhaps' | 'no';
      /** What the person compares with, or enters, on that page. */
      showsCode?: string;
    };

export type AppAi = OwnAiRequest['ai'];
export type AppAis = Partial<Record<AppAi, ConnectState>>;

/** Whether the chats of the AI's own app are shown. `odd`: a newer version of it is not understood. */
export type AppFollows = Partial<Record<AppAi, 'on' | 'off' | 'odd'>>;

/** (1.22.0) Why dictation ended. `stopped`: as wanted. */
export type DictationEnd =
  | 'stopped'
  /** Nothing was heard for a minute, or it went on for ten. */
  | 'silent'
  | 'long'
  /** The person said no to macOS. */
  | 'refused'
  | 'no-microphone'
  /** It was there, and is gone. */
  | 'lost'
  /** The language is not on this computer yet, and could not be loaded. */
  | 'no-language'
  | 'failed';

/** What was heard so far, always all of it: `done` stands, `now` may still change. Never any sound. */
export type Dictation =
  | { is: 'loading' }
  | { is: 'listening' }
  | { is: 'level'; level: number }
  | { is: 'text'; done: string; now: string }
  | { is: 'end'; why: DictationEnd };

export interface DictationLanguages {
  /** Of what is chosen, or the computer's own. */
  language: string;
  languages: string[];
}

/** (1.28.0) A newer version of the app. `loading`: from 0 to 1, while it is being put in place. */
export interface AppUpdate {
  version: string;
  loading: number | null;
}

export interface AppBridge {
  version: string;
  ais: () => Promise<AppAis>;
  connect: (ai: AppAi, again?: boolean) => Promise<void>;
  /** False: nothing waits for it, or it cannot be one. */
  code: (ai: AppAi, code: string) => Promise<boolean>;
  cancel: (ai: AppAi) => Promise<void>;
  disconnect: (ai: AppAi) => Promise<void>;
  /** In the person's browser. `url` is the server's own page for it. */
  signIn: (url: string, back?: string) => Promise<void>;
  /** For when the browser did not come back by itself. */
  signInCode: (code: string) => Promise<boolean>;
  /** The AIs of this computer stop before the session ends. */
  signOut: () => Promise<void>;
  startsAtLogin: (on?: boolean) => Promise<boolean>;
  /** (1.19.0) The chats of the AIs' own apps. Turning it on is asked by the app itself. */
  follows?: () => Promise<AppFollows>;
  follow?: (ai: AppAi, on: boolean) => Promise<AppFollows>;
  /** Those from before, once it is on. */
  earlier?: (ai: AppAi) => Promise<EarlierChat[]>;
  /** False: the person said no to the app. */
  bringIn?: (ai: AppAi, ids: string[]) => Promise<boolean>;
  /** In the AI's own app. `copied`: a command for a terminal, since it has no window. */
  openIn?: (ai: AppAi, session: string) => Promise<'opened' | 'copied' | 'missing'>;
  /** (1.22.0) Null: this computer cannot do it. */
  dictates?: () => Promise<DictationLanguages | null>;
  dictationLanguage?: (language: string) => Promise<void>;
  /** From the microphone into words, on this computer. `names`: of the work, which it could not know. */
  dictate?: (names: string[]) => Promise<void>;
  /** `drop`: nothing more comes of it. */
  dictated?: (how: 'stop' | 'drop') => Promise<void>;
  /** Where the person allows the microphone. */
  microphoneSettings?: () => Promise<void>;
  /** (1.22.0) So many wait for the person: the number on the app's sign. */
  waiting?: (n: number) => Promise<void>;
  /** (1.22.0) The window in front, after a click on a notice. */
  front?: () => Promise<void>;
  /** (1.28.0) Null: this is the newest one, as far as the app knows. */
  update?: () => Promise<AppUpdate | null>;
  /** Puts it in place. The app ends and opens again, or shows where to load it from. */
  updateNow?: () => Promise<void>;
  onUpdate?: (f: (u: AppUpdate | null) => void) => () => void;
  onDictation?: (f: (d: Dictation) => void) => () => void;
  onChange: (f: (ais: AppAis) => void) => () => void;
}
