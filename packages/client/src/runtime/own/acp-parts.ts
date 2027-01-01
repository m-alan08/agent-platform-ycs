/**
 * (1.19.0) What a program says over the Agent Client Protocol, as parts of a chat, and its questions
 * as questions to the person. Gemini's and Grok's own additions to the protocol are read here too:
 * tried with agy 1.6.4 and grok 1.0.116.
 */
import type { AskAnswer, AskOption, AskQuestion, PartFile, PartOf } from '@ycs/protocol';
import type { PartBook } from './book';
import { commandTitle } from './command';
import { hookStopped } from './program';

export type Json = Record<string, unknown>;
export const str = (v: unknown) => (typeof v === 'string' ? v : '');
export const obj = (v: unknown): Json =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {};
export const list = (v: unknown): Json[] => (Array.isArray(v) ? v.map(obj) : []);
/** The first of these that is text and not empty. */
const first = (from: Json, ...keys: string[]) => keys.map((k) => str(from[k])).find(Boolean) ?? '';

type Act = PartOf<'tool'>['act'];
type Todo = PartOf<'todo'>['items'];

const linesOf = (s: string) => {
  const all = s.replace(/\r\n/g, '\n').split('\n');
  if (all.at(-1) === '') all.pop();
  return all;
};

/** So many lines of both, multiplied, are still compared one by one. */
const COMPARED = 4_000_000;
const AROUND = 3;

/** The changes from one text to the other, as hunks that begin at these lines. */
export function hunksOf(before: string, after: string, oldAt = 1, newAt = 1): string[] {
  const a = linesOf(before);
  const b = linesOf(after);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let end = 0;
  while (
    end < a.length - start &&
    end < b.length - start &&
    a[a.length - 1 - end] === b[b.length - 1 - end]
  )
    end++;
  const x = a.slice(start, a.length - end);
  const y = b.slice(start, b.length - end);
  const rows: string[] = a.slice(0, start).map((l) => ` ${l}`);
  if (x.length * y.length > COMPARED) rows.push(...x.map((l) => `-${l}`), ...y.map((l) => `+${l}`));
  else {
    // How many lines are the same in both from here on.
    const wide = y.length + 1;
    const same = new Uint32Array((x.length + 1) * wide);
    for (let i = x.length - 1; i >= 0; i--)
      for (let j = y.length - 1; j >= 0; j--)
        same[i * wide + j] =
          x[i] === y[j]
            ? same[(i + 1) * wide + j + 1]! + 1
            : Math.max(same[(i + 1) * wide + j]!, same[i * wide + j + 1]!);
    for (let i = 0, j = 0; i < x.length || j < y.length;)
      if (i < x.length && j < y.length && x[i] === y[j]) {
        rows.push(` ${x[i++]}`);
        j++;
      } else if (
        i < x.length &&
        (j >= y.length || same[(i + 1) * wide + j]! >= same[i * wide + j + 1]!)
      )
        rows.push(`-${x[i++]}`);
      else rows.push(`+${y[j++]}`);
  }
  rows.push(...a.slice(a.length - end).map((l) => ` ${l}`));

  const out: string[] = [];
  let [o, n] = [oldAt, newAt];
  for (let i = 0; i < rows.length;) {
    let next = i;
    while (next < rows.length && rows[next]!.startsWith(' ')) next++;
    if (next === rows.length) break;
    const from = Math.max(i, next - AROUND);
    [o, n] = [o + from - i, n + from - i];
    // Until there are more unchanged lines than two hunks would show between them.
    let to = next;
    for (let quiet = 0, k = next; k < rows.length && quiet <= 2 * AROUND; k++) {
      quiet = rows[k]!.startsWith(' ') ? quiet + 1 : 0;
      if (!quiet) to = k + 1;
    }
    const hunk = rows.slice(from, Math.min(rows.length, to + AROUND));
    const olds = hunk.filter((l) => !l.startsWith('+')).length;
    const news = hunk.filter((l) => !l.startsWith('-')).length;
    out.push(`@@ -${olds ? o : o - 1},${olds} +${news ? n : n - 1},${news} @@`, ...hunk);
    [o, n] = [o + olds, n + news];
    i = from + hunk.length;
  }
  return out;
}

