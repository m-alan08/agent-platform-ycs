/**
 * (1.15.0) What an AI finds beside a chat: every file of it, whoever added it and whichever AI came
 * before, documents also as text, and the whole chat. In a folder of its own and never in the
 * repository, so nothing of it can be committed.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import {
  type ChatFile,
  MAX_ANSWER_FILE_BYTES,
  type Run,
  type RunFiles,
  type RunOutput,
  freeName,
} from '@ycs/protocol';
import { type YcsClient, YcsApiError } from '../index';
import { ExecutorError } from './executor';
import { textOfFile } from './file-text';

export interface ChatFiles {
  dir: string;
  /** What the AI is told: which files there are. Names are other people's text. */
  list: string;
  /** Pictures that came with the last message, for an AI that takes them with the question. */
  images: string[];
  /** The ids behind the names the AI was told. */
  ids: Map<string, string>;
  /** What AIs made in this chat, by its contents. */
  made: Set<string>;
  /** What the person tells all their AIs, and the team every chat of the project. */
  person?: NonNullable<RunFiles['person']>;
  project?: string;
  /** Lines that AIs proposed and people of the project added to its guide. */
  learned?: string[];
  /** This answer may propose one such line. */
  proposes?: boolean;
  /** The hosts of the addresses the person wrote. Absent: the server is older. */
  addresses?: string[];
}

/** Names that an AI's own app would read as its rules, or that would be hidden. */
const safeName = (name: string) =>
  /^\.|^(claude|agents?|gemini|grok|copilot-instructions)(\.[\w-]+)*\.md$|^chat\.md$/i.test(name)
    ? `_${name}`
    : name;

/** Text in the encoding that everything reads. */
function utf8(bytes: Uint8Array): Uint8Array {
  const mark = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' : undefined;
  const big = bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : undefined;
  if (!mark && !big)
    try {
      new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      return bytes;
    } catch {
      /* an old encoding, as Excel on Windows still writes */
    }
  return new TextEncoder().encode(new TextDecoder(mark ?? big ?? 'windows-1252').decode(bytes));
}

export const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

const size = (n: number) =>
  n < 1000 ? `${n} B` : n < 1e6 ? `${Math.round(n / 1e3)} KB` : `${(n / 1e6).toFixed(1)} MB`;

type Fetched = { bytes: Uint8Array; text: Awaited<ReturnType<typeof textOfFile>> };
/** The files of the last answers, newest last, so that each is fetched and read once. */
const lately = new Map<string, Fetched>();
const MAX_LATELY = 60_000_000;

/** What an id stands for never changes, and the server said that this run may have it. */
async function fetched(client: YcsClient, f: ChatFile): Promise<Fetched> {
  const key = `${client.baseUrl} ${f.id}`;
  let one = lately.get(key);
  if (!one) {
    let bytes: Uint8Array;
    try {
      bytes = new Uint8Array(await (await client.download(f.id)).arrayBuffer());
    } catch (e) {
      if (e instanceof YcsApiError && [401, 403].includes(e.status)) throw e;
      throw new ExecutorError('error', `The file ${f.name} could not be fetched. Try again.`);
    }
    // Reading a PDF takes the bytes away.
    one = { bytes, text: await textOfFile(f.kind, bytes.slice()) };
  }
  lately.delete(key);
  lately.set(key, one);
  let room = MAX_LATELY;
  for (const [k, v] of [...lately].reverse())
    if ((room -= v.bytes.length + (v.text?.text?.length ?? 0) * 2) < 0) lately.delete(k);
  return one;
}

/** Null on a server from before 1.15.0, and when there is nothing to put there. */
export async function fetchChatFiles(
  client: YcsClient,
  run: Run,
  dir: string,
  told?: RunFiles,
): Promise<ChatFiles | null> {
  const res =
    told ??
    (await client.runFiles(run.id).catch((e: unknown) => {
      if (e instanceof YcsApiError && e.status === 404) return null;
      throw e;
    }));
  if (!res?.transcript) return null;
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  // The server names the files. Only a plain name is written, in this folder, and never over or
  // through anything that is there already.
  const put = (name: string, data: Uint8Array | string) => {
    if (!name || name !== basename(name) || name === '.' || name === '..' || /[\\\0]/.test(name))
      throw new ExecutorError('forbidden', 'The server named a file that is not a file name.');
    writeFileSync(join(dir, name), data, { flag: 'wx' });
  };

  let room = MAX_ANSWER_FILE_BYTES;
  const left: ChatFile[] = [];
  const fits = new Set(
    [...res.files]
      .reverse()
      .filter((f) => {
        const ok = !left.length && (room -= f.size) >= 0;
        if (!ok) left.push(f);
        return ok;
      })
      .map((f) => f.id),
  );
  const got = new Map(
    res.files.flatMap((f) => (fits.has(f.id) ? [[f.id, fetched(client, f)]] : [])),
  );
  for (const p of got.values()) p.catch(() => {}); // the first that fails is told
  const taken = new Set(['chat.md']);
  const ids = new Map<string, string>();
  const made = new Set<string>();
  const images: string[] = [];
  const lines: string[] = [];
  for (const f of res.files) {
    if (!fits.has(f.id)) continue;
    const { bytes, text } = await got.get(f.id)!;
    const name = freeName(safeName(f.name), taken);
    put(name, f.kind === 'text' ? utf8(bytes) : bytes);
    ids.set(name, f.id);
    if (f.made) made.add(sha256(bytes));
    let also = '';
    if (text?.text) {
      const asText = freeName(`${name}.txt`, taken);
      put(asText, text.text);
      also = `, its text is in "${asText}"`;
    }
    if (f.kind === 'image' && f.asked) images.push(join(dir, name));
    lines.push(
      `- "${name}" (${size(f.size)}, from ${f.from})${also}${text?.note ? `. ${text.note}` : ''}`,
    );
  }
  put('chat.md', res.transcript);
  if (left.length)
    lines.push(
      `- Not here, because together the files are too large: ${left.map((f) => f.name).join(', ')}`,
    );
  return {
    dir,
    list: lines.join('\n'),
    images,
    ids,
    made,
    ...(res.person ? { person: res.person } : {}),
    ...(res.project ? { project: res.project } : {}),
    ...(res.learned?.length ? { learned: res.learned } : {}),
    ...(res.proposes ? { proposes: true } : {}),
    ...(res.addresses ? { addresses: res.addresses } : {}),
  };
}

/** An AI names files; the server knows them by id. A name that was not given is dropped. */
export function withFileIds(output: RunOutput, files: ChatFiles | null): RunOutput {
  if (!output.teamMessages) return output;
  return {
    ...output,
    teamMessages: output.teamMessages.map(({ files: names, ...m }) => {
      const ids = (names ?? []).flatMap((n) => files?.ids.get(n.replace(/^.*[/\\]/, '')) ?? []);
      return ids.length ? { ...m, files: ids } : m;
    }),
  };
}
