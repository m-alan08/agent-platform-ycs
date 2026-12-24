import {
  type ChatFile,
  MAX_CHAT_TEXT,
  MAX_FILES_PER_MESSAGE,
  MAX_FILE_BYTES,
  detectFile,
} from '@ycs/protocol';
import { api } from './api';

/** "3 KB", "1.2 MB". */
export const fileSize = (n: number) =>
  n < 1000
    ? `${n} B`
    : n < 1e6
      ? `${Math.round(n / 1e3)} KB`
      : n < 1e9
        ? `${(n / 1e6).toFixed(1)} MB`
        : `${(n / 1e9).toFixed(1)} GB`;

/** Text that does not fit in the box becomes a file, whole. Null: it fits. */
export const pastedFile = (before: number, text: string): File | null =>
  before + text.length > MAX_CHAT_TEXT
    ? new File([text], 'Pasted text.txt', { type: 'text/plain' })
    : null;

type Picture = (file: File) => Promise<Blob>;

/**
 * What can be sent of a chosen file, or an error with the reason. The server decides again.
 * A picture that no AI reads, such as an iPhone's, becomes a JPEG where the browser can open it.
 */
export async function prepare(
  file: File,
  already: number,
  toJpeg: Picture = asJpeg,
): Promise<File> {
  if (already >= MAX_FILES_PER_MESSAGE)
    throw new Error(`A message can have ${MAX_FILES_PER_MESSAGE} files.`);
  if (!file.size) throw new Error(`${file.name} is empty.`);
  const tooLarge = () => new Error(`${file.name} is larger than ${MAX_FILE_BYTES / 1e6} MB.`);
  if (file.size > MAX_FILE_BYTES) throw tooLarge();
  // A folder that is dropped here looks like a file until it is read.
  const bytes = await file.arrayBuffer().catch(() => {
    throw new Error(`${file.name} cannot be read.`);
  });
  if (detectFile(new Uint8Array(bytes))) return file;
  if (!file.type.startsWith('image/') && !/\.(heic|heif)$/i.test(file.name))
    throw new Error(`${file.name} is not a kind of file that the AIs can read.`);
  const jpeg = await toJpeg(file).catch(() => {
    throw new Error(`${file.name} cannot be opened here. Send it as JPEG or PNG.`);
  });
  if (jpeg.size > MAX_FILE_BYTES) throw tooLarge();
  return new File([jpeg], `${file.name.replace(/\.[^.]+$/, '')}.jpg`, { type: 'image/jpeg' });
}

const asJpeg: Picture = async (file) => {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    canvas.getContext('2d')!.drawImage(img, 0, 0);
    return await new Promise((resolve, reject) =>
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('no picture'))), 'image/jpeg', 0.9),
    );
  } finally {
    URL.revokeObjectURL(url);
  }
};

/** Sends one file. `fetch` cannot say how far it is, so this does not use the client. */
export function upload(
  file: File,
  me: string,
  onProgress: (share: number) => void,
): { done: Promise<ChatFile>; stop: () => void } {
  const x = new XMLHttpRequest();
  const done = new Promise<ChatFile>((resolve, reject) => {
    x.open(
      'PUT',
      `${api.baseUrl}/files?as=human:${encodeURIComponent(me)}&name=${encodeURIComponent(file.name)}`,
    );
    x.setRequestHeader('Content-Type', 'application/octet-stream');
    if (api.token) x.setRequestHeader('Authorization', `Bearer ${api.token}`);
    else x.withCredentials = true;
    x.upload.onprogress = (e) => e.total && onProgress(e.loaded / e.total);
    x.onload = () => {
      try {
        const r = JSON.parse(x.responseText) as { data?: ChatFile; error?: { message: string } };
        if (r.data) return resolve(r.data);
        reject(new Error(r.error?.message ?? 'It could not be sent.'));
      } catch {
        reject(new Error('It could not be sent.'));
      }
    };
    x.onerror = () => reject(new Error('The connection was lost.'));
    x.send(file);
  });
  return { done, stop: () => x.abort() };
}

export async function download(file: ChatFile): Promise<void> {
  const url = URL.createObjectURL(await api.download(file.id));
  const a = document.createElement('a');
  a.href = url;
  a.download = file.name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
