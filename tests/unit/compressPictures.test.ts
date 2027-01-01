import { createCanvas } from '@napi-rs/canvas';
import { zlibSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { PDFArray, PDFDocument, PDFName, PDFNumber, PDFRawStream, type PDFImage, type PDFObject, type PDFPage } from '@cantoo/pdf-lib';
import { compressPdf, looksLikeGraphic, type CompressionLevel } from '../../src/pdf/engines/compress';
import { makeJpeg, makePhotoPixels, source } from '../helpers/fixtures';
import { nodeImageCodec } from '../helpers/nodeCodec';

const N = (key: string) => PDFName.of(key);

/** The pictures of a file after compressing it. Those that are used as a mask are left out. */
async function compressed(doc: PDFDocument, level: CompressionLevel) {
  const { bytes } = await compressPdf(source(await doc.save()), { level, removeMetadata: false }, nodeImageCodec);
  const { context } = await PDFDocument.load(bytes, { updateMetadata: false });
  const pictures = context.enumerateIndirectObjects().flatMap(([, o]) => (o instanceof PDFRawStream && o.dict.get(N('Subtype')) === N('Image') ? [o] : []));
  const masks = pictures.map(({ dict }) => dict.lookup(N('SMask')));
  return pictures.filter((picture) => !masks.includes(picture)).map(({ dict, contents }) => ({
    dict,
    bytes: contents.length,
    filter: dict.lookup(N('Filter'))?.toString(),
    width: dict.lookup(N('Width'), PDFNumber).asNumber(),
    height: dict.lookup(N('Height'), PDFNumber).asNumber(),
  }));
}

describe('resolution of compressed pictures', () => {
  /** A letter-size page, scanned at 200 DPI. */
  const SCAN = makeJpeg(1700, 2200, 92);
  const LETTER: [number, number] = [612, 792];

  async function compressScan(level: CompressionLevel, size: [number, number], draw: (page: PDFPage, scan: PDFImage, doc: PDFDocument) => void, scan = SCAN) {
    const doc = await PDFDocument.create();
    draw(doc.addPage(size), await doc.embedJpg(scan), doc);
    return (await compressed(doc, level))[0]!;
  }
  const crop = (page: PDFPage, scan: PDFImage) => {
    page.drawImage(scan, { x: 0, y: 0, width: 612, height: 792 });
    page.setCropBox(200, 500, 200, 120);
  };

  it('is the one of the whole scan when the page shows a part of it', async () => {
    expect(await compressScan('low', LETTER, crop)).toMatchObject({ width: 1700, height: 2200 });
    expect((await compressScan('balanced', LETTER, crop)).width / 8.5).toBeCloseTo(150, 0);
  });

  it('follows the printed size of pages that are measured in larger units', async () => {
    const { width } = await compressScan('balanced', [122.4, 158.4], (page, scan) => {
      page.drawImage(scan, { x: 0, y: 0, width: 122.4, height: 158.4 });
      page.node.set(N('UserUnit'), PDFNumber.of(5)); // 8.5 × 11 inches
    });
    expect(width / 8.5).toBeCloseTo(150, 0);
  });

  it('is enough for both directions of a stretched picture', async () => {
    const { width, height } = await compressScan('balanced', LETTER, (page, scan) => page.drawImage(scan, { x: 0, y: 0, width: 612, height: 792 }), makeJpeg(2400, 2000, 92));
    expect(height / 11).toBeCloseTo(150, 0);
    expect(width / height).toBeCloseTo(1.2, 2);
  });

  it('is not reduced where a picture is drawn larger than the page', async () => {
    // Three times as wide as the page, the scan has 67 DPI.
    const zoomed = { x: -600, y: -800, width: 1836, height: 2376 };
    expect(await compressScan('balanced', LETTER, (page, scan) => page.drawImage(scan, zoomed))).toMatchObject({ width: 1700, height: 2200 });
  });

  it('is not reduced either when a form inside a form enlarges the picture', async () => {
    const { width } = await compressScan('balanced', LETTER, (page, scan, { context }) => {
      const form = (content: string, matrix: number[], xobjects: Record<string, PDFObject>) =>
        context.register(context.stream(content, { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 1, 1], Matrix: matrix, Resources: { XObject: xobjects } }));
      const inner = form('/Scan Do', [612, 0, 0, 792, 0, 0], { Scan: scan.ref });
      const outer = form('q 2 0 0 2 0 0 cm /Inner Do Q', [1.5, 0, 0, 1.5, 0, 0], { Inner: inner });
      page.node.set(N('Resources'), context.obj({ XObject: { Outer: outer } }));
      page.node.set(N('Contents'), context.register(context.stream('/Outer Do')));
    });
    expect(width).toBe(1700);
  });

  it('stays the same for a picture that is mixed with the colour behind its soft mask', async () => {
    const [width, height] = [1600, 1600];
    const doc = await PDFDocument.create();
    const image = (dict: Record<string, string | PDFObject | number[]>, data: Uint8Array) =>
      doc.context.register(doc.context.stream(zlibSync(data), { Type: 'XObject', Subtype: 'Image', Width: width, Height: height, BitsPerComponent: 8, Filter: 'FlateDecode', ...dict }));
    const mask = image({ ColorSpace: 'DeviceGray', Matte: [0, 0, 0] }, new Uint8Array(width * height).fill(128));
    const page = doc.addPage([400, 400]);
    page.node.set(N('Resources'), doc.context.obj({ XObject: { Im: image({ ColorSpace: 'DeviceRGB', SMask: mask }, makePhotoPixels(width, height).map((v) => v >> 1)) } }));
    page.node.set(N('Contents'), doc.context.register(doc.context.stream('q 400 0 0 400 0 0 cm /Im Do Q')));
    // With /Matte, both have to have the same size (ISO 32000-1, 11.6.5.3).
    expect((await compressed(doc, 'high'))[0]).toMatchObject({ filter: '/DCTDecode', width, height });
  });
});

