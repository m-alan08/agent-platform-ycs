import type { ComputerSignIn, ComputerState } from '@ycs/protocol';

/** Why a sign-in ended, in one sentence. */
export const signInProblem = (p: ComputerSignIn['problem']): string | null =>
  p === 'code'
    ? 'That code did not work.'
    : p === 'expired'
      ? 'The sign-in took too long.'
      : p === 'plan'
        ? 'This account needs a paid Claude plan.'
        : p === 'failed'
          ? 'That did not work.'
          : null;

/** What a teammate's computer does, for the founder. */
export const computerNote = (state: ComputerState, chat: string | null): string =>
  chat
    ? `Answers in “${chat}”`
    : { none: '', starting: 'Starting', awake: 'Awake', asleep: 'Asleep', failed: 'Did not start' }[
        state
      ];
