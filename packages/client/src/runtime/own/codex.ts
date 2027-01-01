/**
 * (1.19.0) Codex as its person has it: their settings, skills, connectors and hooks, and its own
 * questions, which are answered in the chat. The program is the maker's, unchanged, and talks over the
 * documented lines of `codex app-server`, the program behind its own apps.
 */
import { randomUUID } from 'node:crypto';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  type AgentMode,
  type AgentSetup,
  type AskAnswer,
  type AskOption,
  type AskQuestion,
  type ChatPart,
  type PartFile,
  type PartOf,
  detectFile,
  freeName,
} from '@ycs/protocol';
import { pictureOf } from '../codex-app';
import { ExecutorError, classifyProviderError, isUnknownModel } from '../executor';
import { isModelLimitText, usageFromCodexLimits } from '../usage';
import { LineProgram, WarmPrograms } from '../warm';
import type { PartBook } from './book';
import { type Hooked, bare, commandTitle } from './command';
import { OWN_TIMEOUT_MS, type OwnInput, type OwnProgram, STOP_MS, hookStopped } from './program';

type Json = Record<string, unknown>;
const str = (v: unknown) => (typeof v === 'string' ? v : '');
const obj = (v: unknown): Json =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {};
const list = (v: unknown): Json[] =>
  Array.isArray(v) ? v.filter((x) => x && typeof x === 'object') : [];
const lines = (s: string) => (s ? s.replace(/\n$/, '').split('\n') : []);
const pretty = (v: unknown) => {
  const text = JSON.stringify(v, null, 2) ?? '';
  return ['{}', 'null', ''].includes(text) ? '' : text;
};
const secondsOf = (i: Json) =>
  typeof i.startedAtMs === 'number' && typeof i.completedAtMs === 'number'
    ? { seconds: Math.max(0, Math.round((i.completedAtMs - i.startedAtMs) / 1000)) }
    : {};

/** The changes to files, as Codex gives them: a new or a deleted file comes as its text. */
export const filesOfPatch = (changes: unknown): PartFile[] =>
  list(changes).map((c) => {
    const kind = obj(c.kind);
    const sign = kind.type === 'add' ? '+' : kind.type === 'delete' ? '-' : '';
    const diff = sign ? lines(str(c.diff)).map((l) => sign + l) : lines(str(c.diff));
    return {
      path: (str(kind.move_path) || str(c.path)).slice(0, 1000),
      diff: diff.join('\n'),
      added: diff.filter((l) => l.startsWith('+')).length,
      removed: diff.filter((l) => l.startsWith('-')).length,
    };
  });

/** The text of what a connector's tool gave back. */
const contentText = (content: unknown) =>
  list(content)
    .map((c) =>
      typeof c.text === 'string'
        ? c.text
        : /image/i.test(str(c.type))
          ? '[Picture]'
          : `[${str(c.type)}]`,
    )
    .join('\n');

const STATE: Record<string, PartOf<'tool'>['state']> = {
  inProgress: 'running',
  completed: 'done',
  failed: 'failed',
  declined: 'denied',
  interrupted: 'stopped',
};
const stateOf = (status: unknown) => STATE[str(status)] ?? 'done';

type Look = Pick<PartOf<'tool'>, 'act' | 'title'> & { input?: string };
function describeCommand(i: Json, hooked?: Hooked): Look {
  const command = bare(str(i.command));
  const actions = list(i.commandActions);
  const read =
    actions.length > 0 &&
    actions.every((a) => ['read', 'listFiles', 'search'].includes(str(a.type)));
  const title = commandTitle(command, hooked);
  if (!read) return { act: 'code', title, input: command };
  const what = actions.map((a) => str(a.query) || str(a.path) || str(a.name)).filter(Boolean);
  return { act: 'read', title: [...new Set(what)].join(', ') || title, input: command };
}

const HELPER_TOOLS: Record<string, string> = {
  spawnAgent: 'Helper',
  sendInput: 'Message to a helper',
  sendMessage: 'Message to a helper',
  followupTask: 'New task for a helper',
  resumeAgent: 'Helper goes on',
  wait: 'Wait for helpers',
  closeAgent: 'End a helper',
  interruptAgent: 'Stop a helper',
  listAgents: 'List helpers',
};

/** Notifications that say nothing a person would miss, or that another one says too. */
const QUIET =
  /^(thread\/(?!compacted)|turn\/|account\/|app\/|skills\/|rawResponse|serverRequest\/|remoteControl\/|fs\/|command\/|process\/|externalAgentConfig\/|fuzzyFileSearch\/|project\/|mcpServer\/(oauthLogin|event)|model\/(verification|safetyBuffering)|modelProvider\/|autoApprovalReview\/|item\/(fileChange\/outputDelta|commandExecution\/terminalInteraction|autoApprovalReview\/started|mcpToolCall\/progress)|hook\/started|windows)/;

export interface ReaderOptions {
  /** The thread that is the chat itself. The others are its helpers. */
  threadId: string;
  /** It has made a picture. */
  onPicture?: (bytes: Uint8Array) => void;
  /** What the person's hooks were seen to put before commands. */
  wrappers?: Set<string>;
}

/**
 * Turns what Codex reports into parts. Live events and the items of a saved thread have the same
 * shape, so both are read here.
 */
export class CodexReader {
  private notices = 0;
  /** What it says in a review comes a second time, whole. */
  private reviewing = false;
  /** It proposed a plan, and nothing after it. */
  plan = false;
  /** By the file change: for the question whether it may be made. */
  readonly changes = new Map<string, PartFile[]>();
  /** The same by their paths alone, with those that a file is moved away from. */
  readonly paths = new Map<string, string[]>();
  /** By call: the command as the AI wrote it. A hook may change it before it runs. */
  private written = new Map<string, string>();
  /** Calls before which a hook ran. */
  private hooked = new Set<string>();

  constructor(
    private book: Pick<PartBook, 'set' | 'append' | 'settle' | 'update' | 'get' | 'has'>,
    private o: ReaderOptions,
  ) {}

  notice(text: string, level: PartOf<'notice'>['level'], id?: string, data?: unknown) {
    this.book.set({
      id: id ?? `notice:${++this.notices}:${randomUUID().slice(0, 8)}`,
      kind: 'notice',
      level,
      text: text.slice(0, 4000),
      ...(data === undefined
        ? {}
        : { data: (typeof data === 'string' ? data : pretty(data)).slice(0, 20_000) }),
    });
  }

  private helper = (threadId: string) => `agent:${threadId}`;
  private under(threadId: string): { parent?: string } {
    if (!threadId || threadId === this.o.threadId) return {};
    const id = this.helper(threadId);
    // Its work can be there before the word that it was started.
    if (!this.book.has(id)) this.tool(id, 'Agent', { act: 'helper', title: 'Helper' }, 'running');
    return { parent: id };
  }

  private tool(
    id: string,
    name: string,
    { act, title, input }: Look,
    state: PartOf<'tool'>['state'],
    more: Partial<PartOf<'tool'>> = {},
  ) {
    this.book.set({
      id,
      kind: 'tool',
      name: name.slice(0, 300),
      act,
      title,
      ...(input ? { input } : {}),
      state,
      ...more,
    });
  }

  private grow(id: string, kind: 'text' | 'thinking', more: string, under: object) {
    if (!this.book.has(id)) this.book.set({ id, kind, text: '', ...under } as ChatPart);
    this.book.append(id, 'text', more);
  }
  private whole(id: string, kind: 'text' | 'thinking', text: string, more: object) {
    if (text.trim() || this.book.has(id)) this.book.set({ id, kind, text, ...more } as ChatPart);
  }

  private changed(id: string, changes: unknown): PartFile[] {
    const files = filesOfPatch(changes);
    this.changes.set(id, files);
    const both = list(changes).flatMap((c) => [str(c.path), str(obj(c.kind).move_path)]);
    this.paths.set(id, both.filter(Boolean));
    return files;
  }

