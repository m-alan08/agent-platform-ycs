/**
 * (1.19.0) Claude Code as its person has it: their settings, skills, connectors and hooks, and its own
 * questions, which are answered in the chat. The program is the maker's, unchanged, and talks over its
 * documented lines (`--output-format stream-json`).
 */
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type {
  AgentSetup,
  AskAnswer,
  AskOption,
  AskQuestion,
  ChatPart,
  PartFile,
  PartOf,
} from '@ycs/protocol';
import { ModelId } from '@ycs/protocol';
import { ExecutorError, classifyProviderError, isUnknownModel } from '../executor';
import { isModelLimitText, isModelWindow, usageFromClaudeEvent } from '../usage';
import { LineProgram, type Send, WarmPrograms } from '../warm';
import type { PartBook } from './book';
import { commandTitle } from './command';
import { OWN_TIMEOUT_MS, type OwnInput, type OwnProgram, STOP_MS, hookStopped } from './program';

type Json = Record<string, unknown>;
const str = (v: unknown) => (typeof v === 'string' ? v : '');
const obj = (v: unknown): Json =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {};
const list = (v: unknown): Json[] =>
  Array.isArray(v) ? v.filter((x) => x && typeof x === 'object') : [];

const MODES = [
  { id: 'default', name: 'Ask before changes' },
  { id: 'acceptEdits', name: 'Accept edits' },
  { id: 'plan', name: 'Plan' },
  { id: 'auto', name: 'Auto', unasked: true },
  { id: 'bypassPermissions', name: 'Bypass permissions', unasked: true },
];
const isUnasked = (mode: string) => !!MODES.find((m) => m.id === mode)?.unasked;

type Act = PartOf<'tool'>['act'];

/** What a tool does and with what, in one line, and what went in when that is worth more than that. */
export function describeTool(name: string, i: Json): { act: Act; title: string; input?: string } {
  const rest = () => {
    const text = JSON.stringify(i, null, 2);
    return text === '{}' ? {} : { input: text };
  };
  switch (name) {
    case 'Bash':
      return {
        act: 'code',
        title: str(i.description) || commandTitle(str(i.command)),
        input: str(i.command),
      };
    case 'Read':
      return { act: 'read', title: str(i.file_path) };
    case 'Grep':
    case 'Glob':
      return { act: 'read', title: str(i.pattern), ...(i.path ? { input: str(i.path) } : {}) };
    case 'Write':
    case 'Edit':
    case 'MultiEdit':
      return { act: 'file', title: str(i.file_path) };
    case 'NotebookEdit':
      return { act: 'file', title: str(i.notebook_path), input: str(i.new_source) };
    case 'WebSearch':
      return { act: 'search', title: str(i.query) };
    case 'WebFetch':
      return { act: 'page', title: str(i.url), input: str(i.prompt) };
    case 'Agent':
    case 'Task':
      return { act: 'helper', title: str(i.description), input: str(i.prompt) };
    case 'Skill':
      return { act: 'other', title: str(i.skill) || str(i.command), input: str(i.args) };
  }
  const mcp = /^mcp__(.+?)__(.+)$/.exec(name);
  return { act: 'other', title: mcp ? `${mcp[1]}: ${mcp[2]}` : name, ...rest() };
}

/** The changes to a file, from what the tool says it did. */
export function filesOf(result: Json): PartFile[] | undefined {
  const path = str(result.filePath);
  if (!path) return undefined;
  const hunks = list(result.structuredPatch);
  const lines = hunks.length
    ? hunks.flatMap((h) => [
        `@@ -${Number(h.oldStart)},${Number(h.oldLines)} +${Number(h.newStart)},${Number(h.newLines)} @@`,
        ...(Array.isArray(h.lines) ? h.lines.map(str) : []),
      ])
    : result.type === 'create'
      ? str(result.content)
          .replace(/\n$/, '')
          .split('\n')
          .map((l) => `+${l}`)
      : [];
  if (!lines.length) return undefined;
  return [
    {
      path,
      diff: lines.join('\n'),
      added: lines.filter((l) => l.startsWith('+')).length,
      removed: lines.filter((l) => l.startsWith('-')).length,
    },
  ];
}