/** The changes to files, from the diffs of a tool. */
export function filesOf(content: unknown): PartFile[] {
  return list(content).flatMap((c) => {
    if (c.type !== 'diff' || !str(c.path)) return [];
    // Grok gives only the piece that changed, and says where it is.
    const pieces = list(obj(c._meta).details);
    const diff = pieces.length
      ? pieces.flatMap((d) =>
          hunksOf(
            str(d.old_string),
            str(d.new_string),
            Number(d.old_line) || 1,
            Number(d.new_line) || 1,
          ),
        )
      : hunksOf(str(c.oldText), str(c.newText));
    if (!diff.length) return [];
    return [
      {
        path: str(c.path).slice(0, 1000),
        diff: diff.join('\n'),
        added: diff.filter((l) => l.startsWith('+')).length,
        removed: diff.filter((l) => l.startsWith('-')).length,
      },
    ];
  });
}

const nameOf = (t: Json) =>
  str(t.name) || str(obj(obj(t._meta)['x.ai/tool']).name) || str(t.title) || 'tool';

/** The server and the tool, of a tool of an MCP server. */
function mcpOf(raw: Json): { server: string; tool: string; input: unknown } | null {
  if (str(raw.ServerName) && str(raw.ToolName))
    return { server: str(raw.ServerName), tool: str(raw.ToolName), input: raw.Arguments };
  const m = /^(.+?)__(.+)$/.exec(str(raw.tool_name));
  return m && { server: m[1]!, tool: m[2]!, input: raw.tool_input };
}

/** Our own tools. The person agreed to them with the program. */
export const isOurs = (call: Json) => mcpOf(obj(call.rawInput))?.server === 'agentycs';

const isHelper = (name: string, raw: Json) =>
  raw.variant === 'Task' || name === 'spawn_subagent' || name === 'invoke_subagent';

const commandOf = (t: Json) => first(obj(t.rawInput), 'command', 'CommandLine');

/** What a tool does and with what, in one line, and what went in when that is worth more than that. */
export function describeCall(
  t: Json,
  /** Its command as it was said first: a hook may have changed it since. */
  written?: string,
): { act: Act; title: string; input?: string } {
  const raw = obj(t.rawInput);
  const name = nameOf(t);
  const text = (v: unknown) => {
    const s = typeof v === 'string' ? v : JSON.stringify(v, null, 2);
    return s && s !== '{}' ? { input: s } : {};
  };
  const command = commandOf(t);
  if (command)
    return {
      act: 'code',
      title: first(raw, 'description', 'toolSummary') || commandTitle(command, { written }),
      input: command,
    };
  const mcp = mcpOf(raw);
  if (mcp) return { act: 'other', title: `${mcp.server}: ${mcp.tool}`, ...text(mcp.input) };
  if (isHelper(name, raw))
    return {
      act: 'helper',
      title: first(raw, 'description', 'Role') || name,
      ...text(first(raw, 'prompt', 'Prompt')),
    };
  const url = first(raw, 'url', 'Url', 'URL');
  if (url) return { act: 'page', title: url };
  const path =
    str(list(t.locations)[0]?.path) ||
    first(raw, 'file_path', 'Path', 'target_file', 'target_directory', 'path');
  if (t.kind === 'edit' || list(t.content).some((c) => c.type === 'diff'))
    return { act: 'file', title: path || str(t.title) || name };
  const pattern = first(raw, 'pattern', 'Pattern');
  if (pattern) return { act: 'read', title: pattern, ...(path ? { input: path } : {}) };
  const query = first(raw, 'query', 'Query', 'searchTerm');
  if (query) return { act: 'search', title: query };
  if (path && (t.kind === 'read' || t.kind === 'search' || !t.kind))
    return { act: 'read', title: path };
  return { act: 'other', title: str(t.title) || name, ...text(raw) };
}