describe('gray pictures', () => {
  const [WIDTH, HEIGHT] = [1200, 900];

  /** One page that shows one picture. */
  async function picturePdf(contents: Uint8Array, filter: string, colorSpace: (doc: PDFDocument) => PDFObject): Promise<PDFDocument> {
    const doc = await PDFDocument.create();
    const dict = doc.context.obj({ Type: 'XObject', Subtype: 'Image', Width: WIDTH, Height: HEIGHT, BitsPerComponent: 8, Filter: filter });
    dict.set(N('ColorSpace'), colorSpace(doc));
    const page = doc.addPage([576, 432]);
    page.node.set(N('Resources'), doc.context.obj({ XObject: { Im: doc.context.register(PDFRawStream.of(dict, contents)) } }));
    page.node.set(N('Contents'), doc.context.register(doc.context.stream('q 576 0 0 432 0 0 cm /Im Do Q')));
    return doc;
  }

  const lossless = (levels: Uint8Array) => picturePdf(zlibSync(levels, { level: 9 }), 'FlateDecode', () => N('DeviceGray'));

  function painted(paint: (c: ReturnType<ReturnType<typeof createCanvas>['getContext']>) => void): Uint8Array {
    const c = createCanvas(WIDTH, HEIGHT).getContext('2d');
    c.fillStyle = '#ffffff';
    c.fillRect(0, 0, WIDTH, HEIGHT);
    c.fillStyle = c.strokeStyle = '#000000';
    paint(c);
    const { data } = c.getImageData(0, 0, WIDTH, HEIGHT);
    return Uint8Array.from({ length: WIDTH * HEIGHT }, (_, i) => data[i * 4]!);
  }
  const photo = () => makePhotoPixels(WIDTH, HEIGHT).filter((_, i) => i % 3 === 0);
  const pencilDrawing = () => painted((c) => {
    c.lineWidth = 3;
    c.filter = 'blur(2px)';
    for (let i = 0; i < 60; i++) {
      c.globalAlpha = 0.2 + (i % 5) / 10;
      c.beginPath();
      c.arc(100 + ((i * 97) % 1000), 100 + ((i * 61) % 700), 40 + i, 0, 5);
      c.stroke();
    }
  });
  const chart = () => painted((c) => {
    c.font = '24px sans-serif';
    c.lineWidth = 2;
    for (let i = 0; i < 12; i++) {
      c.fillText(`Value ${i}`, 20, 60 + i * 70);
      c.beginPath();
      c.moveTo(140, 55 + i * 70);
      c.lineTo(1150, 85 + ((i * 5) % 12) * 60);
      c.stroke();
    }
  });

  it.each([
    { kind: 'photos', make: photo, level: 'balanced' },
    { kind: 'photos', make: photo, level: 'high' },
    { kind: 'drawings on white paper', make: pencilDrawing, level: 'balanced' },
  ] as const)('are optimised if they are $kind ($level)', async ({ make, level }) => {
    const doc = await lossless(make());
    const [picture] = await compressed(doc, level);
    expect(picture!.filter).toBe('/DCTDecode');
    expect(picture!.bytes).toBeLessThan((await doc.save()).length * 0.6);
  });

  it('stay lossless if they are charts, also with smooth edges', async () => {
    const levels = chart();
    expect(new Set(levels).size).toBeGreaterThan(100);
    expect(looksLikeGraphic(levels, 1, levels.length)).toBe(true);
    expect((await compressed(await lossless(levels), 'high'))[0]).toMatchObject({ filter: '/FlateDecode', width: WIDTH, height: HEIGHT });
  });

  it('keep the profile that says how dark they are', async () => {
    const doc = await picturePdf(makeJpeg(WIDTH, HEIGHT), 'DCTDecode', ({ context }) => context.obj([N('ICCBased'), context.register(context.stream('A profile', { N: 1, Alternate: 'DeviceGray' }))]));
    const space = (await compressed(doc, 'balanced'))[0]!.dict.lookup(N('ColorSpace'), PDFArray);
    expect(space.lookup(0)).toBe(N('ICCBased'));
  });
});
