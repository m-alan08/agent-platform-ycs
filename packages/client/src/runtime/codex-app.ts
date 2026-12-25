/**
 * (1.15.0) An answer in a chat from Codex's app server, the program behind its own apps. Unlike
 * `codex exec` it gives the answer while it is written, and the pictures it draws. It is used only
 * when it can be as closed as `codex exec`: nothing from the person's Codex settings may start in a
 * chat, and the lock around code must be in force. Otherwise the answer comes from `codex exec`.
 * Provider-adapter code: reviewed with the Codex integration owner.
 */
import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, sep } from 'node:path';
import { MAX_FILE_BYTES, detectFile } from '@ycs/protocol';
import { type AskOptions, askCli } from './ask';
import { type ExecuteInput, ExecutorError } from './executor';
import type { AnswerSoFar } from './live';
import type { LineProgram, Send } from './warm';

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === 'object' ? (v as Json) : {});

/** Settings that only say how Codex looks, or that every answer here sets itself. */
const HARMLESS = new Set([
  ...['analytics', 'approval_policy', 'check_for_update_on_startup', 'feedback', 'file_opener'],
  ...['history', 'model', 'model_reasoning_effort', 'model_reasoning_summary', 'model_verbosity'],
  // Switched off below, whatever they say.
  ...['features', 'marketplaces', 'plugins'],
  ...['notice', 'personality', 'projects', 'sandbox_mode', 'tui', 'web_search'],
]);
/** What may add programs or accounts to a chat. */
const OFF = ['hooks', 'plugins', 'apps'];
const CLOSED = OFF.flatMap((f) => ['-c', `features.${f}=false`]);

/**
 * What the person's settings would start. Nothing: `[]`. Something that can be switched off: the
 * flags for that. Null: something else, and then the app server is not used.
 */
export function closing(read: unknown): string[] | null {
  const { layers, config } = obj(read);
  if (!Array.isArray(layers)) return null;
  const features = obj(obj(config).features);
  if (OFF.some((f) => features[f] !== false)) return null;
  const flags: string[] = [];
  for (const l of layers.map(obj)) {
    const { type } = obj(l.name);
    // The repository's own. In force only if the person trusts that folder.
    if (type === 'project' && !l.disabledReason && Object.keys(obj(l.config)).length) return null;
    if (type !== 'user') continue;
    for (const [key, value] of Object.entries(obj(l.config))) {
      if (HARMLESS.has(key)) continue;
      if (key !== 'notify' && key !== 'mcp_servers') return null;
      if (key === 'notify' && (obj(config).notify as unknown[] | null)?.length)
        flags.push('-c', 'notify=[]');
      if (key === 'mcp_servers')
        for (const name of Object.keys(obj(value))) {
          if (!/^[\w-]+$/.test(name)) return null;
          if (obj(obj(obj(config).mcp_servers)[name]).enabled !== false)
            flags.push('-c', `mcp_servers.${name}.enabled=false`);
        }
    }
  }
  return flags;
}

type Call = (method: string, params: object) => void;

/** Starts it, makes sure of the settings, and hands over. Null: it cannot be used. */
async function talk<T>(
  bin: string,
  flags: string[],
  o: AskOptions,
  /** Receives the answers to `call`, and what the program reports by itself (without a result). */
  next: (m: { method?: string; params: Json; result?: Json }, call: Call) => T | null | undefined,
): Promise<T | null> {
  if (o.program) {
    // It was made sure of when it started.
    let id = 0;
    const calls =
      (send: Send): Call =>
      (method, params) =>
        send({ id: `next-${++id}`, method, params });
    let first: T | null | undefined;
    return askCli<T>(
      bin,
      [],
      o,
      (send) => void (first = next({ params: {} }, calls(send))),
      (m, send) => {
        if (first !== undefined) return first;
        if (typeof m.method === 'string') {
          if (m.id !== undefined) {
            send({ id: m.id, error: { code: -32601, message: 'Nobody can answer this here.' } });
            return undefined;
          }
          return next({ method: m.method, params: obj(m.params) }, calls(send));
        }
        // An answer to something else than the last question, or a refusal.
        if (m.id !== `next-${id}`) return undefined;
        return m.result ? next({ params: {}, result: obj(m.result) }, calls(send)) : null;
      },
    );
  }
  let more: string[] = [];
  for (let attempt = 0; attempt < 2; attempt++) {
    let id = 0;
    let asked = '';
    const calls =
      (send: Send): Call =>
      (method, params) => {
        asked = method;
        send({ id: ++id, method, params });
      };
    const r = await askCli<{ value: T | null } | { again: string[] }>(
      bin,
      ['app-server', ...flags, ...CLOSED, ...more],
      o,
      (send) =>
        calls(send)('initialize', {
          clientInfo: { name: 'agentycs', title: null, version: '1' },
          capabilities: null,
        }),
      (m, send) => {
        const call = calls(send);
        if (typeof m.method === 'string') {
          // It wants a person to decide something. Nobody is there, so the answer is no.
          if (m.id !== undefined)
            send({ id: m.id, error: { code: -32601, message: 'Nobody can answer this here.' } });
          else {
            const value = next({ method: m.method, params: obj(m.params) }, call);
            if (value !== undefined) return { value };
          }
          return undefined;
        }
        if (m.id !== id) return undefined;
        if (!m.result) return { value: null };
        if (asked === 'initialize') {
          send({ method: 'initialized' });
          call('config/read', { includeLayers: true, ...(o.cwd ? { cwd: o.cwd } : {}) });
          return undefined;
        }
        if (asked === 'config/read') {
          const needed = closing(m.result);
          if (!needed) return { value: null };
          if (needed.length) return { again: needed };
          asked = '';
          const value = next({ params: {} }, call);
          return value === undefined ? undefined : { value };
        }
        const value = next({ params: {}, result: obj(m.result) }, call);
        return value === undefined ? undefined : { value };
      },
    );
    if (!r) return null;
    if ('value' in r) return r.value;
    more = r.again;
  }
  // Switching it off had no effect.
  return null;
}