/** What came out of a tool. */
function outputOf(t: Json): string {
  const raw = t.rawOutput;
  const more = obj(raw);
  if (more.type === 'MCP') {
    const out = Object.values(obj(more.output)).find((v) => typeof v === 'string');
    if (out !== undefined) return str(out);
  }
  if (more.type === 'SubagentCompleted') return str(more.output);
  const said = list(t.content)
    .map((c) => {
      const inside = obj(c.content);
      if (c.type !== 'content') return '';
      return inside.type === 'text'
        ? str(inside.text)
        : inside.type === 'image'
          ? '[Picture]'
          : str(inside.uri) || `[${str(inside.type)}]`;
    })
    .filter(Boolean)
    .join('\n');
  const text = said || str(raw) || str(more.output) || str(more.message);
  // Around the output of a command agy says what the state says already.
  return typeof more.exit_code === 'number'
    ? text.replace(/^Command exited with code -?\d+\.\s*(?:Command output:\r?\n)?/, '')
    : text;
}

/** Shown as something else than a tool. */
const HIDDEN = new Set([
  'ask_question',
  'ask_user_question',
  'enter_plan_mode',
  'exit_plan_mode',
  'todo_write',
  'update_steps',
]);

/** What Grok says about itself, and what another line says too. */
const QUIET = new Set([
  'agent_message_chunk',
  'available_commands_update',
  'background_tasks',
  'config_option_update',
  'current_mode_update',
  'hook_run_started',
  'interaction_resolved',
  'last_turn_summary',
  'model_changed',
  'pending_interaction',
  'response_completed',
  'session_info_update',
  'session_summary_generated',
  'subagent_finished',
  'subagent_progress',
  'subagent_spawned',
  'task_backgrounded',
  'task_completed',
  'tool_call_delta_chunk',
  'turn_completed',
  'usage_update',
  'user_message_chunk',
]);
const QUIET_METHODS =
  /^x\.ai\/(announcement|fs|fs_notify|git|leader|mcp|mcp_\w+|queue|search|session|sessions)(\/|$)|^elicitation\/complete$|^\$\//;

const stateOf = (s: unknown): Todo[number]['state'] =>
  s === 'in_progress'
    ? 'now'
    : ['completed', 'done', 'cancelled', 'skipped'].includes(str(s))
      ? 'done'
      : 'open';

/** Turns the lines of one answer into parts. */
export class AcpReader {
  private tools = new Map<string, Json>();
  private denied = new Set<string>();
  private written = new Map<string, string>();
  /** By session: the text that is being written. */
  private writing = new Map<string, { id: string; kind: string; from: number }>();
  private count = 0;
  /** Sessions and conversations of helpers, and the tool that started each. */
  private helpers = new Map<string, string>();
  /** Helpers of Grok that still work. */
  private working = new Set<string>();
  /** It goes on by itself when these are done. */
  private waking = new Set<string>();
  private listed = false;
  /** It said something to the person. */
  said = false;

  constructor(
    private book: Pick<PartBook, 'set' | 'append' | 'settle' | 'update' | 'get'>,
    private session: string,
  ) {}

  deny = (toolCallId: string) => void this.denied.add(toolCallId);
  get denials() {
    return this.denied.size;
  }
  /** Something in the background is not done yet, or is about to be told to the AI. */
  get busy() {
    return this.working.size > 0 || this.waking.size > 0;
  }
  /** All of it is done, but the AI has said nothing about it yet. */
  get wakes() {
    return !this.working.size && this.waking.size > 0;
  }

  notice(text: string, level: PartOf<'notice'>['level'], id?: string, data?: unknown) {
    this.book.set({
      id: id ?? `notice:${++this.count}`,
      kind: 'notice',
      level,
      text: text.slice(0, 4000),
      ...(data === undefined ? {} : { data: JSON.stringify(data, null, 2).slice(0, 20_000) }),
    });
  }

  private under(session: string) {
    const parent = session === this.session ? undefined : this.helpers.get(session);
    return parent ? { parent } : {};
  }

  /** The text that was being written is whole. */
  private settle(session: string) {
    const w = this.writing.get(session);
    if (!w) return;
    this.writing.delete(session);
    if (w.kind === 'thinking')
      this.book.update(w.id, 'thinking', { seconds: Math.round((Date.now() - w.from) / 1000) });
    this.book.settle(w.id);
  }

