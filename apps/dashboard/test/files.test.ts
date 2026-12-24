import { MAX_CHAT_TEXT, MAX_FILES_PER_MESSAGE, MAX_FILE_BYTES } from '@ycs/protocol';
import { describe, expect, it } from 'vitest';
import { fileSize, pastedFile, prepare } from '../src/lib/files';

const file = (name: string, body: BlobPart, type = '') => new File([body], name, { type });
const program = new Uint8Array([0x4d, 0x5a, 0, 0, 1]);

describe('a file that is chosen', () => {
  it('is taken as it is when an AI can read it', async () => {
    const f = file('a.md', '# Hi');
    expect(await prepare(f, 0)).toBe(f);
  });
  it('is refused with the reason', async () => {
    const no = (f: File, already = 0) => expect(prepare(f, already)).rejects;
    await no(file('a.txt', '')).toThrow('a.txt is empty.');
    await no(file('a.pdf', program)).toThrow('a.pdf is not a kind of file');
    await no(file('a.txt', new Uint8Array(MAX_FILE_BYTES + 1))).toThrow('larger than 30 MB');
    await no(file('a.txt', 'x'), MAX_FILES_PER_MESSAGE).toThrow('20 files');
  });
  it('becomes a JPEG when it is an iPhone picture, or says what to do', async () => {
    const heic = file('IMG_1.HEIC', program);
    const f = await prepare(heic, 0, () => Promise.resolve(new Blob(['jpeg'])));
    expect([f.name, f.type]).toEqual(['IMG_1.jpg', 'image/jpeg']);
    await expect(prepare(heic, 0, () => Promise.reject(new Error('no')))).rejects.toThrow(
      'IMG_1.HEIC cannot be opened here. Send it as JPEG or PNG.',
    );
  });
});

describe('long pasted text', () => {
  it('becomes a file only when the box cannot hold it', async () => {
    expect(pastedFile(0, 'x'.repeat(MAX_CHAT_TEXT))).toBeNull();
    const f = pastedFile(1, 'x'.repeat(MAX_CHAT_TEXT))!;
    expect((await f.text()).length).toBe(MAX_CHAT_TEXT);
  });
});

it('says a size in a few characters', () => {
  expect([1, 3200, 1_250_000].map(fileSize)).toEqual(['1 B', '3 KB', '1.3 MB']);
});