  /** `over`: it is done, or comes from a saved thread. */
  item(i: Json, threadId: string, over: boolean): void {
    const id = str(i.id);
    const under = this.under(threadId);
    const at =
      typeof i.startedAtMs === 'number' ? { at: new Date(i.startedAtMs).toISOString() } : {};
    const more = { ...under, ...at };
    const type = str(i.type);
    if (over && !under.parent && !['reasoning', 'userMessage', 'hookPrompt'].includes(type))
      this.plan = type === 'plan';
    switch (type) {
      case 'userMessage':
        return;
      case 'agentMessage': {
        if (!over) return;
        const asked = list(i.questions).map((q) =>
          [str(q.title), ...(Array.isArray(q.options) ? q.options.map((x) => `- ${x}`) : [])].join(
            '\n',
          ),
        );
        // Asked in passing: it goes on, and the person answers with their next message.
        const text = [str(i.text), ...asked.filter((a) => !str(i.text).includes(a))];
        return this.whole(id, 'text', text.filter(Boolean).join('\n\n'), more);
      }
      case 'plan':
        return over ? this.whole(id, 'text', str(i.text), more) : undefined;
      case 'reasoning': {
        if (!over) return;
        const summary = Array.isArray(i.summary) ? i.summary.map(str) : [];
        const own = Array.isArray(i.content) ? i.content.map(str) : [];
        const all = summary.some(Boolean)
          ? summary.map((t, n) => [`${id}:${n}`, t] as const)
          : own.map((t, n) => [`${id}:r${n}`, t] as const);
        all.forEach(([part, text], n) =>
          this.whole(part, 'thinking', text, {
            ...more,
            ...(n === all.length - 1 ? secondsOf(i) : {}),
          }),
        );
        return;
      }
      case 'commandExecution': {
        const before = this.book.get(id);
        const output = str(i.aggregatedOutput) || (before?.kind === 'tool' && before.output) || '';
        const look = describeCommand(i, {
          written: this.written.get(id),
          ran: this.hooked.has(id),
          ...(this.o.wrappers ? { wrappers: this.o.wrappers } : {}),
        });
        return this.tool(id, 'Command', look, stateOf(i.status), {
          ...(output ? { output } : {}),
          ...more,
        });
      }
      case 'fileChange': {
        const files = this.changed(id, i.changes);
        const title = files.map((f) => f.path).join(', ');
        return this.tool(id, 'Edit', { act: 'file', title }, stateOf(i.status), { files, ...more });
      }
      case 'mcpToolCall': {
        const output = str(obj(i.error).message) || contentText(obj(i.result).content);
        const name = str(i.tool);
        return this.tool(
          id,
          name,
          { act: 'other', title: `${str(i.server)}: ${name}`, input: pretty(i.arguments) },
          stateOf(i.status),
          { ...(output ? { output } : {}), ...more },
        );
      }
      case 'dynamicToolCall': {
        const output = contentText(i.contentItems);
        const name = [str(i.namespace), str(i.tool)].filter(Boolean).join(': ');
        return this.tool(
          id,
          str(i.tool),
          { act: 'other', title: name, input: pretty(i.arguments) },
          i.success === false ? 'failed' : stateOf(i.status),
          { ...(output ? { output } : {}), ...more },
        );
      }
      case 'functionCallOutput': {
        const output = typeof i.output === 'string' ? i.output : contentText(i.output);
        const name = [str(i.namespace), str(i.name)].filter(Boolean).join(': ');
        return this.tool(id, str(i.name), { act: 'other', title: name }, 'done', {
          ...(output ? { output } : {}),
          ...more,
        });
      }
      case 'collabAgentToolCall':
        return this.withHelpers(i, id, more);
      case 'subAgentActivity':
        return this.helperDoes(i, more);
      case 'webSearch': {
        const action = obj(i.action);
        const url = str(action.url);
        const title =
          url || str(i.query) || (Array.isArray(action.queries) ? action.queries.join(', ') : '');
        const found = list(i.results)
          .map((r) => [str(r.title), str(r.url)].filter(Boolean).join('\n'))
          .filter(Boolean);
        return this.tool(
          id,
          'Web search',
          {
            act: url ? 'page' : 'search',
            title: title || 'Search',
            ...(str(action.pattern) ? { input: str(action.pattern) } : {}),
          },
          over ? 'done' : 'running',
          { ...(found.length ? { output: found.join('\n\n') } : {}), ...more },
        );
      }
      case 'imageView':
        return this.tool(
          id,
          'View picture',
          { act: 'read', title: str(i.path) },
          over ? 'done' : 'running',
          more,
        );
      case 'imageGeneration': {
        const failed = !!i.failure || i.status === 'failed';
        this.tool(
          id,
          'Picture',
          { act: 'other', title: str(i.revisedPrompt) || 'Picture' },
          !over ? 'running' : failed ? 'failed' : 'done',
          more,
        );
        const bytes = over && !failed ? pictureOf(i) : null;
        if (bytes) this.o.onPicture?.(bytes);
        return;
      }
      case 'sleep':
        return this.tool(
          id,
          'Wait',
          { act: 'other', title: `Wait ${Math.round(Number(i.durationMs) / 100) / 10} s` },
          over ? 'done' : 'running',
          more,
        );
      case 'enteredReviewMode':
        this.reviewing = true;
        return this.notice(`Review: ${str(i.review) || 'the changes'}`, 'info', id);
      case 'exitedReviewMode':
        this.reviewing = false;
        return;
      case 'contextCompaction':
        return this.notice(
          over ? 'Compacted the conversation' : 'Compacting the conversation',
          'info',
          id,
        );
      case 'hookPrompt':
        return over
          ? this.notice(
              'Hook',
              'detail',
              id,
              list(i.fragments)
                .map((f) => str(f.text))
                .join('\n'),
            )
          : undefined;
      default:
        if (over) this.notice(type || 'item', 'detail', id, i);
    }
  }

  private withHelpers(i: Json, id: string, more: object) {
    const tool = str(i.tool);
    const prompt = str(i.prompt);
    const receivers = Array.isArray(i.receiverThreadIds) ? i.receiverThreadIds.map(str) : [];
    if (tool === 'spawnAgent' && receivers.length)
      for (const t of receivers)
        this.tool(
          this.helper(t),
          'Agent',
          { act: 'helper', title: prompt.split('\n')[0]!.slice(0, 200) || 'Helper', input: prompt },
          'running',
          more,
        );
    // Until it has a helper there is nothing to show, unless it gets none.
    else if (tool !== 'spawnAgent' || i.status === 'failed')
      this.tool(
        id,
        tool,
        { act: 'other', title: HELPER_TOOLS[tool] ?? tool, ...(prompt ? { input: prompt } : {}) },
        stateOf(i.status),
        more,
      );
    for (const [t, s] of Object.entries(obj(i.agentsStates))) {
      const { status, message } = obj(s);
      if (!this.book.has(this.helper(t))) continue;
      const state =
        status === 'completed' || status === 'shutdown'
          ? 'done'
          : status === 'errored' || status === 'notFound'
            ? 'failed'
            : status === 'interrupted'
              ? 'stopped'
              : null;
      if (state)
        this.book.update(this.helper(t), 'tool', {
          state,
          ...(str(message) ? { output: str(message) } : {}),
        });
    }
  }

  private helperDoes(i: Json, more: object) {
    const id = this.helper(str(i.agentThreadId));
    const kind = str(i.kind);
    if (kind === 'started' || !this.book.has(id)) {
      const title = str(i.agentPath).split('/').at(-1)?.replaceAll('_', ' ') || 'Helper';
      this.tool(id, 'Agent', { act: 'helper', title }, 'running', more);
    }
    if (kind === 'completed' || kind === 'interrupted')
      this.book.update(id, 'tool', { state: kind === 'completed' ? 'done' : 'stopped' });
  }

  /** What it asks its program to do, before any hook has seen it. */
  private wrote(i: Json) {
    if (i.type !== 'function_call' && i.type !== 'local_shell_call') return;
    let a = obj(i.action);
    try {
      if (i.type === 'function_call') a = obj(JSON.parse(str(i.arguments)));
    } catch {
      return;
    }
    const c = a.cmd ?? a.command;
    // A list ends with the script, after the shell and its flag.
    const command = Array.isArray(c) ? str(c.at(-1)) : str(c);
    if (command) this.written.set(str(i.call_id), command);
  }