  private write(session: string, kind: 'text' | 'thinking', u: Json) {
    const c = obj(u.content);
    const text = c.type === 'text' ? str(c.text) : c.type === 'image' ? '[Picture]' : str(c.uri);
    const w = this.writing.get(session);
    // Only agy names its messages: a thought and what is said after it have the same name.
    const named = str(u.messageId) && `${kind}:${session}:${str(u.messageId)}`;
    const id = named || (w?.kind === kind ? w.id : `${kind}:${++this.count}`);
    if (w && w.id !== id) this.settle(session);
    if (this.book.get(id)) {
      if (!this.writing.has(session)) this.writing.set(session, { id, kind, from: Date.now() });
      return this.book.append(id, 'text', text);
    }
    const start = text.replace(/^[\r\n]+/, '');
    if (!start) return;
    this.book.set({ id, kind, text: '', ...this.under(session) });
    this.book.append(id, 'text', start);
    this.writing.set(session, { id, kind, from: Date.now() });
    if (kind === 'text' && session === this.session) this.said = true;
  }

  private todo(items: Json[], text: string) {
    if (!items.length) return;
    this.book.set({
      id: 'todo',
      kind: 'todo',
      items: items
        .slice(0, 200)
        .map((t) => ({ text: str(t[text]).slice(0, 1000), state: stateOf(t.status) })),
    });
  }

  /** The next helper that has no session yet. */
  private startedBy(session: string, title = '') {
    if (this.helpers.has(session)) return;
    const free = [...this.tools].filter(
      ([id, t]) => isHelper(nameOf(t), obj(t.rawInput)) && ![...this.helpers.values()].includes(id),
    );
    const it = free.find(([, t]) => title && describeCall(t).title === title) ?? free[0];
    if (it) this.helpers.set(session, it[0]);
  }

  private tool(session: string, u: Json) {
    const id = str(u.toolCallId);
    if (!id) return;
    this.settle(session);
    // agy's helpers say theirs in the same session, with their own conversation before the number.
    const helper = /^([^:]+):./.exec(id)?.[1];
    if (helper) this.startedBy(helper);
    const old = this.tools.get(id);
    // Only what changed comes again. Its first name is its name, later ones are titles.
    const t: Json = { ...old, ...u, name: old ? nameOf(old) : nameOf(u) };
    this.tools.set(id, t);
    const name = str(t.name);
    if (name === 'todo_write') this.listed = true;
    if (name === 'update_steps') this.todo(list(obj(t.rawInput).steps), 'title');
    if (HIDDEN.has(name)) return;
    if (!this.written.has(id) && commandOf(t)) this.written.set(id, commandOf(t));
    const { act, title, input } = describeCall(t, this.written.get(id));
    const before = this.book.get(id);
    const was = before?.kind === 'tool' ? before : undefined;
    const raw = obj(t.rawOutput);
    const failed =
      u.status === 'failed' ||
      (u.status === 'completed' && typeof raw.exit_code === 'number' && raw.exit_code !== 0);
    // Before it has a state, Grok says there what it will do.
    const files = u.status === 'completed' ? filesOf(t.content) : [];
    const output = u.status && !files.length ? outputOf(t) : (was?.output ?? '');
    // A helper in the background: Grok calls its start done.
    const goesOn = act === 'helper' && !!obj(t.rawInput).run_in_background;
    const state = failed
      ? this.denied.has(id)
        ? 'denied'
        : 'failed'
      : u.status === 'completed' && !goesOn
        ? 'done'
        : (was?.state ?? 'running');
    this.book.set({
      id,
      kind: 'tool',
      name: name.slice(0, 300),
      act,
      title,
      ...(input ? { input } : {}),
      state,
      ...(output ? { output } : {}),
      ...(files.length ? { files } : was?.files ? { files: was.files } : {}),
      ...(helper && this.helpers.get(helper)
        ? { parent: this.helpers.get(helper)! }
        : this.under(session)),
    });
  }

  private helperDone(u: Json) {
    const session = str(u.child_session_id) || str(u.subagent_id);
    this.working.delete(session);
    if (u.will_wake) this.waking.add(`subagent-completed-${str(u.subagent_id)}`);
    this.settle(session);
    const id = this.helpers.get(session);
    const p = id && this.book.get(id);
    if (p && p.kind === 'tool' && p.state === 'running')
      this.book.update(id, 'tool', {
        state: u.status === 'completed' ? 'done' : u.status === 'cancelled' ? 'stopped' : 'failed',
        ...(str(u.output) || str(u.error) ? { output: str(u.output) || str(u.error) } : {}),
      });
  }

