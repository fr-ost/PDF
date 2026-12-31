/** Small font programs for tests: real ones that ship with PDF.js, and generated ones. */
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

export async function standardFont(name: string): Promise<Uint8Array> {
  return new Uint8Array(await readFile(resolve(import.meta.dirname, `../../public/vendor/pdfjs/standard_fonts/${name}`)));
}

const ascii = (text: string): number[] => Array.from(text, (c) => c.charCodeAt(0));

function encrypt(data: number[], key: number): number[] {
  let r = key;
  return data.map((byte) => {
    const cipher = byte ^ (r >> 8);
    r = ((cipher + r) * 52845 + 22719) & 0xffff;
    return cipher;
  });
}

/**
 * A Type 1 font program with square glyphs. `encoding` maps codes to names and
 * is written into the program; leave it out for StandardEncoding.
 */
export function makeType1(glyphs: string[], encoding?: Record<number, string>): { bytes: Uint8Array; length1: number; length2: number } {
  const header = [
    '%!PS-AdobeFont-1.0: Test',
    '11 dict begin',
    '/FontName /Test def /FontType 1 def /PaintType 0 def /FontMatrix [0.001 0 0 0.001 0 0] readonly def',
    encoding
      ? `/Encoding 256 array\n0 1 255 {1 index exch /.notdef put} for\n${Object.entries(encoding)
          .map(([code, name]) => `dup ${code} /${name} put`)
          .join('\n')}\nreadonly def`
      : '/Encoding StandardEncoding def',
    'currentdict end\ncurrentfile eexec\n',
  ].join('\n');
  const number = (n: number): number[] => (n >= -107 && n <= 107 ? [n + 139] : n > 0 ? [247 + ((n - 108) >> 8), (n - 108) & 255] : [251 + ((-n - 108) >> 8), (-n - 108) & 255]);
  // hsbw, a 500 unit square, endchar
  const outline = [...number(50), ...number(600), 13, ...number(0), 22, ...number(500), 6, ...number(500), 7, ...number(-500), 6, 9, 14];
  const blank = [...number(0), ...number(250), 13, 14];
  let body: number[] = [...ascii('dup /Private 8 dict dup begin /RD {string currentfile exch readstring pop} def /ND {def} def /NP {put} def /lenIV 4 def\n')];
  body.push(...ascii(`2 index /CharStrings ${glyphs.length + 1} dict dup begin\n`));
  for (const name of ['.notdef', ...glyphs]) {
    const data = encrypt([0, 0, 0, 0, ...(name === 'space' || name === '.notdef' ? blank : outline)], 4330);
    body = [...body, ...ascii(`/${name} ${data.length} RD `), ...data, ...ascii(' ND\n')];
  }
  body.push(...ascii('end end readonly put noaccess put dup /FontName get exch definefont pop mark currentfile closefile\n'));
  const encrypted = encrypt([1, 2, 3, 4, ...body], 55665);
  const trailer = ascii(`\n${'0'.repeat(64)}\ncleartomark\n`);
  return { bytes: Uint8Array.from([...ascii(header), ...encrypted, ...trailer]), length1: header.length, length2: encrypted.length };
}
