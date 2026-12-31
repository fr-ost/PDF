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

export function withPngProfile(png: Uint8Array, profile: Uint8Array): Uint8Array {
  return withChunk(png, 'iCCP', Buffer.concat([Buffer.from('Display P3\0\0', 'latin1'), deflateSync(profile)]));
}
