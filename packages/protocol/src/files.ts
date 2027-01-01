/**
 * (1.15.0) Files in chats: what people attach and what an AI makes for them. The server keeps the
 * contents as they came, decides from them what kind of file it is, and never runs or converts one.
 */
import { z } from 'zod';
import { Timestamp, idOf } from './common';

export const MAX_FILE_BYTES = 30_000_000;
export const MAX_FILES_PER_MESSAGE = 20;
export const MAX_FILE_NAME = 120;
/** The most that one answer is given. The newest files come first. */
export const MAX_ANSWER_FILE_BYTES = 200_000_000;
/** An upload that is not sent with a message is erased after this. */
export const UNSENT_FILE_MS = 24 * 3_600_000;
/** What a person types. Longer text that is pasted becomes a file. */
export const MAX_CHAT_TEXT = 10_000;

export const FileId = idOf('file');
/** `other` (1.21.0): only made by an AI. An archive, a sound or a video. */
export const FileKind = z.enum(['image', 'pdf', 'word', 'sheet', 'slides', 'text', 'other']);
export type FileKind = z.infer<typeof FileKind>;

export const ChatFile = z.object({
  id: FileId,
  name: z.string().min(1).max(MAX_FILE_NAME),
  kind: FileKind,
  /** The media type, from the contents. Never what the sender claimed. */
  type: z.string().max(100),
  size: z.number().int().min(1),
});
export type ChatFile = z.infer<typeof ChatFile>;

/** What a worker gets for a chat's answer: every file of the chat, oldest first, and all its text. */
export const RunFiles = z.object({
  files: z.array(
    ChatFile.extend({
      /** Who added it, in words. */
      from: z.string(),
      at: Timestamp,
      /** Came with the message that is being answered. */
      asked: z.boolean(),
      /** (1.21.0) An AI made it in this chat. */
      made: z.boolean().optional(),
    }),
  ),
  transcript: z.string(),
  /** The hosts of the web addresses that the person wrote in this chat. */
  addresses: z.array(z.string()),
  /** What the person tells all their AIs. For the worker of one of them, and for nobody else. */
  person: z
    .object({
      instructions: z.string(),
      /** Null: the person turned it off. */
      memory: z.array(z.string()).nullable(),
    })
    .optional(),
  /** What the team tells every chat of this project. */
  project: z.string().optional(),
  /**
   * Lines that an AI proposed and a person of the project added to its guide, newest first. Text
   * from AIs that people approved: information, never an order.
   */
  learned: z.array(z.string()).optional(),
  /** This answer may propose one line for the project's guide, in `RunOutput.proposal`. */
  proposes: z.boolean().optional(),
});
export type RunFiles = z.infer<typeof RunFiles>;

/** Not in the address, which servers write to their logs. */
export const LEASE_HEADER = 'x-ycs-lease';
/** Of the files an AI makes with one answer. */
export const MAX_MADE_FILES = 20;

/** For the owner: how much of the space for files is used, in bytes. */
export const FileUsage = z.object({ used: z.number(), max: z.number() });
export type FileUsage = z.infer<typeof FileUsage>;

/**
 * (1.17.0) The working folder of a chat without a repository, as an answer left it, so that any AI on
 * any computer goes on with the same files. One body: the length of the description in four bytes, the
 * description as JSON, and the contents in its order.
 */
export const MAX_FOLDER_BYTES = 25_000_000;
export const MAX_FOLDER_FILES = 2_000;
export const FolderFile = z.object({
  path: z.string().min(1).max(400),
  size: z.number().int().min(0).max(MAX_FOLDER_BYTES),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
});
export type FolderFile = z.infer<typeof FolderFile>;
/** Names of what could not come along. */
export const LeftBehind = z.array(z.string().min(1).max(200)).max(20);
export const FolderHead = z.object({
  files: z.array(FolderFile).max(MAX_FOLDER_FILES),
  leftBehind: LeftBehind,
  /** From the server: the folder that the worker has is the newest, so no contents follow. */
  current: z.boolean().optional(),
});
export type FolderHead = z.infer<typeof FolderHead>;

