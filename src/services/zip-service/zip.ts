/**
 * ZIP archive creation (fflate, synchronous API — the async API spawns blob:
 * workers, which the extension's CSP forbids). PDFs and images are already
 * compressed, so entries are stored without recompression for speed.
 */
import { zipSync, type Zippable } from 'fflate';
import { uniqueNames } from '../../utils/filenames';

export interface ZipEntry {
  name: string;
  bytes: Uint8Array;
}

export function createZip(entries: ZipEntry[]): Uint8Array {
  const names = uniqueNames(entries.map((e) => e.name.replace(/[\\/]/g, '_')));
  const files: Zippable = {};
  entries.forEach((entry, i) => {
    files[names[i]!] = [entry.bytes, { level: 0 }];
  });
  return zipSync(files, { level: 0 });
}