/** The text of a tool's result. */
export function resultText(content: unknown): string {
  if (typeof content === 'string')
    return content.replace(/^<tool_use_error>([\s\S]*)<\/tool_use_error>$/, '$1');
  return list(content)
    .map((b) =>
      b.type === 'text' ? str(b.text) : b.type === 'image' ? '[Picture]' : `[${str(b.type)}]`,
    )
    .join('\n');
}

const textOf = (v: unknown) => (typeof v === 'string' ? v : JSON.stringify(v, null, 2));

/** What it says in place of what a tool would have given back. */
const HOOK_REFUSED = /^PreToolUse:\S+ hook (?:error|blocked)/;

/** Why a hook ended the message, if this says so. */
function stoppedByHook(m: Json): string | null {
  const said =
    /^(?:UserPromptSubmit operation blocked by hook:\n|Operation stopped by hook:? ?)(.*)/;
  const why = said.exec(str(m.content))?.[1];
  if (why === undefined) return null;
  const outcome = obj(m.prompt_submit_outcome ?? obj(m.promptSubmitEnding).ending);
  // An older one only says it behind the command of the hook.
  return str(outcome.reason) || why.replace(/^\[.*\]: /, '');
}

/** What a hook answered, when it wants the answer to end. */
function endsAnswer(stdout: string): string | null {
  if (!/"continue"\s*:\s*false/.test(stdout)) return null;
  try {
    const a = obj(JSON.parse(stdout));
    return a.continue === false ? str(a.stopReason) : null;
  } catch {
    return null;
  }
}

/** System events that say nothing a person would miss, or that another event says too. */
const QUIET = new Set([
  'thinking_tokens',
  'background_tasks_changed',
  'task_started',
  'task_progress',
  'task_updated',
  'hook_started',
  'hook_progress',
  'files_persisted',
  'session_state_changed',
  'commands_changed',
]);
const QUIET_TYPES = new Set([
  'keep_alive',
  'rate_limit_event',
  'tool_progress',
  'tool_use_summary',
  'control_response',
  'prompt_suggestion',
  'auth_status',
  'command_lifecycle',
]);

/**
 * Turns the lines of Claude Code into parts. Live lines and the rows of its session files have the
 * same messages, so both are read here.
 */
export class ClaudeReader {
  /** Messages whose text came piece by piece. */
  private streamed = new Set<string>();
  /** By helper, or '' for itself: the message that is being written. */
  private writing = new Map<string, string>();
  private todos = new Map<string, { text: string; state: 'open' | 'now' | 'done' }>();
  private denied = new Set<string>();
  private notices = 0;
  /** Something it says about the whole answer. */
  said = false;

  constructor(
    private book: Pick<PartBook, 'set' | 'append' | 'settle' | 'update' | 'get' | 'has'>,
  ) {}

  deny = (toolUseId: string) => void this.denied.add(toolUseId);

  private at = (m: Json) => (str(m.timestamp) ? { at: str(m.timestamp) } : {});
  private under = (m: Json) =>
    str(m.parent_tool_use_id) ? { parent: str(m.parent_tool_use_id) } : {};

  notice(text: string, level: PartOf<'notice'>['level'], id?: string, data?: unknown) {
    this.book.set({
      id: id ?? `notice:${++this.notices}`,
      kind: 'notice',
      level,
      text: text.slice(0, 4000),
      ...(data === undefined ? {} : { data: textOf(data).slice(0, 20_000) }),
    });
  }

  private stream(m: Json) {
    const e = obj(m.event);
    const of = str(m.parent_tool_use_id);
    const under = this.under(m);
    if (e.type === 'message_start') {
      const id = str(obj(e.message).id);
      this.streamed.add(id);
      this.writing.set(of, id);
      return;
    }
    const id = `${this.writing.get(of) ?? ''}:${Number(e.index)}`;
    if (e.type === 'content_block_start') {
      const b = obj(e.content_block);
      if (b.type === 'text' || b.type === 'thinking') {
        this.book.set({ id, kind: b.type, text: str(b[b.type]), ...under } as ChatPart);
        if (b.type === 'text' && !of) this.said = true;
      } else if (b.type === 'tool_use') {
        if (!this.hidden(str(b.name))) this.tool(str(b.id), str(b.name), {}, under, {});
      }
    } else if (e.type === 'content_block_delta') {
      const d = obj(e.delta);
      if (d.type === 'text_delta') this.book.append(id, 'text', str(d.text));
      if (d.type === 'thinking_delta') this.book.append(id, 'text', str(d.thinking));
    } else if (e.type === 'content_block_stop') this.book.settle(id);
  }

