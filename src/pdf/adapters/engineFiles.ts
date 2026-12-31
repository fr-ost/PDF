/** Fonts and character maps of the extension, for the text engine in the worker. */
import type { EngineFiles } from '../text/session';

async function load(path: string): Promise<Uint8Array> {
  const response = await fetch(new URL(path, globalThis.location.origin));
  if (!response.ok) throw new Error(`Missing file of the extension: ${path}`);
  return new Uint8Array(await response.arrayBuffer());
}

export const engineFiles: EngineFiles = {
  loadCMap: (name) => load(`/vendor/pdfjs/cmaps/${name}.bcmap`),
  loadFontFile: (file) => load(`/fonts/${file}`),
};