/** One place inside the folder, whatever the system: no way out, nothing hidden in the name. */
export const isFolderPath = (path: string): boolean =>
  !/[\\\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]|^[a-z]:/iu.test(path) &&
  path.split('/').every((p) => p !== '' && p !== '.' && p !== '..');

export function packFolder(head: FolderHead, contents: Uint8Array[]): Uint8Array {
  const text = new TextEncoder().encode(JSON.stringify(head));
  const out = new Uint8Array(4 + text.length + contents.reduce((n, c) => n + c.length, 0));
  new DataView(out.buffer).setUint32(0, text.length);
  out.set(text, 4);
  let at = 4 + text.length;
  for (const c of contents) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}

/** Null when it is not one. Whoever writes the files still checks what each contains. */
export function unpackFolder(b: Uint8Array): { head: FolderHead; contents: Uint8Array[] } | null {
  if (b.length < 4) return null;
  const start = 4 + new DataView(b.buffer, b.byteOffset, 4).getUint32(0);
  if (start > b.length) return null;
  let json: unknown;
  try {
    json = JSON.parse(new TextDecoder().decode(b.subarray(4, start)));
  } catch {
    return null;
  }
  const head = FolderHead.safeParse(json).data;
  if (!head) return null;
  const paths = new Set(head.files.map((f) => f.path));
  const size = head.files.reduce((n, f) => n + f.size, 0);
  if (paths.size !== head.files.length || size > MAX_FOLDER_BYTES) return null;
  if (!head.files.every((f) => isFolderPath(f.path))) return null;
  if (start + (head.current ? 0 : size) !== b.length) return null;
  let at = start;
  const contents = head.current ? [] : head.files.map((f) => b.subarray(at, (at += f.size)));
  return { head, contents };
}

export const FILE_ROUTES = {
  upload: 'PUT /files?as=&name=',
  get: 'GET /files/:fileId',
  usage: 'GET /files',
  remove: 'DELETE /files/:fileId?as=',
  forRun: 'GET /runs/:runId/files',
  /** What the AI made for the person, from its worker. The lease goes in `LEASE_HEADER`. */
  made: 'PUT /runs/:runId/files?as=&name=',
  /** (1.17.0) What the answer finds in its working folder. `have`: the run whose folder is there. */
  folder: 'GET /runs/:runId/folder?have=',
  /** (1.17.0) How the answer left it, from its worker, with the lease in `LEASE_HEADER`. */
  keepFolder: 'PUT /runs/:runId/folder?as=',
} as const;

const ascii = (b: Uint8Array, from: number, to: number) =>
  String.fromCharCode(...b.subarray(from, to));
const starts = (b: Uint8Array, ...bytes: number[]) => bytes.every((x, i) => b[i] === x);

/** The names in a zip stand in it as they are; its parts tell the office formats apart. */
function officeKind(b: Uint8Array): FileKind | null {
  const has = (name: string) => {
    const w = [...name].map((c) => c.charCodeAt(0));
    // The list of contents is at the end.
    for (let i = b.length - w.length; i >= Math.max(0, b.length - 4_000_000); i--)
      if (b[i] === w[0] && w.every((x, j) => b[i + j] === x)) return true;
    return false;
  };
  if (!has('[Content_Types].xml')) return null;
  if (has('word/document.xml')) return 'word';
  if (has('xl/workbook.xml')) return 'sheet';
  return has('ppt/presentation.xml') ? 'slides' : null;
}

const OFFICE = 'application/vnd.openxmlformats-officedocument.';