  private hook(run: Json, under: object) {
    const event = str(run.eventName);
    const said = list(run.entries)
      .map((e) => str(e.text))
      .filter(Boolean)
      .join('\n');
    const blocked = run.status === 'blocked';
    if (event === 'preToolUse') {
      // Its id ends with that of the call.
      const id = str(run.id).split(':').at(-1)!;
      this.hooked.add(id);
      if (blocked) {
        const p = this.book.get(id);
        const command = this.written.get(id);
        if (p?.kind === 'tool') this.book.update(id, 'tool', { state: 'denied' });
        else
          this.tool(
            id,
            'Command',
            command
              ? { act: 'code', title: commandTitle(command), input: command }
              : { act: 'other', title: 'A step' },
            'denied',
            { ...(said ? { output: said } : {}), ...under },
          );
      }
    }
    // Only these end the message or the answer. After the others it goes on.
    const message = event === 'userPromptSubmit';
    if ((message && blocked) || (run.status === 'stopped' && !/stop$/i.test(event)))
      return this.notice(hookStopped(message ? 'message' : 'answer', said), 'info');
    if (said || blocked || run.status === 'failed')
      this.notice(
        `Hook ${event}${run.status === 'completed' ? '' : ` ${str(run.status)}`}`,
        'detail',
        undefined,
        said || undefined,
      );
  }

  read(method: string, p: Json): void {
    const threadId = str(p.threadId);
    const itemId = str(p.itemId);
    const delta = str(p.delta);
    switch (method) {
      case 'item/started':
        return this.item(obj(p.item), threadId, false);
      case 'item/completed':
        return this.item(obj(p.item), threadId, true);
      case 'item/agentMessage/delta':
        return this.reviewing ? undefined : this.grow(itemId, 'text', delta, this.under(threadId));
      case 'item/plan/delta':
        return this.grow(itemId, 'text', delta, this.under(threadId));
      case 'item/reasoning/summaryTextDelta':
        return this.grow(
          `${itemId}:${Number(p.summaryIndex)}`,
          'thinking',
          delta,
          this.under(threadId),
        );
      case 'item/reasoning/textDelta':
        // The summary is what its own apps show, where there is one.
        return this.book.has(`${itemId}:0`)
          ? undefined
          : this.grow(
              `${itemId}:r${Number(p.contentIndex)}`,
              'thinking',
              delta,
              this.under(threadId),
            );
      case 'item/reasoning/summaryPartAdded':
        if (Number(p.summaryIndex) > 0) this.book.settle(`${itemId}:${Number(p.summaryIndex) - 1}`);
        return;
      case 'item/commandExecution/outputDelta':
        return this.book.append(itemId, 'output', delta);
      case 'item/fileChange/patchUpdated': {
        const files = this.changed(itemId, p.changes);
        return this.book.update(itemId, 'tool', {
          files,
          title: files.map((f) => f.path).join(', '),
        });
      }
      case 'turn/plan/updated':
        return this.book.set({
          id: threadId && threadId !== this.o.threadId ? `todo:${threadId}` : 'todo',
          kind: 'todo',
          items: list(p.plan)
            .slice(0, 200)
            .map((s) => ({
              text: str(s.step).slice(0, 1000),
              state: s.status === 'completed' ? 'done' : s.status === 'inProgress' ? 'now' : 'open',
            })),
          ...this.under(threadId),
        });
      case 'error':
        // The last one ends the answer, which says it.
        if (p.willRetry) this.notice(str(obj(p.error).message) || 'Trying again', 'info', 'retry');
        return;
      case 'warning':
      case 'guardianWarning':
        return this.notice(str(p.message), 'info');
      case 'configWarning':
        return this.notice(str(p.summary), 'info', undefined, str(p.details) || undefined);
      case 'deprecationNotice':
        return this.notice(str(p.summary), 'detail', undefined, str(p.details) || undefined);
      case 'model/rerouted':
        return this.notice(`${str(p.toModel)} answers instead of ${str(p.fromModel)}`, 'info');
      case 'mcpServer/startupStatus/updated':
        if (p.status !== 'failed') return;
        // Ours: without it the answer cannot ask a teammate or read a chat, and the person can act.
        if (str(p.name) === 'agentycs')
          return this.notice(
            'The tools of Agentycs did not start. Send the message again.',
            'info',
            'connector:agentycs',
            str(p.error) || undefined,
          );
        // One of the person's own, from the settings of their ChatGPT: the answer does not depend on
        // it, so it is for who wants to see everything, with what the program said.
        return this.notice(
          `ChatGPT’s own connector ${str(p.name)} did not start`,
          'detail',
          `connector:${str(p.name)}`,
          str(p.error) || undefined,
        );
      case 'rawResponseItem/completed':
        return this.wrote(obj(p.item));
      case 'hook/completed':
        return this.hook(obj(p.run), this.under(threadId));
      case 'item/autoApprovalReview/completed': {
        const review = obj(p.review);
        if (review.status !== 'approved')
          this.notice(
            `Not approved: ${str(review.rationale) || str(review.status)}`,
            'info',
            `review:${str(p.reviewId)}`,
            p.action,
          );
        return;
      }
      default:
        if (!QUIET.test(method)) this.notice(method, 'detail', undefined, p);
    }
  }
}

// --- its questions

interface Asked {
  part: Omit<PartOf<'ask'>, 'kind' | 'state' | 'at' | 'id'>;
  reply: (a: AskAnswer) => Json;
}
const YES: AskOption = { id: 'yes', label: 'Allow once', kind: 'yes' };
const NO: AskOption = { id: 'no', label: 'Deny', kind: 'no' };

/** What an answer to one of its commands may be, in its own order. */
function decisions(r: Json): Array<AskOption & { decision: unknown }> {
  // (0.180) Whoever manages this computer wants a person to say yes each time.
  if (r.kind === 'humanCommand')
    return [
      { ...YES, decision: 'accept' },
      { ...NO, decision: 'decline' },
    ];
  const offered = Array.isArray(r.availableDecisions)
    ? r.availableDecisions
    : [
        'accept',
        ...(Array.isArray(r.proposedExecpolicyAmendment)
          ? [
              {
                acceptWithExecpolicyAmendment: {
                  execpolicy_amendment: r.proposedExecpolicyAmendment,
                },
              },
            ]
          : ['acceptForSession']),
      ];
  const all = offered.flatMap((d, n): Array<AskOption & { decision: unknown }> => {
    if (d === 'accept') return [{ ...YES, decision: d }];
    if (d === 'acceptForSession')
      return [{ id: 'session', label: 'Allow in this session', kind: 'always', decision: d }];
    const words = obj(obj(d).acceptWithExecpolicyAmendment).execpolicy_amendment;
    if (Array.isArray(words))
      return [
        {
          id: `always${n}`,
          label: `Always allow commands that start with ${words.join(' ')}`.slice(0, 300),
          kind: 'always',
          decision: d,
        },
      ];
    const net = obj(obj(obj(d).applyNetworkPolicyAmendment).network_policy_amendment);
    if (net.host)
      return [
        net.action === 'deny'
          ? { id: `never${n}`, label: `Always block ${str(net.host)}`, kind: 'no', decision: d }
          : {
              id: `always${n}`,
              label: `Always allow ${str(net.host)}`,
              kind: 'always',
              decision: d,
            },
      ];
    return [];
  });
  // Not "cancel", which ends the answer: it goes on without this, as after a no to the others.
  return [...all, { ...NO, decision: 'decline' }];
}

function rightsText(p: Json): string {
  const files = obj(p.fileSystem);
  const paths = (v: unknown) => (Array.isArray(v) ? v.map(String) : []);
  const entries = list(files.entries).map(
    (e) => `${str(e.access)}: ${str(obj(e.path).path) || JSON.stringify(e.path)}`,
  );
  return [
    ...(obj(p.network).enabled ? ['Internet'] : []),
    ...paths(files.read).map((x) => `read: ${x}`),
    ...paths(files.write).map((x) => `write: ${x}`),
    ...entries,
  ].join('\n');
}

