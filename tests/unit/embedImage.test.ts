/** Embedding images: colour profiles, and files that the library cannot read on its own. */
import { describe, expect, it } from 'vitest';
import { PDFArray, PDFDocument, PDFName, PDFRawStream, decodePDFRawStream } from '@cantoo/pdf-lib';
import { exportEdits } from '../../src/pdf/engines/editorExport';
import { embedImage } from '../../src/pdf/engines/embedImage';
import { addWatermark } from '../../src/pdf/engines/watermark';
import { makeJpeg, makePng, makeTextPdf, source } from '../helpers/fixtures';
import { withPngProfile } from '../helpers/png';
import { loadCMap, loadFontFile } from '../helpers/textEngine';

const image = (kind: 'jpeg' | 'png') => {
  const paint = (c: { fillStyle: unknown; fillRect(x: number, y: number, w: number, h: number): void }) => {
    c.fillStyle = 'rgb(230,40,40)';
    c.fillRect(0, 0, 80, 60);
  };
  return kind === 'jpeg' ? makeJpeg(80, 60, 95, paint) : makePng(80, 60, paint);
};

/** The frame of a colour profile, for red, green and blue or for gray. */
function profile(colors: 'RGB ' | 'GRAY', size = 256): Uint8Array {
  const bytes = Buffer.alloc(size, 7);
  bytes.writeUInt32BE(256, 0);
  bytes.write(`mntr${colors}XYZ `, 12, 'latin1');
  bytes.write('acsp', 36, 'latin1');
  return new Uint8Array(bytes);
}

/** Replaces the colour profile of a JPEG file, spread over segments of `size` bytes in reverse order. */
function withJpegProfile(jpeg: Uint8Array, data: Uint8Array, size = data.length): Uint8Array {
  const file = Buffer.from(jpeg);
  const count = Math.ceil(data.length / size);
  const segments = Array.from({ length: count }, (_, i) => {
    const content = Buffer.concat([Buffer.from('ICC_PROFILE\0', 'latin1'), Buffer.from([i + 1, count]), data.subarray(i * size, (i + 1) * size)]);
    return Buffer.concat([Buffer.from([0xff, 0xe2, (content.length + 2) >> 8, (content.length + 2) & 255]), content]);
  });
  const others: Buffer[] = [];
  let at = 2;
  for (; file[at + 1] !== 0xda; at += 2 + file.readUInt16BE(at + 2)) if (file[at + 1] !== 0xe2) others.push(file.subarray(at, at + 2 + file.readUInt16BE(at + 2)));
  return new Uint8Array(Buffer.concat([file.subarray(0, 2), ...segments.reverse(), ...others, file.subarray(at)]));
}

/** The colour spaces of all images in a file: a name, or the bytes of the profile. */
async function colorsOf(pdf: Uint8Array) {
  const doc = await PDFDocument.load(pdf);
  return doc.context.enumerateIndirectObjects().flatMap(([, object]): (string | Uint8Array)[] => {
    if (!(object instanceof PDFRawStream) || object.dict.lookup(PDFName.of('Subtype')) !== PDFName.of('Image')) return [];
    const colors = object.dict.lookup(PDFName.of('ColorSpace'));
    if (!(colors instanceof PDFArray)) return [String(colors)];
    expect(colors.lookup(0)).toBe(PDFName.of('ICCBased'));
    return [decodePDFRawStream(colors.lookup(1, PDFRawStream)).decode()];
  });
}

async function embedAll(...images: ['jpeg' | 'png', Uint8Array][]): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  for (const [kind, bytes] of images) doc.addPage().drawImage(await embedImage(doc, kind, bytes));
  return doc.save();
}

describe('colour profiles', () => {
  const rgb = profile('RGB ');

  it('stay with JPEG and PNG images', async () => {
    expect(await colorsOf(await embedAll(['jpeg', withJpegProfile(image('jpeg'), rgb)]))).toEqual([rgb]);
    expect(await colorsOf(await embedAll(['jpeg', withJpegProfile(image('jpeg'), rgb, 100)]))).toEqual([rgb]);
    expect(await colorsOf(await embedAll(['png', withPngProfile(image('png'), rgb)]))).toEqual([rgb]);
  });

  it('stay with the image of a watermark', async () => {
    const out = await addWatermark(source(await makeTextPdf({ pages: 1 })), {
      type: 'image', image: { kind: 'png', bytes: withPngProfile(image('png'), rgb) }, text: '', font: 'Helvetica', bold: false, italic: false, fontSize: 12, color: '#000000',
      imageScale: 0.3, opacity: 1, rotation: 0, position: 'center', layer: 'over', margin: 24, pages: [0],
    });
    expect(await colorsOf(out)).toEqual([rgb]);
  });

  it('stay with a picture that is added in the editor', async () => {
    const assets = { photo: { kind: 'jpeg' as const, bytes: withJpegProfile(image('jpeg'), rgb), width: 80, height: 60 } };
    const objects = [{ id: '1', type: 'image' as const, page: 0, x: 20, y: 20, w: 80, h: 60, opacity: 1, assetId: 'photo' }];
    expect(await colorsOf(await exportEdits(source(await makeTextPdf({ pages: 1 })), { objects, assets }, { loadCMap, loadFontFile }))).toEqual([rgb]);
  });

  it('are stored once for all images that share them', async () => {
    const doc = await PDFDocument.load(await embedAll(['jpeg', withJpegProfile(image('jpeg'), rgb)], ['png', withPngProfile(image('png'), rgb)]));
    expect(doc.context.enumerateIndirectObjects().filter(([, object]) => object instanceof PDFRawStream && object.dict.has(PDFName.of('Alternate')))).toHaveLength(1);
  });

  it('are left out if they do not fit the image or are damaged', async () => {
    for (const other of [profile('GRAY'), profile('RGB ', 200), new Uint8Array(256)]) {
      expect(await colorsOf(await embedAll(['jpeg', withJpegProfile(image('jpeg'), other)], ['png', withPngProfile(image('png'), other)]))).toEqual(['/DeviceRGB', '/DeviceRGB']);
    }
  });
});

it('embeds JPEG files with padding between their parts', async () => {
  const jpeg = image('jpeg');
  const padded = new Uint8Array([...jpeg.subarray(0, 2), 0xff, 0xff, 0xff, ...jpeg.subarray(2)]);
  const doc = await PDFDocument.create();
  const { width, height } = await embedImage(doc, 'jpeg', padded);
  expect([width, height]).toEqual([80, 60]);
});