  /** What only Grok says. */
  private more(session: string, u: Json) {
    const what = str(u.sessionUpdate);
    if (what === 'subagent_spawned') {
      const child = str(u.child_session_id);
      this.working.add(child);
      this.startedBy(child, str(u.description));
    } else if (what === 'subagent_finished') this.helperDone(u);
    else if (what === 'turn_completed' && session === this.session) {
      // Several may be told to the AI at once.
      if (this.waking.has(str(u.prompt_id)) && !this.working.size) this.waking.clear();
      this.settle(session);
    } else if (what === 'retry_state') {
      if (u.type === 'retrying')
        this.notice(
          // It names 15 tries, but gives up sooner when it is asked too often.
          u.error_type === 'rate_limited' || /\b429\b/.test(str(u.reason))
            ? 'Too many requests. Trying again'
            : `Trying again (${Number(u.attempt)} of ${Number(u.max_retries)})`,
          'info',
          'retry',
        );
    } else if (what === 'hook_execution') {
      const bad = list(u.runs).filter((r) => obj(r.status).status !== 'success');
      const no = bad.map((r) => obj(r.status)).find((s) => /block|den|reject/.test(str(s.status)));
      if (no && u.event_name === 'user_prompt_submit')
        this.notice(hookStopped('message', first(no, 'reason', 'message', 'error')), 'info');
      else if (bad.length) this.notice(`Hook ${str(u.event_name)}`, 'detail', undefined, bad);
      if (no && u.event_name === 'pre_tool_use') {
        // It names the tool, not the call: the last one that is not over.
        const id = [...this.tools].findLast(([id, t]) => {
          const p = this.book.get(id);
          return nameOf(t) === u.tool_name && p?.kind === 'tool' && p.state === 'running';
        })?.[0];
        if (id) this.deny(id);
      }
    } else if (/compact/.test(what))
      this.notice(
        /complet|done|finish/.test(what)
          ? 'Compacted the conversation'
          : 'Compacting the conversation',
        'info',
        'compact',
      );
    else if (what && !QUIET.has(what)) this.notice(what, 'detail', `detail:${what}`, u);
  }

  /** Something that it says by itself: nobody has to answer it. */
  read(m: Json): void {
    const params = obj(m.params);
    const u = obj(params.update);
    const method = str(m.method).replace(/^_/, '');
    const session = str(params.sessionId) || this.session;
    if (obj(params._meta).isReplay || obj(u._meta).isReplay) return;
    if (method !== 'session/update') {
      if (u.sessionUpdate) return this.more(session, u);
      if (method && !QUIET_METHODS.test(method))
        this.notice(method, 'detail', `detail:${method}`, params);
      return;
    }
    // Of a session that is not ours, nor of a helper of ours.
    if (session !== this.session && !this.helpers.has(session)) return;
    switch (u.sessionUpdate) {
      case 'agent_message_chunk':
        return this.write(session, 'text', u);
      case 'agent_thought_chunk':
        return this.write(session, 'thinking', u);
      case 'tool_call':
      case 'tool_call_update':
        return this.tool(session, u);
      case 'plan':
        // Grok repeats an earlier list after every answer.
        if (session === this.session && (this.listed || !str(obj(params._meta).eventId)))
          this.todo(list(u.entries), 'content');
        return;
      default:
        return this.more(session, u);
    }
  }
}

/** A question of the program, and how the person's answer goes back. */
export interface Asked {
  part: Omit<PartOf<'ask'>, 'kind' | 'state' | 'at'>;
  /** Null: nobody can answer it any more. */
  reply: (a: AskAnswer | null) => Json;
  /** A tool that must not run after this answer. */
  denies: (a: AskAnswer) => string | undefined;
}

const QUESTION: Record<Act, (title: string) => string> = {
  code: () => 'Run this command?',
  file: (t) => `Change ${t}?`,
  read: (t) => `Read ${t}?`,
  page: (t) => `Open ${t}?`,
  search: (t) => `Search for ${t}?`,
  helper: (t) => `Start a helper: ${t}?`,
  other: (t) => `Use ${t}?`,
};

