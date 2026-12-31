/**
 * Files in chats (1.15.0) against a real backend: what is accepted, what it is taken for, who can
 * read it, and when it is erased.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { zipSync, strToU8 } from 'fflate';
import { MAX_FILE_BYTES, cleanFileName, detectFile, newId } from '../packages/protocol/src';
import { addMember, createWorkspace, issueCredential } from '../packages/storage/src';
import { type YcsApiError, YcsClient } from '../packages/client/src';
import { uploadFile } from '../packages/backend/src/services/files';
import { startServer } from '../packages/backend/test/helpers';
import { prepare } from '../apps/dashboard/src/lib/files';

const bytes = (s: string) => new TextEncoder().encode(s);
const office = (part: string) =>
  zipSync({ '[Content_Types].xml': strToU8('<Types/>'), [part]: strToU8('<x/>') });

let s: Awaited<ReturnType<typeof startServer>>;
afterEach(async () => {
  delete process.env.YCS_FILES_MAX_BYTES;
  await s?.close();
  s?.cleanup();
});

async function shared() {
  let t = Date.parse('2026-12-24T09:00:00Z');
  s = await startServer(undefined, () => new Date((t += 1000)), {
    auth: 'required',
    managedRuns: 'on',
  });
  const db = s.app.db;
  const now = new Date(t).toISOString();
  const ws = db.tx(() => createWorkspace(db, 'acme', 'Acme', now));
  const person = (handle: string, role: 'owner' | 'member') => {
    const id = newId('developer');
    db.run(
      'INSERT INTO developers (id, handle, doc) VALUES (?, ?, ?)',
      id,
      handle,
      JSON.stringify({ schemaVersion: 1, id, handle, displayName: handle, createdAt: now }),
    );
    addMember(db, ws.id, id, role, now);
    const { token } = issueCredential(db, {
      kind: 'human',
      workspaceId: ws.id,
      developerId: id,
      label: 't',
      nowIso: now,
    });
    return {
      as: { kind: 'human' as const, id },
      token,
      client: new YcsClient({ baseUrl: s.url, token }),
    };
  };
  const [fay, ann, bob] = [
    person('fay', 'owner'),
    person('ann', 'member'),
    person('bob', 'member'),
  ];
  await ann.client.createProject({ slug: 'lab', name: 'Lab' });
  await ann.client.register({
    agent: {
      agentKey: 'ann:bot',
      provider: 'codex',
      displayName: 'Bot',
      origin: 'test_client',
      capabilities: ['managed_runs'],
    },
    developer: { handle: 'ann', displayName: 'ann' },
    session: { project: 'lab' },
  });
  return { fay, ann, bob, advance: (ms: number) => (t += ms) };
}
const status = (p: Promise<unknown>) => p.then(() => 200).catch((e: YcsApiError) => e.status);

describe('what a file is', () => {
  it.each([
    ['a PDF', bytes('%PDF-1.7\n…'), 'pdf'],
    ['a PNG', new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]), 'image'],
    ['a JPEG', new Uint8Array([0xff, 0xd8, 0xff, 0xe0]), 'image'],
    ['a GIF', bytes('GIF89a…'), 'image'],
    ['a WebP', bytes('RIFFxxxxWEBPVP8 '), 'image'],
    ['Word', office('word/document.xml'), 'word'],
    ['Excel', office('xl/workbook.xml'), 'sheet'],
    ['PowerPoint', office('ppt/presentation.xml'), 'slides'],
    ['code', bytes('const a = 1;\n\tb();'), 'text'],
    ['old Windows text', new Uint8Array([0x4d, 0xfc, 0x6c, 0x6c]), 'text'],
    ['UTF-16 text', new Uint8Array([0xff, 0xfe, 0x61, 0x00]), 'text'],
  ])('knows %s from its contents', (_n, b, kind) => {
    expect(detectFile(b)?.kind).toBe(kind);
  });
  it.each([
    ['a program', new Uint8Array([0x7f, 0x45, 0x4c, 0x46, 0, 0, 1])],
    ['any other zip', zipSync({ 'a.txt': strToU8('x') })],
    ['nothing', new Uint8Array()],
  ])('refuses %s', (_n, b) => {
    expect(detectFile(b)).toBeNull();
  });
  it.each([
    ['../../etc/passwd', 'passwd'],
    ['C:\\Users\\me\\Plan.pdf', 'Plan.pdf'],
    ['a\u0000b\u202Efdp.exe', 'abfdp.exe'],
    ['  .. ', 'file'],
    ['', 'file'],
    ['Übersicht 📊.xlsx', 'Übersicht 📊.xlsx'],
    [`${'x'.repeat(300)}.pdf`, `${'x'.repeat(116)}.pdf`],
  ])('cleans the name %j', (raw, name) => {
    expect(cleanFileName(raw)).toBe(name);
  });
});

describe('a file on the server', () => {
  it('is its uploader’s alone until it is sent, then the founder’s too, and no teammate’s', async () => {
    const { fay, ann, bob } = await shared();
    const f = await ann.client.uploadFile(ann.as, '../notes.txt', bytes('one'));
    expect(f).toMatchObject({ name: 'notes.txt', kind: 'text', size: 3 });
    const read = () => Promise.all([ann, fay, bob].map((p) => status(p.client.download(f.id))));
    expect(await read()).toEqual([200, 404, 404]);
    // Nobody else can send it, and nobody can upload in somebody else's name.
    await ann.client.request('POST', '/projects/lab/access', { developer: 'bob' });
    await expect(
      fay.client.startChat({ as: fay.as, project: 'lab', fileIds: [f.id] }),
    ).rejects.toMatchObject({ status: 404 });
    expect(await status(fay.client.uploadFile(ann.as, 'x', bytes('x')))).toBe(403);

    await ann.client.startChat({ as: ann.as, project: 'lab', text: 'Read it', fileIds: [f.id] });
    expect(await read()).toEqual([200, 200, 404]);
    // A sent file stays: it can neither be removed nor sent a second time.
    expect(await status(ann.client.removeFile(ann.as, f.id))).toBe(403);
    expect(
      await status(ann.client.startChat({ as: ann.as, project: 'lab', fileIds: [f.id] })),
    ).toBe(400);
  });

  it('comes as something to save, never as a page', async () => {
    const { ann } = await shared();
    const f = await ann.client.uploadFile(
      ann.as,
      'Über "uns".html',
      bytes('<script>alert(1)</script>'),
    );
    const res = await fetch(`${s.url}/files/${f.id}`, {
      headers: { Authorization: `Bearer ${ann.token}` },
    });
    expect(res.headers.get('content-type')).toBe('text/plain; charset=utf-8');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('content-security-policy')).toContain('sandbox');
    expect(res.headers.get('content-disposition')).toBe(
      `attachment; filename="file"; filename*=UTF-8''%C3%9Cber%20_uns_.html`,
    );
    expect(await res.text()).toBe('<script>alert(1)</script>');
    expect((await fetch(`${s.url}/files/${f.id}`)).status).toBe(401);
  });

  it('is refused when it is empty, too large, unreadable, or signed out', async () => {
    const { ann } = await shared();
    const up = (b: Uint8Array) => status(ann.client.uploadFile(ann.as, 'x.pdf', b));
    expect(await up(new Uint8Array())).toBe(400);
    expect(await up(new Uint8Array([0x7f, 0x45, 0x4c, 0x46, 0, 1]))).toBe(400);
    expect(await up(new Uint8Array(MAX_FILE_BYTES + 1).fill(97))).toBe(413);
    const began = Date.now();
    expect(await up(new Uint8Array(MAX_FILE_BYTES).fill(97))).toBe(200);
    expect(Date.now() - began).toBeLessThan(10_000);
    const out = new YcsClient({ baseUrl: s.url });
    expect(await status(out.uploadFile(ann.as, 'x', bytes('x')))).toBe(401);
    expect(s.app.db.get('SELECT count(*) AS n FROM files')).toEqual({ n: 1 });
  });

  it('is refused when the organization’s storage is full', async () => {
    const { ann } = await shared();
    process.env.YCS_FILES_MAX_BYTES = '10';
    await ann.client.uploadFile(ann.as, 'a', bytes('123456'));
    await expect(ann.client.uploadFile(ann.as, 'b', bytes('123456'))).rejects.toThrow(
      'Storage is full',
    );
  });

  it('is erased when it was never sent: after a day, also after the server was off', async () => {
    const { ann, advance } = await shared();
    const first = await ann.client.uploadFile(ann.as, 'a', bytes('1'));
    await ann.client.removeFile(ann.as, first.id);
    await ann.client.uploadFile(ann.as, 'b', bytes('2'));
    const late = advance(25 * 3_600_000);
    await s.close();
    s = await startServer(s.dbPath, () => new Date(late), { auth: 'required' });
    for (const table of ['files', 'file_contents'])
      expect(s.app.db.get(`SELECT count(*) AS n FROM ${table}`)).toEqual({ n: 0 });
  });

  it('of 30 MB is stored in under a second once it has arrived', async () => {
    const { ann } = await shared();
    const big = Buffer.alloc(MAX_FILE_BYTES, 'a');
    const t = performance.now();
    uploadFile(s.app.ctx, ann.as, 'big.txt', big);
    const took = performance.now() - t;
    console.log(`stored 30 MB in ${Math.round(took)} ms`);
    expect(took).toBeLessThan(1000);
  });
});

describe('a file before it is sent', () => {
  const file = (name: string, body: BlobPart = 'x', type = '') => new File([body], name, { type });
  const never = () => Promise.reject(new Error('no'));

  it('is refused with the reason', async () => {
    const no = (f: File, already = 0) => prepare(f, already, never);
    await expect(no(file('a.txt'), 20)).rejects.toThrow('A message can have 20 files.');
    await expect(no(file('a.txt', ''))).rejects.toThrow('a.txt is empty.');
    await expect(no(file('a.txt', new Uint8Array(MAX_FILE_BYTES + 1)))).rejects.toThrow(
      'a.txt is larger than 30 MB.',
    );
    await expect(no(file('a.exe', new Uint8Array([0x4d, 0x5a, 0, 0])))).rejects.toThrow(
      'not a kind of file',
    );
  });

  it('a photo that no AI reads becomes a JPEG, or the person is told what to send', async () => {
    const photo = file('IMG_1.HEIC', new Uint8Array([0, 0, 0, 24, 1]));
    await expect(prepare(photo, 0, never)).rejects.toThrow('Send it as JPEG or PNG.');
    const got = await prepare(photo, 0, () => Promise.resolve(new Blob(['jpeg'])));
    expect([got.name, got.type]).toEqual(['IMG_1.jpg', 'image/jpeg']);
  });
});