/**
 * Whether it can make pictures: only on a ChatGPT plan. With an API key each one would cost extra.
 * Null: it could not say.
 */
export function codexDraws(bin: string, signal: AbortSignal): Promise<boolean | null> {
  return talk<boolean>(bin, [], { signal }, ({ method, result }, call) => {
    if (method) return undefined;
    if (!result) {
      call('account/read', {});
      return undefined;
    }
    return obj(result.account).type === 'chatgpt';
  });
}

/** The picture itself, if it is one. A path counts only in the folder where Codex keeps its own. */
export function pictureOf(item: Json): Uint8Array | null {
  try {
    let bytes: Uint8Array | undefined;
    if (typeof item.result === 'string' && item.result)
      bytes = Buffer.from(item.result.replace(/^data:[^,]*,/, ''), 'base64');
    else if (typeof item.savedPath === 'string') {
      const home = realpathSync(process.env.CODEX_HOME || join(homedir(), '.codex'));
      const path = realpathSync(item.savedPath);
      if (path.startsWith(join(home, 'generated_images') + sep)) bytes = readFileSync(path);
    }
    return bytes && bytes.length <= MAX_FILE_BYTES && detectFile(bytes)?.kind === 'image'
      ? bytes
      : null;
  } catch {
    return null;
  }
}

export interface AppAnswer {
  sessionId: string;
  /** Its last message. Absent when it failed. */
  text?: string;
  error?: { text: string; kind?: string };
}