/** What would change, before it is done. */
function changeOf(call: Json): string {
  const files = filesOf(call.content);
  if (files.length) return files.map((f) => f.diff).join('\n');
  const raw = obj(call.rawInput);
  const edits = Array.isArray(raw.Edits) ? list(raw.Edits) : raw.Target !== undefined ? [raw] : [];
  return edits.length
    ? edits.flatMap((e) => hunksOf(str(e.Target), str(e.Replacement)).slice(1)).join('\n')
    : first(raw, 'Content', 'content');
}

function permission(id: string, p: Json, known?: Json): Asked {
  const call: Json = { ...known, ...obj(p.toolCall) };
  const { act, title, input } = describeCall(call);
  const options = list(p.options).slice(0, 20);
  const kinds = new Map(
    options.map((o): [string, AskOption['kind']] => [
      str(o.optionId),
      /^reject|deny/.test(str(o.kind)) ? 'no' : /always/.test(str(o.kind)) ? 'always' : 'yes',
    ]),
  );
  const detail = act === 'file' ? changeOf(call) : (input ?? '');
  return {
    part: {
      id,
      about: 'tool',
      title: QUESTION[act](title).slice(0, 4000),
      ...(detail ? { detail: detail.slice(0, 50_000) } : {}),
      options: options.map((o) => ({
        id: str(o.optionId),
        label: (str(o.name) || str(o.optionId)).replace(/^[a-z]/, (c) => c.toUpperCase()),
        kind: kinds.get(str(o.optionId))!,
      })),
    },
    reply: (a) => ({
      outcome:
        a?.option && kinds.has(a.option)
          ? { outcome: 'selected', optionId: a.option }
          : { outcome: 'cancelled' },
    }),
    denies: (a) =>
      !a.option || kinds.get(a.option) === 'no' ? str(call.toolCallId) || undefined : undefined,
  };
}

/** The choices of a field of a form, in each way in which the protocol can say them. */
function choicesOf(f: Json): AskQuestion['choices'] {
  const from = f.type === 'array' ? obj(f.items) : f;
  const said = [from.oneOf, from.anyOf].find(Array.isArray);
  const all = said
    ? list(said).map((c) => ({ id: String(c.const), label: str(c.title) || String(c.const) }))
    : Array.isArray(from.enum)
      ? from.enum.map((c, i) => ({
          id: String(c),
          label: str((from.enumNames as unknown[] | undefined)?.[i]) || String(c),
        }))
      : undefined;
  return all?.slice(0, 100).map((c) => ({ ...c, label: c.label.slice(0, 300) }));
}