  /** Those that are shown as something else than a tool. */
  private hidden = (name: string) =>
    [
      'TodoWrite',
      'TaskCreate',
      'TaskUpdate',
      'AskUserQuestion',
      'ExitPlanMode',
      'EnterPlanMode',
      'ToolSearch',
    ].includes(name);

  private tool(id: string, name: string, input: Json, under: object, at: object) {
    const { act, title, input: text } = describeTool(name, input);
    this.book.set({
      id,
      kind: 'tool',
      name,
      act,
      title,
      ...(text ? { input: text } : {}),
      state: 'running',
      ...under,
      ...at,
    });
  }

  private list(under: object) {
    if (this.todos.size)
      this.book.set({
        id: 'todo',
        kind: 'todo',
        items: [...this.todos.values()].slice(0, 200),
        ...under,
      });
  }

  private assistant(m: Json) {
    const msg = obj(m.message);
    const id = str(msg.id) || str(m.uuid);
    const seen = this.streamed.has(id);
    // Not words of the model: Claude Code says so that it did not reach it.
    if (msg.model === '<synthetic>' && (str(m.error) || m.isApiErrorMessage === true)) {
      const text = list(msg.content)
        .map((b) => str(b.text))
        .join('\n')
        .trim();
      if (text) this.notice(text, 'error', str(m.parent_tool_use_id) ? id : 'why');
      return;
    }
    for (const [i, b] of list(msg.content).entries()) {
      if (b.type === 'tool_use') this.used(str(b.id), str(b.name), obj(b.input), m);
      else if (b.type === 'text' || b.type === 'thinking') {
        if (seen) {
          if (b.type === 'thinking' && typeof m.thinking_duration_ms === 'number')
            this.thought(id, m.thinking_duration_ms);
          continue;
        }
        const text = str(b[b.type]);
        if (!text.trim()) continue;
        this.book.set({
          id: `${str(m.uuid) || id}:${i}`,
          kind: b.type,
          text,
          ...this.under(m),
          ...this.at(m),
        } as ChatPart);
        if (b.type === 'text' && !str(m.parent_tool_use_id)) this.said = true;
      }
    }
  }

  private thought(message: string, ms: number) {
    for (let i = 0; i < 100; i++) {
      const p = this.book.get(`${message}:${i}`);
      if (p?.kind !== 'thinking' || p.seconds !== undefined) continue;
      this.book.update(p.id, 'thinking', { seconds: Math.round(ms / 1000) });
      return;
    }
  }

  private used(id: string, name: string, input: Json, m: Json) {
    if (name === 'TodoWrite') {
      this.todos = new Map(
        list(input.todos).map((t, i) => [
          String(i),
          {
            text: str(t.content).slice(0, 1000),
            state: t.status === 'completed' ? 'done' : t.status === 'in_progress' ? 'now' : 'open',
          },
        ]),
      );
      return this.list(this.under(m));
    }
    if (name === 'TaskCreate') {
      this.todos.set(id, { text: str(input.subject).slice(0, 1000), state: 'open' });
      return this.list(this.under(m));
    }
    if (name === 'TaskUpdate') {
      const t = this.todos.get(`#${str(input.taskId)}`);
      if (!t) return;
      if (input.status === 'deleted') this.todos.delete(`#${str(input.taskId)}`);
      else
        this.todos.set(`#${str(input.taskId)}`, {
          text: str(input.subject).slice(0, 1000) || t.text,
          state:
            input.status === 'completed'
              ? 'done'
              : input.status === 'in_progress'
                ? 'now'
                : t.state,
        });
      return this.list(this.under(m));
    }
    if (!this.hidden(name)) this.tool(id, name, input, this.under(m), this.at(m));
  }

