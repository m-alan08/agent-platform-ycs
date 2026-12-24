/**
 * (1.16.0) What the server needs of whatever runs people's cloud computers. Docker on this machine is
 * the first; a cloud host is one more file.
 */

/** One person's computer, as far as its host has to know. */
export interface ComputerRef {
  id: string;
  /** Its own system user. */
  uid: number;
  /** A folder of the server that only this computer sees: its ways out, and its one-time code. */
  folder: string;
}

/** The provider's own sign-in program, running in the computer. */
export interface SignInProgram {
  /** Everything it has said so far, each time it says more. */
  onText(listener: (all: string) => void): void;
  /** Gives it one line. */
  answer(line: string): void;
  ended: Promise<void>;
  stop(): void;
}

export interface ComputerProvider {
  /** Can this server have computers at all? Asked now and then, so it must be quick. */
  available(): Promise<boolean>;
  /** Its disk. Nothing runs yet. */
  create(c: ComputerRef): Promise<void>;
  wake(c: ComputerRef): Promise<void>;
  /** Stops what runs. The disk stays. */
  sleep(c: ComputerRef): Promise<void>;
  /** The computer and everything on it. */
  remove(c: ComputerRef): Promise<void>;
  status(c: ComputerRef): Promise<'none' | 'awake' | 'asleep'>;
  signIn(c: ComputerRef): SignInProgram;
  /** What the provider's program says about its own login there: never the login itself. */
  account(c: ComputerRef): Promise<{ signedIn: boolean; plan: boolean }>;
}
