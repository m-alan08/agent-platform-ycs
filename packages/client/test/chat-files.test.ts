/** (1.15.0) Documents as text, and what an AI finds beside a chat. Small files made here. */
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { strToU8, zipSync } from 'fflate';
import { afterEach, describe, expect, it } from 'vitest';
import { type ChatFile, MAX_ANSWER_FILE_BYTES, MAX_FILE_BYTES, newId } from '@ycs/protocol';
import { YcsApiError, type YcsClient } from '../src';
import {
  MAX_FILE_TEXT,
  fetchChatFiles,
  sendMadeFiles,
  textOfFile,
  withFileIds,
} from '../src/runtime';

const zip = (files: Record<string, string>) =>
  zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, strToU8(v)])));
const word = (body: string) =>
  zip({ 'word/document.xml': `<w:document><w:body>${body}</w:body></w:document>` });
/** A PDF with one line of text on each page. */
function pdf(...pages: string[]): Uint8Array {
  const kids = pages.map((_, i) => `${4 + i * 2} 0 R`).join(' ');
  const objects = [
    '<</Type/Catalog/Pages 2 0 R>>',
    `<</Type/Pages/Count ${pages.length}/Kids[${kids}]>>`,
    '<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>',
    ...pages.flatMap((t, i) => {
      const draw = t ? `BT /F 12 Tf 20 100 Td (${t}) Tj ET` : '';
      return [
        `<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]/Resources<</Font<</F 3 0 R>>>>/Contents ${5 + i * 2} 0 R>>`,
        `<</Length ${draw.length}>>stream\n${draw}\nendstream`,
      ];
    }),
  ];
  return strToU8(
    `%PDF-1.4\n${objects.map((o, i) => `${i + 1} 0 obj\n${o}\nendobj\n`).join('')}trailer<</Root 1 0 R/Size ${objects.length + 1}>>\n%%EOF`,
  );
}

describe('the text of a document', () => {
  it('reads Word: paragraphs, tables, line breaks and special characters', async () => {
    const t = await textOfFile(
      'word',
      word(
        '<w:p><w:r><w:t>A &amp; B</w:t></w:r><w:r><w:tab/><w:t xml:space="preserve"> &#228;</w:t></w:r></w:p>' +
          '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>Item</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Cost</w:t></w:r></w:p></w:tc></w:tr></w:tbl>' +
          '<w:p><w:r><w:t>End</w:t><w:br/><w:t>.</w:t></w:r></w:p>',
      ),
    );
    expect(t!.text.replace(/ +/g, ' ')).toBe('A & B\t ä\nItem | Cost | \nEnd\n.');
  });

  it('reads Excel: every sheet, shared text, empty cells and commas', async () => {
    const t = await textOfFile(
      'sheet',
      zip({
        'xl/workbook.xml':
          '<workbook><sheets><sheet name="Q1 &amp; Q2" r:id="1"/><sheet name="B"/></sheets></workbook>',
        'xl/sharedStrings.xml':
          '<sst><si><t>Name</t></si><si><r><t>Two</t></r><r><t> parts, one</t></r></si></sst>',
        'xl/worksheets/sheet1.xml':
          '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" s="1"/><c r="D1"><v>1.5</v></c></row>' +
          '<row r="2"><c r="A2" t="s"><v>1</v></c><c r="B2" t="inlineStr"><is><t>in</t></is></c></row></sheetData></worksheet>',
        'xl/worksheets/sheet2.xml': '<worksheet><sheetData/></worksheet>',
      }),
    );
    expect(t!.text).toBe('Sheet: Q1 & Q2\nName,,,1.5\n"Two parts, one",in\n\nSheet: B');
  });

  it('reads PowerPoint in the order of its slides, with the notes', async () => {
    const slide = (t: string) => `<p:sld><a:p><a:r><a:t>${t}</a:t></a:r></a:p></p:sld>`;
    const t = await textOfFile(
      'slides',
      zip({
        'ppt/slides/slide10.xml': slide('Ten'),
        'ppt/slides/slide2.xml': slide('Two'),
        'ppt/notesSlides/notesSlide2.xml': slide('Say hello'),
      }),
    );
    expect(t!.text).toBe('Slide 1\nTwo\nNotes: Say hello\n\nSlide 2\nTen');
  });

  it('reads PDF page by page, and says when there is no text in it', async () => {
    expect((await textOfFile('pdf', pdf('Hello', 'World')))!.text).toBe(
      'Page 1\nHello\n\nPage 2\nWorld',
    );
    expect(await textOfFile('pdf', pdf(''))).toEqual({
      text: '',
      note: expect.stringContaining('scanned'),
    });
  });

  it.each(['pdf', 'word', 'sheet', 'slides'] as const)(
    'says so when a %s is damaged',
    async (k) => {
      const t = await textOfFile(k, strToU8('PK\u0003\u0004 not really'));
      expect(t).toEqual({ text: '', note: expect.any(String) });
    },
  );

  it('stops unpacking a file that is made to be huge, and stays quick with hostile text', async () => {
    const start = Date.now();
    const bomb = zipSync({ 'word/document.xml': new Uint8Array(120_000_000).fill(32) });
    expect(bomb.length).toBeLessThan(200_000);
    expect((await textOfFile('word', bomb))!.note).toMatch(/too large/);
    await textOfFile('word', word('<w:tr '.repeat(300_000)));
    await textOfFile('sheet', zip({ 'xl/worksheets/sheet1.xml': '<c r="A1">'.repeat(300_000) }));
    const long = await textOfFile('word', word(`<w:p><w:t>${'x'.repeat(3_000_000)}</w:t></w:p>`));
    expect(long!.text.length).toBeLessThan(MAX_FILE_TEXT + 100);
    expect(Date.now() - start).toBeLessThan(10_000);
  });
});