  private results(m: Json) {
    const content = obj(m.message).content;
    const more = obj(m.tool_use_result ?? m.toolUseResult);
    for (const b of list(content)) {
      if (b.type !== 'tool_result') continue;
      const id = str(b.tool_use_id);
      // The task that it made got its number only now.
      const made = str(obj(more.task).id);
      if (made && this.todos.has(id)) {
        this.todos = new Map(
          [...this.todos].map(([k, v]) => [k === id ? `#${made}` : k, v] as const),
        );
        continue;
      }
      const p = this.book.get(id);
      if (p?.kind !== 'tool') continue;
      // It works on in the background, and says itself when it is done.
      if (p.act === 'helper' && (more.isAsync === true || more.status === 'async_launched'))
        continue;
      const files = filesOf(more);
      const output = resultText(b.content);
      const refused = this.denied.has(id) || (!!b.is_error && HOOK_REFUSED.test(output));
      this.book.update(id, 'tool', {
        state: refused ? 'denied' : b.is_error ? 'failed' : 'done',
        output: files ? '' : output,
        ...(files ? { files } : {}),
      });
    }
  }

  private system(m: Json) {
    const sub = str(m.subtype);
    if (sub === 'task_notification') {
      const id = str(m.tool_use_id);
      this.book.update(id, 'tool', {
        state: m.status === 'completed' ? 'done' : m.status === 'stopped' ? 'stopped' : 'failed',
        ...(str(m.summary) ? { output: str(m.summary) } : {}),
      });
    } else if (sub === 'compact_boundary')
      this.notice('Compacted the conversation', 'info', 'compact');
    else if (sub === 'status') {
      if (m.status === 'compacting') this.notice('Compacting the conversation', 'info', 'compact');
    } else if (sub === 'api_retry')
      this.notice(
        `Trying again (${Number(m.attempt)} of ${Number(m.max_retries)})`,
        'info',
        'retry',
      );
    else if (sub === 'local_command_output' || sub === 'informational') {
      const text = str(m.content);
      const why = stoppedByHook(m);
      if (why !== null) this.notice(hookStopped('message', why), 'info');
      else if (text) this.notice(text, 'info');
    } else if (sub === 'hook_response') {
      const text = [m.stdout, m.stderr].map(str).filter(Boolean).join('\n');
      const event = str(m.hook_event);
      // Of a message, another line says it. When it has ended anyway, nothing was stopped.
      const why = /^UserPromptSubmit$|Stop$/.test(event) ? null : endsAnswer(str(m.stdout));
      if (why !== null) this.notice(hookStopped('answer', why), 'info');
      else if (text) this.notice(`Hook ${str(m.hook_name)}`, 'detail', undefined, text);
    } else if (sub && sub !== 'init' && !QUIET.has(sub)) this.notice(sub, 'detail', undefined, m);
  }

  read(m: Json): void {
    switch (m.type) {
      case 'stream_event':
        return this.stream(m);
      case 'assistant':
        return this.assistant(m);
      case 'user':
        return m.isReplay ? undefined : this.results(m);
      case 'system':
        return this.system(m);
      case 'result':
      case 'control_request':
      case 'control_cancel_request':
        return;
      default:
        if (typeof m.type === 'string' && !QUIET_TYPES.has(m.type))
          this.notice(m.type, 'detail', undefined, m);
    }
  }
}

/** A question of the program, and how the person's answer goes back. */
interface Asked {
  part: Omit<PartOf<'ask'>, 'kind' | 'state' | 'at'>;
  reply: (a: AskAnswer) => Json;
}
const YES: AskOption = { id: 'yes', label: 'Allow once', kind: 'yes' };
const NO: AskOption = { id: 'no', label: 'Deny', kind: 'no' };
const REFUSED = 'The person does not want this.';

/** What "always" would mean, as the program offers it. */
function alwaysText(suggestions: Json[]): string {
  const s = suggestions[0]!;
  if (s.type === 'setMode')
    return s.mode === 'acceptEdits'
      ? 'Allow all edits in this session'
      : `Switch to ${str(s.mode)}`;
  if (s.type === 'addDirectories') return 'Always allow this folder in this session';
  const rules = list(s.rules).map((r) =>
    str(r.ruleContent) ? `${str(r.toolName)}: ${str(r.ruleContent)}` : str(r.toolName),
  );
  const where = s.destination === 'session' ? ' in this session' : '';
  return `Always allow ${rules.join(', ') || 'this'}${where}`.slice(0, 300);
}