/** A field of a connector's form. */
function fieldOf(id: string, name: string, f: Json, optional: boolean): AskQuestion {
  const items = obj(f.items);
  const many = f.type === 'array';
  const from = many ? items : f;
  const titled = list(from.oneOf ?? from.anyOf).map((o) => ({
    id: String(o.const),
    label: (str(o.title) || String(o.const)).slice(0, 300),
  }));
  const names = Array.isArray(from.enumNames) ? from.enumNames : [];
  const plain = Array.isArray(from.enum)
    ? from.enum.map((v, n) => ({
        id: String(v),
        label: (str(names[n]) || String(v)).slice(0, 300),
      }))
    : [];
  const choices = (titled.length ? titled : plain).slice(0, 100);
  const type =
    f.type === 'boolean'
      ? 'yes_no'
      : f.type === 'number' || f.type === 'integer'
        ? 'number'
        : 'text';
  return {
    id,
    text: str(f.title) || name,
    ...(str(f.description) ? { header: str(f.description).slice(0, 300) } : {}),
    ...(choices.length ? { choices, ...(many ? { many } : {}) } : { type }),
    ...(optional ? { optional } : {}),
  };
}

export function askOfCodex(
  method: string,
  r: Json,
  changes?: Map<string, PartFile[]>,
): Asked | null {
  if (method === 'item/commandExecution/requestApproval') {
    const all = decisions(r);
    const host = str(obj(r.networkApprovalContext).host);
    const command = bare(str(r.command));
    return {
      part: {
        about: 'tool',
        title: host ? `Connect to ${host}` : `Run ${command || 'this'}`.slice(0, 4000),
        detail: [command, str(r.reason), rightsText(obj(r.additionalPermissions))]
          .filter(Boolean)
          .join('\n\n'),
        options: all.map(({ decision: _, ...o }) => o),
      },
      reply: (a) => ({ decision: all.find((o) => o.id === a.option)?.decision ?? 'decline' }),
    };
  }
  if (method === 'item/fileChange/requestApproval') {
    const files = changes?.get(str(r.itemId)) ?? [];
    const root = str(r.grantRoot);
    return {
      part: {
        about: 'tool',
        title: `Change ${files.map((f) => f.path).join(', ') || root || 'files'}`.slice(0, 4000),
        detail: [str(r.reason), ...files.map((f) => `${f.path}\n${f.diff}`)]
          .filter(Boolean)
          .join('\n\n')
          .slice(0, 50_000),
        options: [
          YES,
          { id: 'session', label: 'Allow these files in this session', kind: 'always' },
          NO,
        ],
      },
      reply: (a) => ({
        decision:
          a.option === 'yes' ? 'accept' : a.option === 'session' ? 'acceptForSession' : 'decline',
      }),
    };
  }
  if (method === 'item/permissions/requestApproval') {
    const p = obj(r.permissions);
    const wanted = Object.fromEntries(
      ['network', 'fileSystem'].flatMap((k) => (p[k] ? [[k, p[k]]] : [])),
    );
    return {
      part: {
        about: 'tool',
        title: 'Give it more rights?',
        detail: [rightsText(p), str(r.reason)].filter(Boolean).join('\n\n'),
        options: [
          { ...YES, label: 'Allow for this answer' },
          { id: 'session', label: 'Allow in this session', kind: 'always' },
          NO,
        ],
      },
      reply: (a) =>
        a.option === 'no'
          ? { permissions: {}, scope: 'turn' }
          : { permissions: wanted, scope: a.option === 'session' ? 'session' : 'turn' },
    };
  }
  if (method === 'item/tool/requestUserInput') {
    const asked = list(r.questions);
    // It would be kept with the chat.
    if (asked.some((q) => q.isSecret)) return null;
    return {
      part: {
        about: 'choice',
        title: asked.length === 1 ? str(asked[0]!.question) : 'A few questions',
        questions: asked.map((q, n) => {
          const choices = list(q.options).map((o, k) => ({
            id: `o${k}`,
            label: str(o.label).slice(0, 300),
            ...(str(o.description) ? { hint: str(o.description).slice(0, 2000) } : {}),
          }));
          return {
            id: `q${n}`,
            text: str(q.question),
            ...(str(q.header) ? { header: str(q.header).slice(0, 300) } : {}),
            ...(choices.length ? { choices, other: true } : { type: 'text' as const }),
          };
        }),
      },
      reply: (a) => ({
        answers: Object.fromEntries(
          asked.map((q, n) => [
            str(q.id),
            {
              answers: (a.answers?.[`q${n}`] ?? []).map((x) => {
                const options = list(q.options);
                const o = /^o(\d+)$/.exec(x) && options[Number(x.slice(1))];
                // As its own apps mark what was typed.
                return o ? str(o.label) : options.length ? `user_note: ${x}` : x;
              }),
            },
          ]),
        ),
      }),
    };
  }
  if (method === 'mcpServer/elicitation/request') return elicited(r);
  return null;
}

/**
 * What "in this session" covers, as Codex itself keeps it: a port of a host, each of the files, a
 * connector's tool, the same rights. Null: that is not offered here, or the question does not say all
 * that Codex goes by, and then it is asked again.
 */