describe('the folder beside a chat', () => {
  let dir: string;
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  type F = { name: string; kind?: ChatFile['kind']; body?: Uint8Array; size?: number };
  const get = async (files: F[], download?: () => Promise<Blob>) => {
    dir = mkdtempSync(join(tmpdir(), 'ycs-files-'));
    const list = files.map((f) => ({
      id: newId('file'),
      name: f.name,
      kind: f.kind ?? 'text',
      type: '',
      size: f.size ?? 3,
      from: 'the person',
      at: '2026-12-24T09:00:00Z',
      asked: true,
      body: f.body ?? strToU8('abc'),
    }));
    const client = {
      runFiles: () => Promise.resolve({ files: list, transcript: 'Person: hi' }),
      download: (id: string) =>
        download?.() ?? Promise.resolve(new Blob([list.find((f) => f.id === id)!.body as never])),
    } as unknown as YcsClient;
    const got = await fetchChatFiles(client, { id: newId('run') } as never, join(dir, 'f'));
    return { list, got: got!, names: () => readdirSync(join(dir, 'f')).sort() };
  };

  it.each(['../escape.txt', 'a/../../escape.txt', 'sub/escape.txt', 'a\0b.txt'])(
    'writes nothing for a name from the server that is not a plain file name (%j)',
    async (name) => {
      await expect(get([{ name: 'ok.txt' }, { name }])).rejects.toMatchObject({
        kind: 'forbidden',
      });
      expect(readdirSync(dir).sort()).toEqual(['f']);
      expect(readdirSync(join(dir, 'f'))).not.toContain('escape.txt');
    },
  );

  it('has safe names, documents as text, and text that everything can read', async () => {
    const { got, names, list } = await get([
      { name: 'a.docx', kind: 'word', body: word('<w:p><w:t>Hi</w:t></w:p>') },
      { name: 'A.docx', kind: 'word', body: strToU8('broken') },
      { name: 'AGENTS.override.md' },
      { name: '.env' },
      { name: 'chat.md' },
      { name: 'old.csv', body: new Uint8Array([0x4d, 0xfc, 0x6c, 0x6c]) },
    ]);
    expect(names()).toEqual(
      [
        'A (2).docx',
        'a.docx',
        'a.docx.txt',
        '_AGENTS.override.md',
        '_.env',
        '_chat.md',
        'chat.md',
        'old.csv',
      ].sort(),
    );
    expect(readFileSync(join(got.dir, 'old.csv'), 'utf8')).toBe('Müll');
    expect(readFileSync(join(got.dir, 'chat.md'), 'utf8')).toBe('Person: hi');
    expect(got.list).toContain('- "a.docx" (3 B, from the person), its text is in "a.docx.txt"');
    expect(got.list).toMatch(/"A \(2\)\.docx" .*It is damaged/);
    const out = withFileIds(
      {
        acknowledged: true,
        outcome: 'completed',
        summary: 's',
        teamMessages: [
          { chatId: 'c', text: 't', files: ['_.env', `${got.dir}/a.docx`, '../x'] },
          { chatId: 'c', text: 't', files: ['x'] },
        ],
      },
      got,
    );
    expect(out.teamMessages).toEqual([
      { chatId: 'c', text: 't', files: [list[3]!.id, list[0]!.id] },
      { chatId: 'c', text: 't' },
    ]);
  });

  it('leaves out the oldest files when together they are too large, and says which', async () => {
    const { got, names } = await get([
      { name: 'old.txt', size: MAX_ANSWER_FILE_BYTES },
      { name: 'new.txt', size: 10 },
    ]);
    expect(names()).toEqual(['chat.md', 'new.txt']);
    expect(got.list).toContain('too large: old.txt');
  });

  it('fails the answer with a reason when a file does not arrive', async () => {
    const fail = (status: number) =>
      get([{ name: 'a.txt' }], () =>
        Promise.reject(new YcsApiError(status, 'internal_error', 'x')),
      );
    await expect(fail(500)).rejects.toThrow('The file a.txt could not be fetched');
    await expect(fail(401)).rejects.toMatchObject({ status: 401 });
  });
});

describe('what an AI made', () => {
  it('is sent once each, never by way of a link, and says what is left out', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ycs-made-'));
    const sent: string[] = [];
    const client = {
      keepMadeFile: (_: unknown, name: string) => Promise.resolve(sent.push(name)),
    } as unknown as YcsClient;
    try {
      mkdirSync(join(dir, 'sub'));
      writeFileSync(join(dir, 'sub', 'a.txt'), 'a');
      writeFileSync(join(dir, '.hidden'), 'x');
      symlinkSync('/etc/hostname', join(dir, 'aa-link.txt'));
      writeFileSync(join(dir, 'b-empty.txt'), '');
      writeFileSync(join(dir, 'b-large.bin'), '');
      truncateSync(join(dir, 'b-large.bin'), MAX_FILE_BYTES + 1);
      for (let i = 10; i < 60; i++) writeFileSync(join(dir, `f${i}.txt`), 'x');
      const left = await sendMadeFiles(client, {} as never, dir, 'lease');
      expect(sent).toHaveLength(20);
      expect(sent.join()).not.toMatch(/link|hidden|empty|large/);
      expect(left).toEqual([
        'b-empty.txt is empty.',
        'b-large.bin is larger than 30 MB.',
        '31 more: an answer can have 20 files.',
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