export function askOf(id: string, r: Json): Asked | null {
  const input = obj(r.input);
  if (r.subtype === 'elicitation') {
    const fields = Object.entries(obj(obj(r.requested_schema).properties));
    const required = obj(r.requested_schema).required;
    const questions = fields.map(([, f], i): AskQuestion => {
      const choices = Array.isArray(f && obj(f).enum)
        ? (obj(f).enum as unknown[]).map(String)
        : null;
      const t = str(obj(f).type);
      return {
        id: `f${i}`,
        text: str(obj(f).title) || fields[i]![0],
        ...(str(obj(f).description) ? { header: str(obj(f).description).slice(0, 300) } : {}),
        ...(choices
          ? { choices: choices.slice(0, 100).map((c) => ({ id: c, label: c.slice(0, 300) })) }
          : {}),
        ...(choices
          ? {}
          : {
              type:
                t === 'boolean' ? 'yes_no' : t === 'number' || t === 'integer' ? 'number' : 'text',
            }),
        ...(Array.isArray(required) && required.includes(fields[i]![0]) ? {} : { optional: true }),
      };
    });
    const url = str(r.url);
    return {
      part: {
        id,
        about: 'form',
        title: str(r.message) || `${str(r.mcp_server_name)} asks something`,
        ...(url ? { detail: url } : {}),
        options: [
          { id: 'yes', label: url ? 'Done' : 'Send', kind: 'yes' },
          { ...NO, label: 'Decline' },
        ],
        ...(questions.length ? { questions } : {}),
      },
      reply: (a) =>
        a.option === 'no'
          ? { action: 'decline' }
          : {
              action: 'accept',
              content: Object.fromEntries(
                fields.flatMap(([k, f], i) => {
                  const v = a.answers?.[`f${i}`]?.[0];
                  if (v === undefined || v === '') return [];
                  const t = str(obj(f).type);
                  return [
                    [
                      k,
                      t === 'boolean'
                        ? v === 'yes'
                        : t === 'number' || t === 'integer'
                          ? Number(v)
                          : v,
                    ],
                  ];
                }),
              ),
            },
    };
  }
  if (r.subtype !== 'can_use_tool') return null;
  const name = str(r.tool_name);
  if (name === 'AskUserQuestion') {
    const asked = list(input.questions);
    return {
      part: {
        id,
        about: 'choice',
        title: asked.length === 1 ? str(asked[0]!.question) : 'A few questions',
        questions: asked.map((q, i) => ({
          id: `q${i}`,
          text: str(q.question),
          ...(str(q.header) ? { header: str(q.header).slice(0, 300) } : {}),
          choices: list(q.options).map((o, n) => ({
            id: `o${n}`,
            label: str(o.label).slice(0, 300),
            ...(str(o.description) ? { hint: str(o.description).slice(0, 2000) } : {}),
          })),
          ...(q.multiSelect ? { many: true } : {}),
          other: true,
        })),
      },
      reply: (a) => ({
        behavior: 'allow',
        updatedInput: {
          ...input,
          answers: Object.fromEntries(
            asked.map((q, i) => [
              str(q.question),
              (a.answers?.[`q${i}`] ?? [])
                .map((x) => {
                  const o = /^o(\d+)$/.exec(x) && list(q.options)[Number(x.slice(1))];
                  return o ? str(o.label) : x;
                })
                .join(', '),
            ]),
          ),
        },
      }),
    };
  }
  if (name === 'ExitPlanMode')
    return {
      part: {
        id,
        about: 'plan',
        title: 'Go ahead with this plan?',
        detail: str(input.plan),
        options: [
          { id: 'edits', label: 'Yes, and accept edits', kind: 'yes' },
          { id: 'yes', label: 'Yes, and ask before edits', kind: 'yes' },
          { id: 'no', label: 'Keep planning', kind: 'no' },
        ],
      },
      reply: (a) =>
        a.option === 'no'
          ? {
              behavior: 'deny',
              message: a.note || 'Keep planning. The person wants changes to the plan.',
            }
          : {
              behavior: 'allow',
              updatedInput: input,
              updatedPermissions: [
                {
                  type: 'setMode',
                  mode: a.option === 'edits' ? 'acceptEdits' : 'default',
                  destination: 'session',
                },
              ],
            },
    };
  const { title, input: text } = describeTool(name, input);
  const suggestions = list(r.permission_suggestions);
  const change =
    name === 'Write'
      ? str(input.content)
      : name === 'Edit'
        ? [
            ...str(input.old_string)
              .split('\n')
              .map((l) => `-${l}`),
            ...str(input.new_string)
              .split('\n')
              .map((l) => `+${l}`),
          ].join('\n')
        : undefined;
  const why = str(r.decision_reason);
  return {
    part: {
      id,
      ...(str(r.agent_id) ? {} : {}),
      about: 'tool',
      title: str(r.title) || `${str(r.display_name) || name}: ${title}`,
      detail: [change ?? text ?? title, ...(why ? [why] : [])].filter(Boolean).join('\n\n'),
      options: [
        YES,
        ...(suggestions.length
          ? [{ id: 'always', label: alwaysText(suggestions), kind: 'always' as const }]
          : []),
        NO,
      ],
    },
    reply: (a) =>
      a.option === 'no'
        ? { behavior: 'deny', message: a.note || REFUSED }
        : {
            behavior: 'allow',
            updatedInput: input,
            ...(a.option === 'always' ? { updatedPermissions: suggestions.slice(0, 1) } : {}),
          },
  };
}

