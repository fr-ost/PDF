/**
 * Content-stream reader. The text editor rewrites only the operators it has
 * to and copies every other byte as it was, so positions must be exact.
 */
import { describe, expect, it } from 'vitest';
import { ContentReader, DictToken, NameToken, StringToken, type ContentOp } from '@/pdf/text/lexer';

const bytes = (text: string) => Uint8Array.from(text, (c) => c.charCodeAt(0));

function read(text: string | Uint8Array): ContentOp[] {
  const data = typeof text === 'string' ? bytes(text) : text;
  const reader = new ContentReader(data);
  const ops: ContentOp[] = [];
  for (let op = reader.next(); op; op = reader.next()) ops.push(op);
  return ops;
}

const str = (op: ContentOp | undefined, index = 0) => String.fromCharCode(...(op!.args[index] as StringToken).bytes);

describe('content stream reader', () => {
  it('reports each operator with its operands and exact byte range', () => {
    const source = 'q\n1 0 0 1 72 720 cm\nBT /F1 12 Tf (Hi) Tj ET\nQ';
    const ops = read(source);
    expect(ops.map((op) => op.op)).toEqual(['q', 'cm', 'BT', 'Tf', 'Tj', 'ET', 'Q']);
    expect(ops.map((op) => source.slice(op.start, op.end))).toEqual(['q', '1 0 0 1 72 720 cm', 'BT', '/F1 12 Tf', '(Hi) Tj', 'ET', 'Q']);
    expect(ops[1]!.args).toEqual([1, 0, 0, 1, 72, 720]);
    expect((ops[3]!.args[0] as NameToken).name).toBe('F1');
  });

  it('decodes literal strings: escapes, octal, nested brackets, line continuations', () => {
    expect(str(read('(a\\(b\\)c) Tj')[0])).toBe('a(b)c');
    expect(str(read('(a(b(c))d) Tj')[0])).toBe('a(b(c))d');
    expect(str(read('(\\101\\7x\\0533) Tj')[0])).toBe('A\x07x+3');
    expect(str(read('(a\\\nb\\\r\nc) Tj')[0])).toBe('abc');
    expect(str(read('(a\r\nb\rc) Tj')[0])).toBe('a\nb\nc');
    expect(str(read('(\\n\\r\\t\\b\\f\\q) Tj')[0])).toBe('\n\r\t\b\fq');
  });

  it('decodes hex strings, including odd digits and white space', () => {
    const [op] = read('<48 65\n6C6c6F2> Tj');
    expect(str(op)).toBe('Hello ');
    expect((op!.args[0] as StringToken).hex).toBe(true);
  });

  it('reads the number forms real files contain', () => {
    expect(read('+17 -.002 4. .5 --3 0.0 12-34 1e2 re')[0]!.args).toEqual([17, -0.002, 4, 0.5, -3, 0, 1234, 100]);
    expect(read('- 5 Td')[0]!.args).toEqual([0, 5]);
  });

  it('decodes #xx in names and reads arrays and dictionaries', () => {
    const [tj, bdc] = read('[(A) -120.5 (B)] TJ /P#20x <</MCID 3 /K [1 2] /Lang (en) /T true>> BDC');
    expect((tj!.args[0] as unknown[]).length).toBe(3);
    expect((tj!.args[0] as unknown[])[1]).toBe(-120.5);
    expect((bdc!.args[0] as NameToken).name).toBe('P x');
    const dict = bdc!.args[1] as DictToken;
    expect(dict.entries.get('MCID')).toBe(3);
    expect(dict.entries.get('K')).toEqual([1, 2]);
    expect(dict.entries.get('T')).toBe(true);
  });

  it('separates operators that are written without a space between them', () => {
    expect(read('qBT(a)Tj/F1 9Tf ET Q').map((op) => op.op)).toEqual(['q', 'BT', 'Tj', 'Tf', 'ET', 'Q']);
    expect(read('0 0 m10 10 lS').map((op) => op.op)).toEqual(['m', 'l', 'S']);
  });

  it('skips comments', () => {
    expect(read('% hello (\n1 w % again\n2 w').map((op) => op.args[0])).toEqual([1, 2]);
  });

  it('treats an inline image as one operator, even when its data contains "EI"', () => {
    const head = bytes('BI /W 4 /H 2 /BPC 8 /CS /G ID ');
    const data = bytes('a EI b\x80\xff');
    const tail = bytes('\nEI Q');
    const all = new Uint8Array([...head, ...data, ...tail]);
    const ops = read(all);
    expect(ops.map((op) => op.op)).toEqual(['BI', 'Q']);
    expect(ops[0]!.data).toEqual({ start: head.length, end: head.length + data.length });
    expect((ops[0]!.args[0] as DictToken).entries.get('W')).toBe(4);
    expect(ops[0]!.end).toBe(all.length - 2);
  });

  it('finds the end of a compressed inline image of unknown length', () => {
    const data = [0x78, 0x9c, 0x45, 0x49, 0x20, 0x80, 0x01, 0x02, 0x45, 0x49, 0x99];
    const all = new Uint8Array([...bytes('BI /W 9 /H 9 /F /Fl ID '), ...data, ...bytes('\nEI\nq 1 0 0 1 0 0 cm')]);
    expect(read(all).map((op) => op.op)).toEqual(['BI', 'q', 'cm']);
  });

  it('survives damaged streams without losing the operators after the damage', () => {
    expect(read('1 0 0 ] >> ) rg (ok) Tj').map((op) => op.op)).toEqual(['rg', 'Tj']);
    expect(read('[(a) 3 (b) TJ')).toEqual([]);
    expect(read('(never closed')).toEqual([]);
    expect(read('')).toEqual([]);
  });

  it('stops at the end of data inside every kind of token', () => {
    for (const text of ['/', '<', '<4', '<<', '<</A', '[', '[1', '(a\\', '(\\1', '-', '1.', 'BI', 'BI /W 1 ID', 'BI /W 1 ID abc']) {
      expect(() => read(text)).not.toThrow();
    }
  });
});

describe('lenient reading, like PDF.js', () => {
  it('ignores an operator inside an array', () => {
    const ops = read('[(Grandes ) 5 Tc (Clients)] TJ 1 w');
    expect(ops.map((op) => op.op)).toEqual(['TJ', 'w']);
    expect((ops[0]!.args[0] as unknown[]).filter((item) => item instanceof StringToken)).toHaveLength(2);
  });

  it('ignores stray words inside a dictionary', () => {
    const [op] = read('/P <</MCID 1 Tj /Lang (en)>> BDC');
    expect([...(op!.args[1] as DictToken).entries.keys()]).toEqual(['MCID', 'Lang']);
  });
});
