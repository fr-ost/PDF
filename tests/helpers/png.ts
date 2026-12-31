/** PNG files with unusual parts, which drawing libraries cannot write. */
import { crc32, deflateSync } from 'node:zlib';

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function chunk(type: string, data: Uint8Array): Buffer {
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc32(body), body.length + 4);
  return out;
}

function chunksOf(png: Uint8Array): { type: string; data: Buffer }[] {
  const bytes = Buffer.from(png);
  const chunks: { type: string; data: Buffer }[] = [];
  for (let at = 8; at < bytes.length; at += 12 + bytes.readUInt32BE(at)) {
    chunks.push({ type: bytes.toString('latin1', at + 4, at + 8), data: bytes.subarray(at + 8, at + 8 + bytes.readUInt32BE(at)) });
  }
  return chunks;
}

const file = (chunks: Buffer[]): Uint8Array => new Uint8Array(Buffer.concat([SIGNATURE, ...chunks]));

/** Adds a chunk right after the header. */
function withChunk(png: Uint8Array, type: string, data: Uint8Array): Uint8Array {
  const [header, ...others] = chunksOf(png).map((c) => chunk(c.type, c.data));
  return file([header!, chunk(type, data), ...others]);
}

/** Image editors write these when they convert a photo that was taken upright. */
export function withPngOrientation(png: Uint8Array, orientation: number): Uint8Array {
  return withChunk(png, 'eXIf', Buffer.from([0x4d, 0x4d, 0, 42, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, orientation, 0, 0, 0, 0, 0, 0]));
}

export function withPngProfile(png: Uint8Array, profile: Uint8Array): Uint8Array {
  return withChunk(png, 'iCCP', Buffer.concat([Buffer.from('Display P3\0\0', 'latin1'), deflateSync(profile)]));
}

/** Shows a picture twice in turn, like recordings and stickers do. */
export function animatedPng(png: Uint8Array): Uint8Array {
  const chunks = chunksOf(png);
  const header = chunks[0]!.data;
  const image = Buffer.concat(chunks.filter((c) => c.type === 'IDAT').map((c) => c.data));
  const frame = (sequence: number) => {
    const control = Buffer.alloc(26);
    control.writeUInt32BE(sequence, 0);
    header.copy(control, 4, 0, 8); // width and height
    control.writeUInt16BE(1, 20);
    control.writeUInt16BE(10, 22);
    return chunk('fcTL', control);
  };
  const frames = Buffer.from([0, 0, 0, 2, 0, 0, 0, 0]);
  return file([chunk('IHDR', header), chunk('acTL', frames), frame(0), chunk('IDAT', image), frame(1), chunk('fdAT', Buffer.concat([Buffer.from([0, 0, 0, 2]), image])), chunk('IEND', Buffer.alloc(0))]);
}

/** A square interlaced picture. Its rows are stored as differences from the average of their neighbours. */
export function interlacedPng(size: number, color: (x: number, y: number) => [number, number, number]): Uint8Array {
  const rows: number[] = [];
  for (const [left, top, stepX, stepY] of [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]] as const) {
    let above: number[] = [];
    for (let y = top; y < size; y += stepY) {
      const row: number[] = [];
      for (let x = left; x < size; x += stepX) row.push(...color(x, y));
      rows.push(3, ...row.map((value, i) => (value - (((row[i - 3] ?? 0) + (above[i] ?? 0)) >> 1)) & 255));
      above = row;
    }
  }
  const header = Buffer.from([0, 0, 0, size, 0, 0, 0, size, 8, 2, 0, 0, 1]);
  return file([chunk('IHDR', header), chunk('IDAT', deflateSync(Buffer.from(rows))), chunk('IEND', Buffer.alloc(0))]);
}
