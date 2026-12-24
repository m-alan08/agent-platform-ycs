/**
 * Cloud computers (protocol 1.16.0, additive): each person's own small computer, on which their own
 * Claude Code runs under their own login. Only on a shared server that is set up for it.
 */
import { z } from 'zod';
import { AgentId, DeveloperId } from './common';

export const ComputerState = z.enum(['none', 'starting', 'awake', 'asleep', 'failed']);
export type ComputerState = z.infer<typeof ComputerState>;

export const ComputerSignIn = z.object({
  provider: z.literal('claude-code'),
  state: z.enum([
    'none',
    /** The computer starts, or the provider's program does. */
    'preparing',
    /** `url` is the provider's own page. The code it shows is wanted. */
    'open',
    'checking',
    'done',
  ]),
  url: z.string().optional(),
  /** Why the last try ended. */
  problem: z
    .enum([
      /** The provider did not take the code. */
      'code',
      /** Nobody finished it within 10 minutes. */
      'expired',
      /** The account has no plan that includes Claude Code. */
      'plan',
      'failed',
    ])
    .optional(),
});
export type ComputerSignIn = z.infer<typeof ComputerSignIn>;

export const Computer = z.object({
  /** False: this server has no computers, and AIs run on people's own. */
  available: z.boolean(),
  /** `only_me`: the server's founder may, for themselves, while the sign-in is off for everybody. */
  allowed: z.enum(['yes', 'only_me', 'no']),
  state: ComputerState,
  signIns: z.array(ComputerSignIn),
});
export type Computer = z.infer<typeof Computer>;

export const SignInOnComputerRequest = z.object({
  /** Required where `allowed` is `only_me`: they turn it on for themselves. */
  onlyMe: z.boolean().default(false),
});
export type SignInOnComputerRequest = z.input<typeof SignInOnComputerRequest>;

/** What the provider's page showed. Passed on to the provider's program; never kept or logged. */
export const SignInCodeRequest = z.object({
  code: z
    .string()
    .trim()
    .regex(/^[\x21-\x7e]{1,2000}$/, 'That is not a code.'),
});
export type SignInCodeRequest = z.input<typeof SignInCodeRequest>;

/** The computer itself, once, with the code it was given when it was made. */
export const JoinComputerRequest = z.object({ code: z.string().min(20).max(200) });
export type JoinComputerRequest = z.input<typeof JoinComputerRequest>;
export const JoinComputerResponse = z.object({ token: z.string(), agentId: AgentId });
export type JoinComputerResponse = z.infer<typeof JoinComputerResponse>;

/** For the founder: that it is there and what it does, nothing about its login. */
export const TeamComputer = z.object({
  developerId: DeveloperId,
  state: ComputerState,
  /** The title of the chat it answers in now. */
  chat: z.string().nullable(),
});
export type TeamComputer = z.infer<typeof TeamComputer>;

export const COMPUTER_ROUTES = {
  get: 'GET /computer',
  signIn: 'POST /computer/sign-in',
  code: 'POST /computer/sign-in/code',
  wake: 'POST /computer/wake',
  /** 409 with `details.chats` while some have changes that are only there; `anyway=1` removes it. */
  remove: 'DELETE /computer?anyway=',
  join: 'POST /computer/join',
  team: 'GET /computers',
} as const;
