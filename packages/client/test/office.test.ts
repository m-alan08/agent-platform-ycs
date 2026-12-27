import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { Unreadable, boundedWord, sheetsOf, slidesOf } from '../src/office';

const zip = (files: Record<string, string>) =>
  zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, strToU8(v)])));
const rels = (...to: string[]) =>
  `<Relationships>${to.map((t, i) => `<Relationship Id="r${i + 1}" Target="${t}"/>`).join('')}</Relationships>`;

describe('a table file on the screen', () => {
  const book = (rows: string, more: Record<string, string> = {}) =>
    zip({
      'xl/workbook.xml': '<workbook><sheets><sheet name="A" r:id="r1"/></sheets></workbook>',
      'xl/_rels/workbook.xml.rels': rels('worksheets/sheet1.xml'),
      'xl/worksheets/sheet1.xml': `<worksheet><sheetData>${rows}</sheetData></worksheet>`,
      ...more,
    });

  it('has its sheets in their order, whatever their files are called', () => {
    const cell = (t: string) =>
      `<worksheet><row><c r="B1" t="inlineStr"><is><t>${t}</t></is></c></row></worksheet>`;
    const got = sheetsOf(
      zip({
        'xl/workbook.xml':
          '<workbook><sheets><sheet name="First &amp; last" r:id="r2"/><sheet name="Then" r:id="r1"/></sheets></workbook>',
        'xl/_rels/workbook.xml.rels': rels('worksheets/sheet1.xml', '/xl/worksheets/sheet2.xml'),
        'xl/worksheets/sheet1.xml': cell('one'),
        'xl/worksheets/sheet2.xml': cell('two'),
      }),
      500,
    );
    expect(got).toEqual([
      { name: 'First & last', rows: [['', 'two']], whole: true },
      { name: 'Then', rows: [['', 'one']], whole: true },
    ]);
  });

  it('shows days, shares, yes and no, and formulas that nobody has worked out', () => {
    const got = sheetsOf(
      book(
        '<row><c s="1"><v>46383</v></c><c s="2"><v>46383.5</v></c><c s="3"><v>0.155</v></c><c s="1"><v>0.25</v></c>' +
          '<c t="b"><v>1</v></c><c><v>0.30000000000000004</v></c><c><f>SUM(A1:A2)</f><v></v></c><c><f>1+1</f><v>2</v></c></row>',
        {
          'xl/styles.xml':
            '<styleSheet><numFmts><numFmt numFmtId="164" formatCode="[Red]dd/mm/yyyy hh:mm"/><numFmt numFmtId="165" formatCode="0.0%"/></numFmts>' +
            '<cellStyleXfs><xf numFmtId="14"/></cellStyleXfs><cellXfs><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="164"/><xf numFmtId="165"/></cellXfs></styleSheet>',
        },
      ),
      500,
    );
    expect(got[0]!.rows[0]).toEqual([
      ...['2026-12-27', '2026-12-27 12:00', '15.5%', '06:00'],
      ...['TRUE', '0.3', '=SUM(A1:A2)', '2'],
    ]);
  });

  it('ends after the rows that are asked for, quickly', () => {
    const start = Date.now();
    const [sheet] = sheetsOf(book('<row><c><v>1</v></c></row>'.repeat(100_000)), 500);
    expect([sheet!.rows.length, sheet!.whole]).toEqual([500, false]);
    expect(sheetsOf(book(`<row>${'<c><v>1</v></c>'.repeat(400)}</row>`), 5)[0]).toMatchObject({
      whole: false,
      rows: [{ length: 50 }],
    });
    expect(Date.now() - start).toBeLessThan(2000);
  });
});

it('slides come in the order in which they are shown', () => {
  const slide = (t: string) => `<p:sld><a:p><a:r><a:t>${t}</a:t></a:r></a:p></p:sld>`;
  const deck = zip({
    'ppt/presentation.xml':
      '<p:presentation><p:sldIdLst><p:sldId id="256" r:id="r2"/><p:sldId id="257" r:id="r1"/></p:sldIdLst></p:presentation>',
    'ppt/_rels/presentation.xml.rels': rels('slides/slide1.xml', 'slides/slide2.xml'),
    'ppt/slides/slide1.xml': slide('Second'),
    'ppt/slides/slide2.xml': slide('First'),
  });
  expect(slidesOf(deck)).toEqual({ slides: ['First', 'Second'], whole: true });
});

describe('what is not shown says why', () => {
  const readers = [
    ['word', boundedWord, 'word/document.xml'],
    ['sheet', (b: Uint8Array) => sheetsOf(b, 500), 'xl/worksheets/sheet1.xml'],
    ['slides', slidesOf, 'ppt/slides/slide1.xml'],
  ] as const;
  it.each(readers)('%s', (_, read, part) => {
    const locked = new Uint8Array(600);
    locked.set([0xd0, 0xcf, 0x11, 0xe0]);
    expect(() => read(locked)).toThrow(/password/);
    expect(() => read(zip({ [part]: '<x/>', 'a/vbaProject.bin': 'x' }))).toThrow(/macros/);
    expect(() => read(zipSync({ [part]: new Uint8Array(120_000_000).fill(32) }))).toThrow(
      /too large/,
    );
    expect(() => read(strToU8('PK\u0003\u0004 not really'))).toThrow();
    expect(() => read(zip({ 'other.txt': 'x' }))).toThrow();
  });
});

it('a Word file is laid out only with what was measured', () => {
  const file = boundedWord(zip({ 'word/document.xml': '<w:document/>', 'word/media/a.png': 'x' }));
  const files = unzipSync(file);
  expect(Object.keys(files).sort()).toEqual(['word/document.xml', 'word/media/a.png']);
  expect(strFromU8(files['word/document.xml']!)).toBe('<w:document/>');
  expect(() =>
    boundedWord(zipSync({ 'word/document.xml': new Uint8Array(6_000_000).fill(32) })),
  ).toThrow(Unreadable);
});