/** Null: not possible here, or it stopped halfway. Then `codex exec` answers. */
export async function answerFromCodexApp(
  bin: string,
  input: ExecuteInput,
  soFar: AnswerSoFar,
  o: {
    /** The lock around code. Null: Codex's own sandbox, as with `codex exec`. */
    lock: string[] | null;
    flags: string[];
    schema: object;
    model: string | undefined;
    timeoutMs: number;
    env: Record<string, string>;
    /** One that has seen the chat so far, with its thread there; and what to do with it after. */
    program?:
      | { program: LineProgram; sessionId: string; model: string | undefined; prompt: string }
      | undefined;
    keep?:
      | ((program: LineProgram, sessionId: string, model: string | undefined) => Promise<boolean>)
      | undefined;
    /** The things it did, in the words of `codex exec`. */
    onItem: (item: Json) => void;
  },
): Promise<AppAnswer | null> {
  const chat = input.chat!;
  const known = o.program;
  let model = known?.model;
  let sessionId = known?.sessionId ?? input.sessionId;
  let text: string | undefined;
  let final = false;
  let error: AppAnswer['error'];
  let pictures = 0;
  const streamed = new Set<unknown>();
  const live = () => input.onLive?.(soFar.now);
  const failed = (e: unknown): AppAnswer['error'] => {
    const { message, codexErrorInfo: info } = obj(e);
    return {
      text: typeof message === 'string' ? message : 'Codex could not answer.',
      ...(typeof info === 'string' ? { kind: info } : {}),
    };
  };
  const threadFlags = o.lock ?? [
    '-c',
    `sandbox_mode="${input.readOnly ? 'read-only' : 'workspace-write'}"`,
    '-c',
    `sandbox_workspace_write.writable_roots=${JSON.stringify([chat.out])}`,
    '-c',
    'sandbox_workspace_write.network_access=false',
  ];
  const locked = (t: Json) => {
    const box = obj(t.sandbox);
    return (
      t.approvalPolicy === 'never' &&
      (o.lock
        ? obj(t.activePermissionProfile).id === 'ycs'
        : box.type === (input.readOnly ? 'readOnly' : 'workspaceWrite')) &&
      box.networkAccess === false
    );
  };

  const started = Date.now();
  const r = await talk<AppAnswer>(
    bin,
    [...threadFlags, '-c', 'approval_policy="never"', ...o.flags],
    {
      cwd: input.workdir,
      signal: input.signal,
      timeoutMs: o.timeoutMs,
      env: o.env,
      untilClosed: true,
      ...(known ? { program: known.program } : {}),
      ...(o.keep
        ? { keep: async (p: LineProgram) => !error && o.keep!(p, sessionId!, model) }
        : {}),
    },
    ({ method, params, result }, call) => {
      const turn = (threadId: string, prompt: string) =>
        call('turn/start', {
          threadId,
          input: [
            { type: 'text', text: prompt, text_elements: [] },
            ...(input.images ?? []).map((path) => ({ type: 'localImage', path })),
          ],
          outputSchema: o.schema,
          summary: 'auto',
          ...(input.effort ? { effort: input.effort } : {}),
        });
      if (!method && !result) {
        if (known) {
          turn(known.sessionId, known.prompt);
          input.onSession?.(known.sessionId);
          if (model) input.onModel?.(model);
          return undefined;
        }
        const where = { cwd: input.workdir, ...(o.model ? { model: o.model } : {}) };
        if (input.sessionId)
          call('thread/resume', { threadId: input.sessionId, excludeTurns: true, ...where });
        else call('thread/start', where);
        return undefined;
      }
      if (result?.thread) {
        const id = obj(result.thread).id;
        if (typeof id !== 'string' || !locked(result)) return null;
        sessionId = id;
        input.onSession?.(id);
        if (typeof result.model === 'string') input.onModel?.((model = result.model));
        turn(id, input.prompt);
        return undefined;
      }
      // Work that it gives to a helper of its own has another thread.
      if (!method || (params.threadId !== undefined && params.threadId !== sessionId))
        return undefined;
      const item = obj(params.item);
      const more = typeof params.delta === 'string' ? params.delta : '';
      switch (method) {
        case 'item/started':
          if (item.type === 'agentMessage') soFar.startAnswer();
          break;
        case 'item/agentMessage/delta':
          soFar.answer(more);
          live();
          break;
        case 'item/reasoning/summaryPartAdded':
          streamed.add(params.itemId);
          soFar.think('');
          break;
        case 'item/reasoning/summaryTextDelta':
          soFar.think(more, streamed.has(params.itemId));
          streamed.add(params.itemId);
          live();
          break;
        case 'item/completed':
          if (item.type === 'agentMessage' && typeof item.text === 'string') {
            const isFinal = item.phase === 'final_answer';
            if (isFinal || !final) text = item.text;
            final ||= isFinal;
          } else if (item.type === 'reasoning') {
            if (!streamed.has(item.id) && Array.isArray(item.summary)) {
              for (const s of item.summary) if (typeof s === 'string') soFar.think(s);
              live();
            }
          } else if (item.type === 'imageGeneration') {
            const picture = pictureOf(item);
            if (picture) {
              const name = `picture${++pictures > 1 ? `-${pictures}` : ''}.${detectFile(picture)!.type.replace(/^.*\//, '')}`;
              writeFileSync(join(chat.out, name), picture);
              soFar.step('file', name);
              live();
            }
          } else {
            o.onItem(item);
            live();
          }
          break;
        case 'error':
          if (!params.willRetry) error = failed(params.error);
          break;
        case 'turn/completed': {
          const turn = obj(params.turn);
          if (turn.error) error = failed(turn.error);
          else if (turn.status !== 'completed') error ??= failed(null);
          else error = undefined;
          return { sessionId: sessionId!, ...(error ? { error } : { text: text ?? '' }) };
        }
      }
      return undefined;
    },
  );
  if (input.signal.aborted) throw new ExecutorError('cancelled', 'cancelled');
  if (!r && Date.now() - started >= o.timeoutMs)
    throw new ExecutorError('error', `timed out after ${Math.round(o.timeoutMs / 1000)}s`);
  // What it had shown until it stopped is said again by the one that takes over.
  if (!r) soFar.startAnswer();
  return r;
}