function setupFrom(r: Json, mode?: string): AgentSetup {
  return {
    own: true,
    modes: MODES.filter((m) => m.id !== 'auto' || list(r.models).some((x) => x.supportsAutoMode)),
    ...(mode || str(r.current_permission_mode)
      ? { mode: mode || str(r.current_permission_mode) }
      : {}),
    commands: list(r.commands)
      .filter((c) => str(c.name))
      .slice(0, 2000)
      .map((c) => ({
        name: str(c.name).slice(0, 200),
        ...(str(c.description) ? { hint: str(c.description).slice(0, 1000) } : {}),
        ...(str(c.argumentHint) ? { input: str(c.argumentHint).slice(0, 300) } : {}),
      })),
  };
}

/** It says itself when it is done, also with what came back from helpers after its answer. */
const SAYS_IDLE = { CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS: '1' };
const LINES = ['--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose'];

/** After the end of an answer, for what it was told and did not read. */
const UNREAD_MS = 5_000;

export class OwnClaude implements OwnProgram {
  readonly takesMore = true;
  private waiting = new WarmPrograms();
  /** This version does not know everything that we ask for. */
  private plain = false;
  constructor(private bin: () => string) {}

  close = () => this.waiting.close();

  async setup(signal: AbortSignal): Promise<AgentSetup | null> {
    const p = new LineProgram(this.bin(), ['-p', ...LINES], { cwd: tmpdir(), own: true });
    try {
      const r = await p.talk<AgentSetup | null>(
        { signal, timeoutMs: 30_000 },
        (send) =>
          send({
            type: 'control_request',
            request_id: 'setup',
            request: { subtype: 'initialize' },
          }),
        (m) =>
          m.type === 'control_response' && obj(m.response).request_id === 'setup'
            ? obj(m.response).subtype === 'success'
              ? setupFrom(obj(obj(m.response).response))
              : null
            : undefined,
      );
      return 'value' in r ? r.value : null;
    } finally {
      await p.stop();
    }
  }

  private args(i: OwnInput): string[] {
    mkdirSync(i.scratch, { recursive: true, mode: 0o700 });
    // In a file: what a program is started with can be read by every other one.
    const connect = join(i.scratch, 'agentycs.json');
    writeFileSync(
      connect,
      JSON.stringify({
        mcpServers: {
          agentycs: {
            type: 'http',
            url: i.tools.url,
            headers: { Authorization: `Bearer ${i.tools.key}` },
          },
        },
      }),
      { mode: 0o600 },
    );
    return [
      '-p',
      ...LINES,
      '--include-partial-messages',
      '--replay-user-messages',
      '--permission-prompt-tool',
      'stdio',
      ...(this.plain
        ? []
        : ['--forward-subagent-text', '--include-hook-events', '--thinking-display', 'summarized']),
      '--mcp-config',
      connect,
      '--allowedTools',
      'mcp__agentycs',
      ...(i.about ? ['--append-system-prompt', i.about] : []),
      ...i.readDirs.flatMap((d) => ['--add-dir', d]),
      ...(i.trusted ? ['--settings', '{"enableAllProjectMcpServers":true}'] : []),
      ...(i.unasked ? ['--allow-dangerously-skip-permissions'] : []),
      ...(i.model ? ['--model', i.model] : []),
      ...(i.effort && !this.plain ? ['--effort', i.effort] : []),
    ];
  }