export function sessionKeys(
  method: string,
  r: Json,
  paths?: Map<string, string[]>,
): string[] | null {
  if (method === 'item/commandExecution/requestApproval') {
    const offered = Array.isArray(r.availableDecisions) ? r.availableDecisions : [];
    if (r.kind === 'humanCommand' || !offered.includes('acceptForSession')) return null;
    // Only its id names the port: network#local#https#example.com#443#<one of its own>.
    const at = /^(network#.+#\d+)#[\w-]+$/.exec(str(r.itemId))?.[1];
    return at && obj(r.networkApprovalContext).host ? [JSON.stringify(['host', at])] : null;
  }
  if (method === 'item/fileChange/requestApproval') {
    const all = paths?.get(str(r.itemId)) ?? [];
    return all.length && !r.grantRoot ? all.map((p) => JSON.stringify(['file', p])) : null;
  }
  if (method === 'item/permissions/requestApproval')
    return [JSON.stringify(['rights', r.environmentId, r.cwd, r.permissions])];
  const meta = obj(r._meta);
  return method === 'mcpServer/elicitation/request' &&
    meta.codex_approval_kind === 'mcp_tool_call' &&
    [meta.persist].flat().includes('session') &&
    str(meta.tool_name) &&
    // Of an app of the maker's, the account counts as well.
    !meta.connector_id &&
    !meta.codex_requires_user_input &&
    !meta.codex_sensitive_action
    ? [JSON.stringify(['tool', r.environmentId, r.serverName, meta.tool_name])]
    : null;
}

function elicited(r: Json): Asked | null {
  const meta = obj(r._meta);
  const message = str(r.message);
  if (meta.codex_approval_kind === 'mcp_tool_call') {
    const keeps = Array.isArray(meta.persist) ? meta.persist : [meta.persist];
    const input = pretty(meta.tool_params);
    return {
      part: {
        about: 'tool',
        title: message || `Use ${str(r.serverName)}: ${str(meta.tool_name)}?`,
        ...([str(meta.tool_description), input].some(Boolean)
          ? { detail: [str(meta.tool_description), input].filter(Boolean).join('\n\n') }
          : {}),
        options: [
          YES,
          ...(keeps.includes('session')
            ? [{ id: 'session', label: 'Allow in this session', kind: 'always' as const }]
            : []),
          ...(keeps.includes('always')
            ? [{ id: 'always', label: 'Always allow', kind: 'always' as const }]
            : []),
          NO,
        ],
      },
      reply: (a) => ({
        action: a.option === 'no' ? 'decline' : 'accept',
        content: a.option === 'no' ? null : {},
        _meta: a.option === 'session' || a.option === 'always' ? { persist: a.option } : null,
      }),
    };
  }
  const url = r.mode === 'url' ? str(r.url) : '';
  if (r.mode !== 'form' && r.mode !== 'openai/form' && r.mode !== 'openaiForm' && !url) return null;
  const schema = obj(r.requestedSchema);
  const required = Array.isArray(schema.required) ? schema.required : [];
  const fields = Object.entries(obj(schema.properties)).map(([k, f]) => [k, obj(f)] as const);
  const questions = fields.map(([k, f], n) => fieldOf(`f${n}`, k, f, !required.includes(k)));
  return {
    part: {
      about: 'form',
      title: message || `${str(r.serverName)} asks something`,
      ...(url ? { detail: url } : {}),
      options: [
        { id: 'yes', label: url ? 'Done' : 'Send', kind: 'yes' },
        { ...NO, label: 'Decline' },
      ],
      ...(questions.length ? { questions } : {}),
    },
    reply: (a) =>
      a.option === 'no'
        ? { action: 'decline', content: null, _meta: null }
        : {
            action: 'accept',
            content: Object.fromEntries(
              fields.flatMap(([k, f], n): Array<[string, unknown]> => {
                const v = (a.answers?.[`f${n}`] ?? []).filter((x) => x !== '');
                if (!v.length) return [];
                if (f.type === 'array') return [[k, v]];
                const one = v[0]!;
                return [
                  [
                    k,
                    f.type === 'boolean'
                      ? one === 'yes'
                      : f.type === 'number' || f.type === 'integer'
                        ? Number(one)
                        : one,
                  ],
                ];
              }),
            ),
            _meta: null,
          },
  };
}

// --- how it works, and with what

interface Rules {
  policy: unknown;
  /** Undefined: the program decides, by a profile that only it can read. */
  reviewer: string | undefined;
  /** Undefined: what the profile allows is not known. */
  sandbox: string | undefined;
  /** One of the person's own, in the place of a sandbox. */
  profile?: string;
}
/** The choices of its own menu, `/permissions`, and its Plan mode. */
const RULES: Record<string, Rules> = {
  ask: { policy: 'on-request', reviewer: 'user', sandbox: 'workspace-write' },
  approve: { policy: 'on-request', reviewer: 'auto_review', sandbox: 'workspace-write' },
  full: { policy: 'never', reviewer: 'user', sandbox: 'danger-full-access' },
  read: { policy: 'on-request', reviewer: 'user', sandbox: 'read-only' },
};
const inside = (r: Rules) => r.sandbox === 'workspace-write' || r.sandbox === 'read-only';
/** Nobody is asked before something leaves the folder. */
const asksNobody = (r: Rules) => r.reviewer !== 'user' || (!inside(r) && r.policy !== 'untrusted');
/** The nearest mode in which the person is asked. */
const askingLike = (r: Rules) => (r.sandbox === 'read-only' ? 'read' : 'ask');

/** What the person's own settings say. */
interface Config {
  mode: string;
  modes: AgentMode[];
  /** By mode. */
  rules: Record<string, Rules>;
  /** Those of the settings themselves. */
  own: Rules;
  /** For its sandbox, whichever mode is chosen. */
  write: Json;
  instructions: string;
  planEffort: string;
}

/** From `agentycs/0.180.0 (Mac OS …)`. */
const minorOf = (agent: string) => {
  const m = /\/(\d+)\.(\d+)/.exec(agent);
  return !m ? 0 : m[1] === '0' ? Number(m[2]) : Infinity;
};
const MAKER = /^https:\/\/(([\w-]+\.)?api\.openai\.com|([\w-]+\.)*chatgpt\.com)(:443)?(\/|$)/;
const SANDBOXES = ['read-only', 'workspace-write', 'danger-full-access'];
/** What is not known counts as the strictest. */
const reachOf = (r: Rules) => Math.max(0, SANDBOXES.indexOf(r.sandbox ?? ''));

/** What a repository wants, as far as it does not ask less than the person's own settings do. */
function heldTo(mine: Rules, all: Rules, sameProfile: boolean): Rules {
  const { profile, sandbox } = sameProfile ? all : { profile: undefined, sandbox: undefined };
  return {
    policy:
      all.policy === 'untrusted' || (all.policy === 'on-request' && mine.policy !== 'untrusted')
        ? all.policy
        : mine.policy,
    reviewer: asksNobody(mine) ? all.reviewer : 'user',
    sandbox: profile ? sandbox : SANDBOXES[Math.min(reachOf(mine), reachOf(all))],
    ...(profile ? { profile } : {}),
  };
}
/** The same for what its sandbox lets through. */
function writeHeldTo(mine: Json, all: Json): Json {
  const roots = (w: Json): unknown[] => (Array.isArray(w.writable_roots) ? w.writable_roots : []);
  const either = (k: string) => mine[k] === true || all[k] === true;
  return {
    writable_roots: roots(all).filter((d) => roots(mine).includes(d)),
    network_access: mine.network_access === true && all.network_access === true,
    exclude_tmpdir_env_var: either('exclude_tmpdir_env_var'),
    exclude_slash_tmp: either('exclude_slash_tmp'),
  };
}

/**
 * `agent`: the program as it names itself, with its version. `mine`: the same settings without those of
 * the repository, where it has a say. It may ask more than its person does, and never less.
 */
export function configOf(read: Json, demanded: Json, agent = '', mine?: Json): Config {
  const c = obj(read.config);
  const may = (allowed: unknown, v: unknown) =>
    !Array.isArray(allowed) || allowed.some((a) => JSON.stringify(a) === JSON.stringify(v));
  /** What whoever manages the computer allows, as the program itself falls back to it. */
  const within = <T>(allowed: unknown, v: T): T =>
    may(allowed, v) ? v : ((allowed as T[])[0] ?? v);

  const profile = str(c.default_permissions);
  const reach = (name: string, deep = 0): string | undefined => {
    const own = obj(obj(c.permissions)[name]);
    return name === ':workspace'
      ? 'workspace-write'
      : name === ':read-only'
        ? 'read-only'
        : name === ':danger-full-access'
          ? 'danger-full-access'
          : deep > 9 || own.filesystem || !str(own.extends)
            ? undefined
            : reach(str(own.extends), deep + 1);
  };
  const sandbox = profile
    ? reach(profile)
    : may(demanded.allowedSandboxModes, str(c.sandbox_mode) || 'workspace-write')
      ? str(c.sandbox_mode) || 'workspace-write'
      : 'read-only';
  // Said, and not left out: without it a folder that is not trusted would be asked about at each step,
  // and its own app does not work in such a folder at all.
  const policy = within(demanded.allowedApprovalPolicies, c.approval_policy ?? 'on-request');
  const reviews =
    obj(c.features).guardian_approval !== false &&
    obj(demanded.featureRequirements).guardian_approval !== false;
  // (0.180) Without a word about it, the maker's own models are reviewed by its reviewer.
  const mayReview =
    minorOf(agent) >= 180 &&
    reviews &&
    ['', 'openai'].includes(str(c.model_provider)) &&
    (!str(c.openai_base_url) || MAKER.test(str(c.openai_base_url))) &&
    (policy === 'on-request' || typeof policy === 'object');
  const said = str(c.approvals_reviewer).replace('guardian_subagent', 'auto_review');
  const reviewer =
    said || !mayReview || sandbox
      ? within(
          demanded.allowedApprovalsReviewers,
          said || (mayReview && sandbox === 'workspace-write' ? 'auto_review' : 'user'),
        )
      : undefined;
  const all: Rules = { policy, reviewer, sandbox, ...(profile ? { profile } : {}) };
  const person = mine && configOf(mine, demanded, agent);
  const theirs = obj(mine?.config);
  const own = person
    ? heldTo(
        person.own,
        all,
        profile === str(theirs.default_permissions) &&
          JSON.stringify(c.permissions ?? null) === JSON.stringify(theirs.permissions ?? null),
      )
    : all;

  const same = Object.entries(RULES).find(
    ([, r]) => JSON.stringify(r) === JSON.stringify(own),
  )?.[0];
  const mode = same ?? 'custom';
  const allowed = (id: string) => {
    const r = RULES[id]!;
    return (
      (id !== 'approve' || reviews) &&
      may(demanded.allowedApprovalPolicies, r.policy) &&
      may(demanded.allowedApprovalsReviewers, r.reviewer) &&
      may(demanded.allowedSandboxModes, r.sandbox)
    );
  };
  const rules = { ...RULES, custom: own };
  const modes: AgentMode[] = [
    { id: 'ask', name: 'Ask for approval' },
    { id: 'approve', name: 'Approve for me' },
    { id: 'full', name: 'Full access' },
    { id: 'read', name: 'Read only' },
  ].filter((m) => allowed(m.id));
  modes.push({ id: 'plan', name: 'Plan' });
  if (!same) modes.push({ id: 'custom', name: 'Custom (config.toml)' });
  return {
    mode,
    modes: modes.map((m) => {
      const r = rules[m.id as keyof typeof rules] as Rules | undefined;
      return r && asksNobody(r) ? { ...m, unasked: true } : m;
    }),
    rules,
    own,
    write: person
      ? writeHeldTo(person.write, obj(c.sandbox_workspace_write))
      : obj(c.sandbox_workspace_write),
    instructions: str(c.developer_instructions),
    planEffort: str(c.plan_mode_reasoning_effort),
  };
}

const sandboxOf = (name: string | undefined, write: Json): Json =>
  name === 'danger-full-access'
    ? { type: 'dangerFullAccess' }
    : name === 'read-only'
      ? { type: 'readOnly', networkAccess: false }
      : {
          type: 'workspaceWrite',
          writableRoots: Array.isArray(write.writable_roots) ? write.writable_roots : [],
          networkAccess: write.network_access === true,
          excludeTmpdirEnvVar: write.exclude_tmpdir_env_var === true,
          excludeSlashTmp: write.exclude_slash_tmp === true,
        };

/** For a thread (`turn` false) or a turn. All of it each time: a thread keeps what it was told last. */
const rulesFor = (r: Rules, write: Json, turn: boolean): Json => ({
  approvalPolicy: r.policy,
  ...(r.reviewer ? { approvalsReviewer: r.reviewer } : {}),
  ...(r.profile
    ? { permissions: r.profile }
    : turn
      ? { sandboxPolicy: sandboxOf(r.sandbox, write) }
      : { sandbox: r.sandbox }),
});

/** Those of its own commands that are more than a menu, and that a program can ask for. */
const COMMANDS = [
  { name: 'compact', hint: 'Shortens the conversation, so that there is room for more' },
  { name: 'review', hint: 'Looks for problems in the changes', input: '[what to look at]' },
  { name: 'plan', hint: 'Makes a plan before it changes anything', input: '[what to plan]' },
];

interface Skill {
  name: string;
  path: string;
  hint: string;
}
const skillsOf = (r: Json): Skill[] =>
  list(r.data).flatMap((d) =>
    list(d.skills).flatMap((s) =>
      s.enabled !== false && str(s.name)
        ? [
            {
              name: str(s.name).slice(0, 200),
              path: str(s.path),
              hint: (str(s.shortDescription) || str(s.description)).slice(0, 1000),
            },
          ]
        : [],
    ),
  );
const setupFrom = (c: Config, skills: Skill[]): AgentSetup => ({
  own: true,
  modes: c.modes,
  mode: c.mode,
  commands: [
    ...COMMANDS,
    ...skills
      .filter((s) => !COMMANDS.some((k) => k.name === s.name))
      .slice(0, 1_900)
      .map((s) => ({ name: s.name, ...(s.hint ? { hint: s.hint } : {}) })),
  ],
});

/** The person's words as it takes them. `/name` is one of its commands, or a skill. */
export function inputOf(
  prompt: string,
  skills: Skill[],
): { command?: string; text: string; input: Json[] } {
  const m = /^\/([\w:.-]+)(?:\s+([\s\S]*))?$/.exec(prompt.trim());
  const rest = m?.[2]?.trim() ?? '';
  const command = m && COMMANDS.some((c) => c.name === m[1]) ? m[1]! : undefined;
  const skill = m && !command ? skills.find((s) => s.name === m[1]) : undefined;
  const text = command ? rest : skill ? `$${skill.name} ${rest}`.trim() : prompt;
  const named = skills.filter(
    (s) =>
      s === skill ||
      new RegExp(`(^|\\s)\\$${s.name.replace(/[^\w-]/g, '\\$&')}(?![\\w:-])`).test(text),
  );
  return {
    ...(command ? { command } : {}),
    text,
    input: [
      { type: 'text', text, text_elements: [] },
      ...named.map((s) => ({ type: 'skill', name: s.name, path: s.path })),
    ],
  };
}

/** What went wrong, as it says it. */
class Refused extends Error {
  constructor(
    message: string,
    readonly info?: string,
  ) {
    super(message);
  }
}
class Gone extends Error {}

/** Questions to it and answers from it over one conversation. */
class Line {
  private waiting = new Map<string, { ok: (r: Json) => void; no: (e: Error) => void }>();
  private n = 0;
  private readonly tag = randomUUID().slice(0, 8);
  constructor(private program: LineProgram) {}

  call = (method: string, params: object = {}): Promise<Json> =>
    new Promise((ok, no) => {
      const id = `${this.tag}-${++this.n}`;
      this.waiting.set(id, { ok, no });
      this.program.send({ id, method, params });
    });
  /** The same, where it is no trouble when this version does not know it. */
  maybe = (method: string, params: object = {}): Promise<Json> =>
    this.call(method, params).catch((e: Error) => {
      if (e instanceof Refused) return {};
      throw e;
    });
  answered(m: Json): void {
    const w = this.waiting.get(str(m.id));
    this.waiting.delete(str(m.id));
    if (!w) return;
    if (m.error) w.no(new Refused(str(obj(m.error).message) || 'Codex refused it'));
    else w.ok(obj(m.result));
  }
  end(): void {
    for (const w of this.waiting.values()) w.no(new Gone('it is gone'));
    this.waiting.clear();
  }

  /** The program as it names itself, with its version. */
  begin = async (): Promise<string> => {
    const { userAgent } = await this.call('initialize', {
      clientInfo: { name: 'agentycs', title: null, version: '1' },
      capabilities: {
        ...{ experimentalApi: true, requestAttestation: false },
        // Else it refuses what a person has to allow, without asking.
        requiredHumanApproval: true,
      },
    });
    this.program.send({ method: 'initialized' });
    return str(userAgent);
  };
}

/** A program that waits, with the thread it knows. */
class KeptCodex {
  constructor(
    readonly program: LineProgram,
    readonly thread: { id: string; model: string; effort: string },
    readonly agent: string,
  ) {}
  get gone() {
    return this.program.gone;
  }
  stop = () => this.program.stop();
  busy = () => this.program.busy();
}

const realPath = (p: string) => {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
};

export class OwnCodex implements OwnProgram {
  readonly takesMore = true;
  private waiting = new WarmPrograms<KeptCodex>();
  /** What a new thread showed about the person's hooks: one that goes on does not say it. */
  private wrappers = new Set<string>();
  /**
   * By chat: what the person allowed "in this session". The program forgets it when it ends, which
   * here it does after a while, in the middle of what is one session to them.
   */
  private allowed = new Map<string, Set<string>>();
  constructor(
    private bin: () => string,
    /** More of its settings, as `-c key=value` pairs. */
    private settings: string[] = [],
  ) {}

  close = () => this.waiting.close();

  private start = (cwd: string) =>
    new LineProgram(this.bin(), ['app-server', ...this.settings], { cwd, own: true }, 5000);

  async setup(signal: AbortSignal): Promise<AgentSetup | null> {
    const program = this.start(tmpdir());
    const line = new Line(program);
    const over = new AbortController();
    const ended = program.talk<true>(
      { signal: AbortSignal.any([signal, over.signal]), timeoutMs: 30_000 },
      () => {},
      (m) => void (typeof m.method === 'string' ? undefined : line.answered(m)),
    );
    void ended.then(() => line.end());
    try {
      const agent = await line.begin();
      const who = await line.maybe('account/read', {});
      if (who.requiresOpenaiAuth && !who.account) return { own: false, modes: [], commands: [] };
      const [config, demanded, skills] = await this.look(line, tmpdir());
      return setupFrom(configOf(config, demanded, agent), skillsOf(skills));
    } catch {
      return null;
    } finally {
      over.abort();
      await program.stop();
    }
  }

  private look = (line: Line, cwd: string) =>
    Promise.all([
      line.call('config/read', { includeLayers: false, cwd }),
      line.maybe('configRequirements/read').then((r) => obj(r.requirements)),
      line.maybe('skills/list', { cwds: [cwd] }),
    ]);

  async answer(input: OwnInput): Promise<{ provider: string; session?: string }> {
    mkdirSync(input.scratch, { recursive: true, mode: 0o700 });
    const key = JSON.stringify([
      input.workdir,
      input.about,
      input.trusted,
      input.tools,
      this.settings,
      // What was allowed "in this session" lies in the program, and ends with it.
      !!input.others,
    ]);
    const kept = await this.waiting.take(
      {
        chatId: input.chatId,
        ...(input.session && input.stays && !input.beside ? { after: input.session } : {}),
        prompt: '',
        context: '',
      },
      key,
    );
    if (input.signal.aborted) {
      await kept?.stop();
      throw new ExecutorError('cancelled', 'cancelled before start');
    }
    // Not in the working folder: what lies there is told to it below, trusted or not.
    const program = kept?.program ?? this.start(input.scratch);
    const line = new Line(program);
    const over = new AbortController();
    let reader: CodexReader | undefined;
    let thread = kept?.thread;
    let agent = kept?.agent ?? '';
    let model = input.model ?? thread?.model;
    /** The turn under way, for "stop" and for what the person adds. */
    let turnId = '';
    let begun = false;
    let stopping = false;
    let stopTimer: ReturnType<typeof setTimeout> | undefined;
    let done: ((turn: Json) => void) | undefined;
    let lastError: Json | undefined;
    const pictures = new Set<string>();
    const tag = randomUUID().slice(0, 8);

    const stop = () => {
      stopping = true;
      // It ends its turn itself, so that its thread stays whole.
      if (turnId && thread)
        void line.maybe('turn/interrupt', { threadId: thread.id, turnId }).catch(() => {});
      stopTimer = setTimeout(() => over.abort(), turnId ? STOP_MS : 0);
    };
    input.signal.addEventListener('abort', stop, { once: true });

    const add = (text: string) =>
      line.call('turn/steer', {
        threadId: thread!.id,
        expectedTurnId: turnId,
        input: [{ type: 'text', text, text_elements: [] }],
      });
    /** Told during the answer, one after the other. What it does not take is sent when it is over. */
    const early: Array<[text: string, read: () => void]> = [];
    /** Taken, and read once it shows them among its items. */
    const taken: typeof early = [];
    let adding = false;
    /** Another mode waits for the next message. So this one is not for the turn under way. */
    let another = () => false;
    const tell = async () => {
      if (adding) return;
      adding = true;
      while (early.length && thread && turnId && !stopping && !another()) {
        const next = early[0]!;
        taken.push(next);
        if (!(await add(next[0]).catch(() => null))) {
          taken.splice(taken.indexOf(next), 1);
          break;
        }
        early.shift();
      }
      adding = false;
    };
    const shows = (item: Json) => {
      if (item.type !== 'userMessage') return;
      const text = list(item.content)
        .map((c) => str(c.text))
        .join('');
      const i = taken.findIndex(([t]) => t === text);
      if (i >= 0) taken.splice(i, 1)[0]![1]();
    };
    input.onSay?.((text, read) => {
      early.push([text, read]);
      void tell();
    });

    const asked = (method: string, id: unknown, p: Json) => {
      const askId = `ask:${tag}:${String(id)}`;
      const a = askOfCodex(method, p, reader?.changes);
      if (!a) {
        if (method === 'item/tool/requestUserInput') {
          reader?.notice('It asked for something secret, which cannot be entered here.', 'info');
          return program.send({ id, result: { answers: {} } });
        }
        if (method === 'mcpServer/elicitation/request')
          return program.send({ id, result: { action: 'decline', content: null, _meta: null } });
        return program.send({ id, error: { code: -32601, message: `not supported: ${method}` } });
      }
      const covers = sessionKeys(method, p, reader?.paths);
      const before = this.allowed.get(input.chatId);
      // Not on words of somebody else's AI.
      if (covers && !input.others && covers.every((k) => before?.has(k)))
        return program.send({ id, result: a.reply({ option: 'session' }) });
      void input.book.ask({ id: askId, ...a.part }).then((answer) => {
        if (!answer) return; // withdrawn, or it is over
        if (covers && answer.option === 'session') this.remember(input.chatId, covers);
        program.send({ id, result: a.reply(answer) });
        const no = a.part.options?.find((o) => o.id === answer.option)?.kind === 'no';
        // Its answer has no room for a reason.
        if (no && answer.note && thread && turnId) void add(answer.note).catch(() => {});
      });
    };

    const talk = program.talk<true>(
      { signal: over.signal, timeoutMs: OWN_TIMEOUT_MS },
      () => {},
      (m) => {
        const method = str(m.method);
        if (!method) return void line.answered(m);
        const p = obj(m.params);
        if (m.id !== undefined) return void asked(method, m.id, p);
        if (method === 'serverRequest/resolved')
          return void input.book.withdraw(`ask:${tag}:${String(p.requestId)}`);
        if (method === 'account/rateLimits/updated') {
          const limits = obj(p.rateLimits);
          // Those of a single model are not the plan's.
          const usage = [null, undefined, '', 'codex'].includes(limits.limitId as string)
            ? usageFromCodexLimits({ rateLimits: limits })
            : null;
          if (usage) input.onUsage(usage);
          return undefined;
        }
        const mine = !!thread && p.threadId === thread.id;
        if (mine && method === 'turn/started') {
          turnId ||= str(obj(p.turn).id);
          void tell();
        }
        if (mine && method === 'model/rerouted' && str(p.toModel))
          input.onModel((model = str(p.toModel)));
        if (mine && method === 'error' && !p.willRetry) lastError = obj(p.error);
        if (mine && method === 'item/started') shows(obj(p.item));
        reader?.read(method, p);
        if (mine && method === 'turn/completed') {
          const f = done;
          done = undefined;
          f?.(obj(p.turn));
        }
        return undefined;
      },
    );
    let ending: Awaited<typeof talk> | undefined;
    void talk.then((r) => {
      ending = r;
      line.end();
    });
    /** Fails when the program does. */
    const orGone = <T>(p: Promise<T>): Promise<T> =>
      Promise.race([p, talk.then(() => Promise.reject(new Gone('it is gone')))]);

    /** One turn, from the call that begins it to its end. */
    const turn = async (method: string, params: object): Promise<void> => {
      const ended = new Promise<Json>((r) => (done = r));
      turnId = '';
      lastError = undefined;
      const began = await line.call(method, params);
      begun = true;
      turnId = str(obj(began.turn).id) || turnId;
      if (stopping) stop();
      const t = await orGone(ended);
      turnId = '';
      if (stopping || t.status === 'completed') return;
      const e = Object.keys(obj(t.error)).length ? obj(t.error) : (lastError ?? {});
      throw new Refused(
        [str(e.message) || 'Codex could not answer.', str(e.additionalDetails)]
          .filter(Boolean)
          .join(' '),
        str(e.codexErrorInfo),
      );
    };

    const go = async () => {
      if (!kept) agent = await line.begin();
      // Asks no model, and nothing waits for it.
      void line
        .maybe('account/rateLimits/read')
        .then((r) => {
          const usage = usageFromCodexLimits(r);
          if (usage) input.onUsage(usage);
        })
        .catch(() => {});
      // The repository has a say only where the person trusts it. Of their own folder, their program
      // knows that itself.
      const heard = !!(input.trusted || input.theirs);
      const [[read, demanded, found], mine] = await Promise.all([
        this.look(line, heard ? input.workdir : input.scratch),
        heard
          ? line.call('config/read', { includeLayers: false, cwd: input.scratch })
          : Promise.resolve(undefined),
      ]);
      const config = configOf(read, demanded, agent, mine);
      const skills = skillsOf(found);
      input.onSetup(setupFrom(config, skills));

      const said = (text: string) => inputOf(text, skills);
      let mode = config.modes.some((m) => m.id === input.mode) ? input.mode! : config.mode;
      let plans = mode === 'plan' || said(input.prompt).command === 'plan';
      /** Only what the person allowed on this computer, whoever asks for it. */
      const held = (id: string) => {
        const r = config.rules[id];
        if (!r || !asksNobody(r)) return id;
        return !input.others && input.unasked ? id : askingLike(r);
      };
      if (mode === 'plan') mode = config.mode;
      mode = held(mode);
      const rules = () => config.rules[mode]!;

      if (!thread) {
        const at = {
          cwd: input.workdir,
          ...(input.model ? { model: input.model } : {}),
          ...rulesFor(rules(), config.write, false),
          // Theirs stay: ours would take their place.
          ...(input.about
            ? {
                developerInstructions: [config.instructions, input.about]
                  .filter(Boolean)
                  .join('\n\n'),
              }
            : {}),
          config: {
            // Said each time. Else it would note in their settings that it trusts the folder.
            ...(input.theirs
              ? {}
              : {
                  projects: Object.fromEntries(
                    [input.workdir, realPath(input.workdir)].map((d) => [
                      d,
                      { trust_level: input.trusted ? 'trusted' : 'untrusted' },
                    ]),
                  ),
                }),
            'mcp_servers.agentycs': {
              url: input.tools.url,
              http_headers: { Authorization: `Bearer ${input.tools.key}` },
              default_tools_approval_mode: 'approve',
            },
          },
        };
        const known = input.session
          ? await line
              .call('thread/resume', { threadId: input.session, excludeTurns: true, ...at })
              .catch((e: Error) => {
                // Open in another of its apps: this goes on beside it, from the same place.
                if (/active writer/i.test(e.message))
                  return line.call('thread/fork', {
                    threadId: input.session,
                    excludeTurns: true,
                    ...at,
                  });
                if (/no rollout|not found|invalid (session|thread) id/i.test(e.message))
                  return null;
                throw e;
              })
          : null;
        const got =
          known ?? (await line.call('thread/start', { ...at, experimentalRawEvents: true }));
        thread = {
          id: str(obj(got.thread).id),
          model: str(got.model),
          effort: str(got.reasoningEffort),
        };
        if (!thread.id) throw new Refused('Codex began no thread.');
        if (!known) prompt = input.whole;
      }
      const { id: threadId } = thread;
      model = input.model ?? thread.model;
      input.onSession(threadId);
      if (model) input.onModel(model);
      const { book } = input;
      reader = new CodexReader(book, {
        threadId,
        onPicture: (bytes) => this.give(input, bytes, pictures),
        wrappers: this.wrappers,
      });
      /** Those of the turn under way. */
      let under = rules();
      const rest = ({ policy, sandbox, profile }: Rules) =>
        JSON.stringify([policy, sandbox, profile]);
      another = () => rest(rules()) !== rest(under);
      input.onMode((m) => {
        if (m === 'plan') return reader!.notice('It plans from your next message on.', 'info');
        const next = held(m);
        if (next !== m)
          return reader!.notice('That mode is not allowed on this computer yet.', 'info');
        const before = rules().reviewer;
        mode = next;
        const r = rules();
        // Who approves can change in the middle of an answer. The rest, it says itself, cannot.
        if (turnId && r.reviewer && r.reviewer !== before)
          void line
            .maybe('turn/settings/update', { threadId, turnId, approvalsReviewer: r.reviewer })
            .catch(() => {});
        if (!another()) return void tell();
        // Codex has no way to take rights from a turn that runs (0.178, 0.180).
        const less = !under.sandbox || reachOf(r) < reachOf(under);
        const until =
          under.sandbox === 'danger-full-access' ? 'keeps full access' : 'goes on as it began';
        reader!.notice(
          `This counts from your next message on.${less ? ` Until then this answer ${until}. Stop it to end that now.` : ''}`,
          'info',
        );
      });

      const how = () => {
        under = rules();
        const effort = plans
          ? config.planEffort || input.effort || 'medium'
          : input.effort || thread!.effort;
        return {
          threadId,
          summary: 'auto',
          ...rulesFor(under, config.write, true),
          ...(input.model ? { model: input.model } : {}),
          ...(effort ? { effort } : {}),
          ...(model
            ? {
                collaborationMode: {
                  mode: plans ? 'plan' : 'default',
                  settings: {
                    model,
                    reasoning_effort: effort || null,
                    developer_instructions: null,
                  },
                },
              }
            : {}),
        };
      };
      const first = said(prompt);
      if (first.command === 'compact') return turn('thread/compact/start', { threadId });
      if (first.command === 'review') {
        // It takes none of its own, and the thread has those of the last message.
        await line.maybe('thread/settings/update', {
          threadId,
          ...rulesFor(under, config.write, true),
        });
        return turn('review/start', {
          threadId,
          delivery: 'inline',
          target: first.text
            ? { type: 'custom', instructions: first.text }
            : { type: 'uncommittedChanges' },
        });
      }
      await turn('turn/start', {
        ...how(),
        input: first.text ? first.input : said('Make a plan for what we talked about.').input,
      });
      // As in its own apps: a plan is there, and what now?
      while (plans && reader.plan && !stopping) {
        const a = await orGone(
          book.ask({
            id: `plan:${tag}:${randomUUID().slice(0, 8)}`,
            about: 'plan',
            title: 'Implement this plan?',
            options: [
              { id: 'yes', label: 'Yes, implement it', kind: 'yes' },
              { id: 'no', label: 'No, stay in Plan mode', kind: 'no' },
            ],
          }),
        );
        if (!a || (a.option === 'no' && !a.note)) return;
        reader.plan = false;
        plans = a.option === 'no';
        await turn('turn/start', {
          ...how(),
          input: [
            {
              type: 'text',
              text: plans ? a.note! : 'Implement the plan.',
              text_elements: [],
            },
          ],
        });
      }
    };
    let prompt = input.session ? input.prompt : input.whole;

    let problem: unknown;
    try {
      await orGone(go());
    } catch (e) {
      problem = e;
    }
    input.signal.removeEventListener('abort', stop);
    clearTimeout(stopTimer);
    if (stopping) {
      over.abort();
      await program.stop();
      throw new ExecutorError('cancelled', 'cancelled');
    }
    if (!problem) {
      over.abort(); // it is not listened to until the next message
      await talk;
      // Its own app must find it free. And what was allowed next to words of somebody else's AI is not
      // for the next of them.
      if (input.theirs || input.others) await program.stop();
      else
        await this.waiting.keep(
          input.chatId,
          key,
          thread!.id,
          new KeptCodex(program, thread!, agent),
          true,
        );
      return { provider: 'codex-own', session: thread!.id };
    }
    over.abort();
    await program.stop();
    // It died while it waited: nobody needs to notice.
    if (kept && !begun && problem instanceof Gone) return this.answer(input);
    if (program.error)
      throw new ExecutorError(
        program.error.code === 'ENOENT' ? 'unavailable' : 'error',
        `${this.bin()}: ${program.error.message}`,
      );
    if (ending && 'why' in ending && ending.why === 'timeout')
      throw new ExecutorError('error', 'nobody answered for a day');
    const info = problem instanceof Refused ? problem.info : undefined;
    const text =
      problem instanceof Refused
        ? problem.message
        : problem instanceof Gone
          ? program.stderr.trim().slice(-2_000) || `codex exited with code ${program.code}`
          : (problem as Error).message;
    const c = classifyProviderError(text);
    const kind = info === 'usageLimitExceeded' ? 'usage_limit' : c.kind;
    throw new ExecutorError(
      kind,
      text.slice(0, 300),
      c.retryAfterSeconds,
      kind === 'usage_limit' && isModelLimitText(text, model)
        ? 'limit'
        : input.model && kind === 'error' && (info === 'modelNotFound' || isUnknownModel(text))
          ? 'unknown'
          : undefined,
    );
  }

  private remember(chatId: string, keys: string[]) {
    const all = this.allowed.get(chatId) ?? new Set();
    for (const k of keys) all.add(k);
    this.allowed.delete(chatId);
    this.allowed.set(chatId, all);
    // Those of the chat that was quiet for longest.
    if (this.allowed.size > 200) this.allowed.delete([...this.allowed.keys()][0]!);
  }

  /** The person gets it under the answer. */
  private give(input: OwnInput, bytes: Uint8Array, names: Set<string>) {
    if (!input.out) return;
    const end = detectFile(bytes)!.type.replace(/^.*\//, '');
    mkdirSync(input.out, { recursive: true, mode: 0o700 });
    writeFileSync(join(input.out, freeName(`picture.${end}`, names)), bytes);
  }
}