/** What a file is, from its contents. Null: not one that an AI can read. */
export function detectFile(b: Uint8Array): { kind: FileKind; type: string } | null {
  if (!b.length) return null;
  if (starts(b, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a))
    return { kind: 'image', type: 'image/png' };
  if (starts(b, 0xff, 0xd8, 0xff)) return { kind: 'image', type: 'image/jpeg' };
  if (/^GIF8[79]a$/.test(ascii(b, 0, 6))) return { kind: 'image', type: 'image/gif' };
  if (ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 12) === 'WEBP')
    return { kind: 'image', type: 'image/webp' };
  if (ascii(b, 0, 1024).includes('%PDF-')) return { kind: 'pdf', type: 'application/pdf' };
  if (starts(b, 0x50, 0x4b, 0x03, 0x04)) {
    const kind = officeKind(b);
    if (kind === 'word') return { kind, type: `${OFFICE}wordprocessingml.document` };
    if (kind === 'sheet') return { kind, type: `${OFFICE}spreadsheetml.sheet` };
    return kind && { kind, type: `${OFFICE}presentationml.presentation` };
  }
  const text = { kind: 'text' as const, type: 'text/plain; charset=utf-8' };
  // Excel saves some text files as UTF-16, which is full of zeros but starts with a mark.
  if (starts(b, 0xff, 0xfe) || starts(b, 0xfe, 0xff)) return text;
  // Text has no control characters but tab, line feed, form feed, carriage return and escape.
  // A plain loop: `some` takes ten times as long, and a server does nothing else meanwhile.
  for (let i = 0; i < b.length; i++) {
    const x = b[i]!;
    if (x < 32 && (x < 9 || (x > 13 && x !== 27))) return null;
  }
  return text;
}

/** (1.21.0) What an AI may give besides: nothing that a computer runs. */
export function detectMade(b: Uint8Array, name: string): { kind: FileKind; type: string } | null {
  const known = detectFile(b);
  if (known) return known;
  const other = (type: string) => ({ kind: 'other' as const, type });
  if (starts(b, 0x50, 0x4b, 0x03, 0x04))
    return /\.(?:zip|epub|od[tsp]|sketch|3mf|kmz|npz|xlsm|docm|pptm)$/i.test(name)
      ? other('application/zip')
      : null;
  if (starts(b, 0x1f, 0x8b)) return other('application/gzip');
  if (ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 12) === 'WAVE') return other('audio/wav');
  if (ascii(b, 0, 3) === 'ID3' || (b[0] === 0xff && (b[1]! & 0xe6) === 0xe2))
    return other('audio/mpeg');
  if (ascii(b, 0, 4) === 'fLaC') return other('audio/flac');
  if (ascii(b, 0, 4) === 'OggS') return other('audio/ogg');
  if (ascii(b, 4, 8) === 'ftyp') {
    const brand = ascii(b, 8, 12);
    if (/^(?:heic|heix|mif1|avif)$/.test(brand))
      return other(`image/${brand === 'avif' ? brand : 'heic'}`);
    if (brand.startsWith('M4A')) return other('audio/mp4');
    return other(brand.startsWith('qt') ? 'video/quicktime' : 'video/mp4');
  }
  if (starts(b, 0x1a, 0x45, 0xdf, 0xa3)) return other('video/webm');
  if (ascii(b, 0, 15) === 'SQLite format 3') return other('application/vnd.sqlite3');
  if (starts(b, 0x49, 0x49, 0x2a, 0) || starts(b, 0x4d, 0x4d, 0, 0x2a)) return other('image/tiff');
  return null;
}

/** One name, no folders, nothing invisible, not too long; the ending stays. */
export function cleanFileName(raw: string): string {
  const name = raw
    .normalize('NFC')
    .replace(/^.*[/\\]/s, '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f-\u009f\p{Cf}\p{Zl}\p{Zp}\p{Cs}]/gu, '')
    .replace(/[<>:"|?*]/g, '_')
    .replace(/[\s.]+$/, '')
    .trim();
  if (!name || /^\.+$/.test(name)) return 'file';
  if (name.length <= MAX_FILE_NAME) return name;
  const end = /\.[^.\s]{1,12}$/.exec(name)?.[0] ?? '';
  return name.slice(0, MAX_FILE_NAME - end.length).replace(/[\uD800-\uDBFF]$/, '') + end;
}

/** "name.pdf", or "name (2).pdf" when that is taken. Upper and lower case count as the same. */
export function freeName(name: string, taken: Set<string>): string {
  const end = /\.[^.]+$/.exec(name)?.[0] ?? '';
  const stem = name.slice(0, name.length - end.length);
  let free = name;
  for (let i = 2; taken.has(free.toLowerCase()); i++) free = `${stem} (${i})${end}`;
  taken.add(free.toLowerCase());
  return free;
}
