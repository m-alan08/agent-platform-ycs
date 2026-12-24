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
export const FileKind = z.enum(['image', 'pdf', 'word', 'sheet', 'slides', 'text']);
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
});
export type RunFiles = z.infer<typeof RunFiles>;

/** Not in the address, which servers write to their logs. */
export const LEASE_HEADER = 'x-ycs-lease';
/** Of the files an AI makes with one answer. */
export const MAX_MADE_FILES = 20;

/** For the owner: how much of the space for files is used, in bytes. */
export const FileUsage = z.object({ used: z.number(), max: z.number() });
export type FileUsage = z.infer<typeof FileUsage>;

export const FILE_ROUTES = {
  upload: 'PUT /files?as=&name=',
  get: 'GET /files/:fileId',
  usage: 'GET /files',
  remove: 'DELETE /files/:fileId?as=',
  forRun: 'GET /runs/:runId/files',
  /** What the AI made for the person, from its worker. The lease goes in `LEASE_HEADER`. */
  made: 'PUT /runs/:runId/files?as=&name=',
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