function form(id: string, p: Json): Asked {
  const schema = obj(p.requestedSchema);
  const every = Object.entries(obj(schema.properties)).map(([k, f]): [string, Json] => [k, obj(f)]);
  const has = (k: string) => every.some(([x]) => x === k);
  // agy asks for an answer of one's own in a field beside the choices.
  const isOther = (k: string) => k.endsWith('_other') && has(k.slice(0, -'_other'.length));
  const fields = every.filter(([k]) => !isOther(k)).slice(0, 50);
  const required = Array.isArray(schema.required) ? schema.required : [];
  const url = p.mode === 'url' ? str(p.url) : '';
  const isChoice = fields.length > 0 && fields.every(([k]) => has(`${k}_other`));
  const questions = fields.map(([k, f], i): AskQuestion => {
    const choices = choicesOf(f);
    const t = str(f.type);
    return {
      id: `f${i}`,
      text: str(f.title) || k,
      ...(str(f.description) ? { header: str(f.description).slice(0, 300) } : {}),
      ...(choices
        ? { choices }
        : {
            type:
              t === 'boolean' ? 'yes_no' : t === 'number' || t === 'integer' ? 'number' : 'text',
          }),
      ...(t === 'array' ? { many: true } : {}),
      ...(has(`${k}_other`) ? { other: true } : {}),
      ...(required.includes(k) || isChoice ? {} : { optional: true }),
    };
  });
  return {
    part: {
      id,
      about: isChoice ? 'choice' : 'form',
      title:
        isChoice && questions.length === 1
          ? questions[0]!.text
          : isChoice
            ? 'A few questions'
            : str(p.message) || 'A connector asks something',
      ...(url ? { detail: url } : {}),
      ...(isChoice
        ? {}
        : {
            options: [
              { id: 'yes', label: url ? 'Done' : 'Send', kind: 'yes' },
              { id: 'no', label: 'Decline', kind: 'no' },
            ],
          }),
      ...(questions.length ? { questions } : {}),
    },
    reply: (a) => {
      if (!a) return { action: 'cancel' };
      if (a.option === 'no') return { action: 'decline' };
      const content = Object.fromEntries(
        fields.flatMap(([k, f], i): Array<[string, unknown]> => {
          const got = (a.answers?.[`f${i}`] ?? []).filter((v) => v !== '');
          if (!got.length) return [];
          const known = new Set(choicesOf(f)?.map((c) => c.id));
          const chosen = known.size ? got.filter((v) => known.has(v)) : got;
          const own = known.size ? got.filter((v) => !known.has(v)) : [];
          const one = chosen[0];
          const value =
            f.type === 'array'
              ? chosen
              : one === undefined
                ? undefined
                : f.type === 'boolean'
                  ? one === 'yes'
                  : f.type === 'number' || f.type === 'integer'
                    ? Number(one)
                    : one;
          return [
            ...(value === undefined || (f.type === 'array' && !chosen.length)
              ? []
              : [[k, value] as [string, unknown]]),
            ...(own.length && has(`${k}_other`)
              ? [[`${k}_other`, own.join(', ')] as [string, unknown]]
              : []),
          ];
        }),
      );
      return isChoice && !Object.keys(content).length
        ? { action: 'decline' }
        : { action: 'accept', ...(url ? {} : { content }) };
    },
    denies: () => undefined,
  };
}

function choice(id: string, p: Json): Asked {
  const asked = list(p.questions).slice(0, 50);
  return {
    part: {
      id,
      about: 'choice',
      title: asked.length === 1 ? str(asked[0]!.question) : 'A few questions',
      questions: asked.map((q, i) => ({
        id: `q${i}`,
        text: str(q.question),
        choices: list(q.options)
          .slice(0, 100)
          .map((o, n) => ({
            id: `o${n}`,
            label: str(o.label).slice(0, 300),
            ...(str(o.description) || str(o.preview)
              ? {
                  hint: [str(o.description), str(o.preview)]
                    .filter(Boolean)
                    .join('\n\n')
                    .slice(0, 2000),
                }
              : {}),
          })),
        ...(q.multiSelect ? { many: true } : {}),
        other: true,
      })),
    },
    reply: (a) => {
      const answers = Object.fromEntries(
        asked.flatMap((q, i) => {
          const got = (a?.answers?.[`q${i}`] ?? []).filter(Boolean).map((x) => {
            const o = /^o(\d+)$/.exec(x) && list(q.options)[Number(x.slice(1))];
            return o ? str(o.label) : x;
          });
          return got.length ? [[str(q.question), got]] : [];
        }),
      );
      return Object.keys(answers).length
        ? { outcome: 'accepted', answers }
        : { outcome: 'cancelled' };
    },
    denies: () => undefined,
  };
}

const plan = (id: string, p: Json): Asked => ({
  part: {
    id,
    about: 'plan',
    title: 'Go ahead with this plan?',
    ...(str(p.planContent) ? { detail: str(p.planContent).slice(0, 100_000) } : {}),
    options: [
      { id: 'yes', label: 'Yes, go ahead', kind: 'yes' },
      { id: 'no', label: 'Keep planning', kind: 'no' },
    ],
  },
  reply: (a) => ({ outcome: a?.option === 'yes' ? 'approved' : a ? 'rejected' : 'cancelled' }),
  denies: () => undefined,
});

/** Null: nothing that a person could answer. */
export function askOfAcp(m: Json, known?: Json): Asked | null {
  const p = obj(m.params);
  const id = `ask:${String(m.id)}`;
  switch (str(m.method).replace(/^_/, '')) {
    case 'session/request_permission':
      return permission(id, p, known);
    case 'elicitation/create':
      return form(id, p);
    case 'x.ai/ask_user_question':
      return choice(id, p);
    case 'x.ai/exit_plan_mode':
      return plan(id, p);
    default:
      return null;
  }
}