  async answer(input: OwnInput): Promise<{ provider: string; session?: string }> {
    const args = this.args(input);
    const key = JSON.stringify([args, input.workdir]);
    const warm = {
      chatId: input.chatId,
      ...(input.session && input.stays && !input.beside ? { after: input.session } : {}),
      prompt: '',
      context: '',
    };
    const known = await this.waiting.take(warm, key);
    if (input.signal.aborted) {
      await known?.stop();
      throw new ExecutorError('cancelled', 'cancelled before start');
    }
    const program =
      known ??
      new LineProgram(
        this.bin(),
        [
          ...args,
          ...(input.session ? ['--resume', input.session] : []),
          ...(input.session && input.beside ? ['--fork-session'] : []),
        ],
        { cwd: input.workdir, own: true, env: SAYS_IDLE },
        5000,
      );
    const reader = new ClaudeReader(input.book);
    const mine = randomUUID();
    let begun = false;
    let heard = false;
    let session = input.session;
    let model = input.model;
    let modelRanOut = false;
    let background = 0;
    let tellsState = false;
    let stopping = false;
    let stopTimer: ReturnType<typeof setTimeout> | undefined;
    const ended = new AbortController();
    let send: Send = () => {};
    const control = (request: Json) =>
      send({ type: 'control_request', request_id: randomUUID(), request });
    let mode: string | undefined;
    /** Only what the person allowed on this computer, whoever asks for it. */
    const toMode = (m: string) => {
      if (isUnasked(m) && !input.unasked) {
        reader.notice('That mode is not allowed on this computer yet.', 'info');
        return;
      }
      control({ subtype: 'set_permission_mode', mode: m });
    };
    input.onMode((m) => begun && toMode(m));
    /** What it was told during the answer and has not read yet, by the id of the line. */
    const told = new Map<string, () => void>();
    let closed = false;
    let gaveUp = false;
    let unread: ReturnType<typeof setTimeout> | undefined;
    const tell = (text: string, read: () => void) => {
      if (closed || stopping) return;
      const uuid = randomUUID();
      told.set(uuid, read);
      send({ type: 'user', uuid, message: { role: 'user', content: [{ type: 'text', text }] } });
    };
    const early: Array<[string, () => void]> = [];
    input.onSay?.((text, read) => (begun ? tell(text, read) : void early.push([text, read])));
    const stop = () => {
      stopping = true;
      // It ends its turn itself, so that its session stays whole.
      if (begun) control({ subtype: 'interrupt' });
      stopTimer = setTimeout(() => ended.abort(), begun ? STOP_MS : 0);
    };
    input.signal.addEventListener('abort', stop, { once: true });

    const asked = (m: Json) => {
      const id = str(m.request_id);
      const r = obj(m.request);
      const a = askOf(id, r);
      const respond = (response: Json) => send({ type: 'control_response', response });
      if (!a)
        return respond({
          subtype: 'error',
          request_id: id,
          error: `not supported: ${str(r.subtype)}`,
        });
      void input.book.ask(a.part).then((answer) => {
        if (!answer) return; // withdrawn, or it is over
        const response = a.reply(answer);
        if (response.behavior === 'deny') reader.deny(str(r.tool_use_id));
        respond({ subtype: 'success', request_id: id, response });
      });
    };

    const begin = () => {
      begun = true;
      // A mode of the settings that asks nothing is held back like a chosen one.
      const wanted = input.mode ?? mode;
      const next = wanted && isUnasked(wanted) && !input.unasked ? 'default' : wanted;
      if (next && next !== mode) control({ subtype: 'set_permission_mode', mode: next });
      mode = next;
      send({
        type: 'user',
        uuid: mine,
        message: {
          role: 'user',
          content: [{ type: 'text', text: input.session ? input.prompt : input.whole }],
        },
      });
      for (const [text, read] of early.splice(0)) tell(text, read);
    };

    let result: Json | null = null;
    const r = await program.talk<true>(
      { signal: ended.signal, timeoutMs: OWN_TIMEOUT_MS },
      (s) => {
        send = s;
        send({ type: 'control_request', request_id: 'setup', request: { subtype: 'initialize' } });
      },
      (m) => {
        if (m.type === 'control_response') {
          const res = obj(m.response);
          if (res.request_id !== 'setup' || begun) return undefined;
          if (res.subtype === 'success') {
            const s = setupFrom(obj(res.response));
            mode = s.mode;
            input.onSetup(s);
          }
          begin();
          return undefined;
        }
        if (typeof m.session_id === 'string' && m.session_id && m.session_id !== session) {
          session = m.session_id;
          input.onSession(session);
        }
        if (m.type === 'control_request') return void asked(m);
        if (m.type === 'control_cancel_request') return void input.book.withdraw(str(m.request_id));
        if (m.type === 'user' && m.isReplay && m.uuid === mine) heard = true;
        if (m.type === 'user' && m.isReplay && told.has(str(m.uuid))) {
          told.get(str(m.uuid))!();
          told.delete(str(m.uuid));
          // It came at the very end: the answer goes on with it.
          result = null;
          clearTimeout(unread);
        }
        if (m.type === 'system' && m.subtype === 'background_tasks_changed')
          // A server that it started goes on for as long as the program does.
          background = list(m.tasks).filter((t) => t.task_type !== 'local_bash').length;
        if (m.type === 'system' && m.subtype === 'session_state_changed') {
          tellsState = true;
          if (m.state === 'idle' && result && !told.size) return true;
        }
        if (m.type === 'assistant' && !m.parent_tool_use_id) {
          const id = ModelId.safeParse(obj(m.message).model).data;
          if (id) input.onModel((model = id));
        }
        if (m.type === 'rate_limit_event') {
          const info = obj(m.rate_limit_info);
          modelRanOut = info.status === 'rejected' && isModelWindow(info.rateLimitType, model);
        }
        const usage = usageFromClaudeEvent(m, model);
        if (usage) input.onUsage(usage);
        reader.read(m);
        if (m.type !== 'result') return undefined;
        result = m;
        if (m.is_error || stopping) return true;
        if (told.size) {
          // It reads them next. If not, they are sent as a message of their own.
          clearTimeout(unread);
          unread = setTimeout(() => {
            gaveUp = true;
            ended.abort();
          }, UNREAD_MS);
          return undefined;
        }
        // Helpers in the background still work, and it goes on when they are done.
        return tellsState || background ? undefined : true;
      },
    );
    closed = true;
    input.signal.removeEventListener('abort', stop);
    clearTimeout(stopTimer);
    clearTimeout(unread);
    result = result as Json | null;
    const failed = async (text: string): Promise<never> => {
      await program.stop();
      const c = classifyProviderError(text);
      throw new ExecutorError(
        c.kind,
        text.slice(0, 300),
        c.retryAfterSeconds,
        c.kind === 'usage_limit' && (modelRanOut || isModelLimitText(text, model))
          ? 'limit'
          : input.model && c.kind === 'error' && isUnknownModel(text)
            ? 'unknown'
            : undefined,
      );
    };
    if (stopping) {
      await program.stop();
      throw new ExecutorError('cancelled', 'cancelled');
    }
    if (('value' in r || gaveUp) && result && !result.is_error) {
      // The answer of a command, such as /usage, is only here.
      if (!reader.said && str(result.result).trim())
        input.book.set({ id: 'result', kind: 'text', text: str(result.result) });
      // Its own app must find it free.
      if (input.theirs || gaveUp) await program.stop();
      else await this.waiting.keep(input.chatId, key, session ?? '', program, true);
      return { provider: 'claude-own', ...(session ? { session } : {}) };
    }
    await program.stop();
    if (!('value' in r) && r.why === 'timeout') return failed('nobody answered for a day');
    const text = [
      str(result?.result),
      ...(Array.isArray(result?.errors) ? result.errors.map(String) : []),
      program.stderr,
    ]
      .filter(Boolean)
      .join(' ')
      .trim();
    if (!heard && !result) {
      if (/unknown option/i.test(text) && !this.plain) {
        this.plain = true;
        return this.answer(input);
      }
      // It died while it waited: nobody needs to notice.
      if (known) return this.answer(input);
    }
    if (input.session && /no conversation found/i.test(text)) {
      const { session: _gone, ...anew } = input;
      return this.answer(anew);
    }
    if (program.error)
      throw new ExecutorError(
        program.error.code === 'ENOENT' ? 'unavailable' : 'error',
        `${this.bin()}: ${program.error.message}`,
      );
    return failed(text || `claude exited with code ${program.code}`);
  }
}
