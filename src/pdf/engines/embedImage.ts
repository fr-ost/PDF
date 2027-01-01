/** Embeds images together with their colour profiles, which the library leaves out. */
import { PDFName, PDFStream, type PDFDocument, type PDFImage, type PDFRef } from '@cantoo/pdf-lib';
import { readColorProfile, type ColorProfile } from './imageFormats';

const COLOR_SPACE = PDFName.of('ColorSpace');

interface DeviceColors {
  name: string;
  components: number;
}

/** The colours that the library assumes for images, by the name that profiles have for them. */
const DEVICE_COLORS: Readonly<Record<string, DeviceColors>> = {
  RGB: { name: 'DeviceRGB', components: 3 },
  GRAY: { name: 'DeviceGray', components: 1 },
};

/** The profiles that a document has already: all photos of a phone share one. */
const embeddedProfiles = new WeakMap<PDFDocument, { bytes: Uint8Array; ref: PDFRef }[]>();

/** Without their profiles, photos of phones and screenshots of Macs look dull. */
export async function embedImage(doc: PDFDocument, kind: 'jpeg' | 'png', bytes: Uint8Array): Promise<PDFImage> {
  const image = kind === 'jpeg' ? await doc.embedJpg(bytes) : await doc.embedPng(bytes);
  const profile = readColorProfile(kind, bytes);
  const colors = profile && DEVICE_COLORS[profile.colors];
  if (!colors) return image;
  await image.embed();
  const { dict } = doc.context.lookup(image.ref, PDFStream);
  if (dict.lookup(COLOR_SPACE) === PDFName.of(colors.name)) dict.set(COLOR_SPACE, doc.context.obj(['ICCBased', embedProfile(doc, profile, colors)]));
  return image;
}

function embedProfile(doc: PDFDocument, { bytes }: ColorProfile, { name, components }: DeviceColors): PDFRef {
  const embedded = embeddedProfiles.get(doc) ?? [];
  embeddedProfiles.set(doc, embedded);
  const known = embedded.find((other) => other.bytes.length === bytes.length && other.bytes.every((byte, i) => byte === bytes[i]));
  if (known) return known.ref;
  const ref = doc.context.register(doc.context.flateStream(bytes, { N: components, Alternate: name }));
  embedded.push({ bytes, ref });
  return ref;
}
