/** Documents for the editor and ways to point at what is on their pages. */
import { expect, type BrowserContext, type Locator, type Page } from '@playwright/test';
import { FLAG, makeForm, string } from '../helpers/forms';
import { pageWithNotes, pagesWithNotes, quadsOf } from '../helpers/notes';
import { openWithPdfjs } from '../helpers/pdfjs';
import { acrobatBox } from '../helpers/textBoxes';
import { textWidth } from '../helpers/typeset';
import { addFiles, openTool, pdfFile } from './fixtures';

/** A document as Chrome prints it: parts of real fonts, pictures, exact positions. */
export async function print(context: BrowserContext, html: string): Promise<Uint8Array> {
  const page = await context.newPage();
  await page.setContent(html, { waitUntil: 'load' });
  const bytes = await page.pdf({ preferCSSPageSize: true, printBackground: true });
  await page.close();
  return new Uint8Array(bytes);
}

const PICTURE = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="300" height="100"><rect width="300" height="100" fill="#e11d48"/></svg>')}`;

export const REPORT = `<style>
  @page { size: 595pt 842pt; margin: 0 }
  body { margin: 0; font: 12pt/1.5 "Liberation Serif", serif; color: #222 }
  section { height: 842pt; box-sizing: border-box; padding: 60pt; break-after: page; overflow: hidden }
  h1 { font: 700 26pt/1.2 "Liberation Sans", sans-serif; margin: 0 0 16pt }
  p { margin: 0 0 14pt }
</style>
<section>
  <h1>Quarterly report</h1>
  <p>Sales in the northern region grew by twelve percent.</p>
  <p>The new warehouse in Rotterdam opened in March and has already shipped more parcels than the old one did in the whole of last year.</p>
  <p>Contact: Maria Lindqvist</p>
</section>
<section>
  <h1>Outlook</h1>
  <p>For the northern region we expect another good year.</p>
  <p>Our northern partners agree.</p>
</section>`;

/** A page with a red picture of 300 × 100 points, 60 points from the left and 160 from the top. */
export async function withPicture(context: BrowserContext): Promise<Uint8Array> {
  const page = await context.newPage();
  await page.setContent(`<canvas></canvas><img src="${PICTURE}">`);
  const png = await page.evaluate(() => {
    const canvas = document.querySelector('canvas')!;
    [canvas.width, canvas.height] = [300, 100];
    const context2d = canvas.getContext('2d')!;
    context2d.fillStyle = '#e11d48';
    context2d.fillRect(0, 0, 300, 100);
    return canvas.toDataURL('image/png');
  });
  await page.close();
  return print(context, `<style>@page { size: 595pt 842pt; margin: 0 } body { margin: 0; font: 12pt "Liberation Sans", sans-serif } h1 { position: absolute; left: 60pt; top: 60pt; margin: 0 } img { position: absolute; left: 60pt; top: 160pt; width: 300pt; height: 100pt }</style><h1>With a picture</h1><img src="${png}">`);
}

export async function openInEditor(app: Page, bytes: Uint8Array, name = 'report.pdf', tool: 'edit' | 'sign' = 'edit'): Promise<void> {
  await openTool(app, tool);
  await addFiles(app, [pdfFile(name, bytes)]);
  await expect(app.getByTestId('page-text').first()).toBeAttached();
}

type Point = { x: number; y: number };

/** Where the middle of a text is on a page, in points from the top left. */
export async function locate(bytes: Uint8Array, text: string, pageNumber = 1): Promise<Point> {
  const document = await openWithPdfjs(bytes);
  try {
    const page = await document.getPage(pageNumber);
    const { height } = page.getViewport({ scale: 1 });
    for (const item of (await page.getTextContent()).items) {
      if (!('str' in item) || !item.str.includes(text)) continue;
      const [, , , size, x, y] = item.transform as number[];
      const middle = (item.str.indexOf(text) + text.length / 2) / item.str.length;
      return { x: x! + middle * item.width, y: height - y! - 0.3 * size! };
    }
  } finally {
    await document.loadingTask.destroy();
  }
  throw new Error(`“${text}” is not on page ${pageNumber}.`);
}

export const overlayOf = (app: Page, index = 0): Locator => app.locator(`[data-testid=editor-overlay][data-page="${index}"]`);

/** Turns points of a page into pixels of its overlay. */
export async function onPage(app: Page, { x, y }: Point, index = 0): Promise<Point> {
  const overlay = overlayOf(app, index);
  const [, , width, height] = (await overlay.locator('svg').first().getAttribute('viewBox'))!.split(' ').map(Number) as [number, number, number, number];
  const box = (await overlay.boundingBox())!;
  return { x: (x / width) * box.width, y: (y / height) * box.height };
}

export async function click(app: Page, point: Point, { index = 0, count = 1 }: { index?: number; count?: number } = {}): Promise<void> {
  await overlayOf(app, index).click({ position: await onPage(app, point, index), clickCount: count });
}

/** Presses at one point, moves to another one and releases. Both have to be in sight. */
export async function drag(app: Page, from: Point, to: Point, { index = 0, release = true }: { index?: number; release?: boolean } = {}): Promise<void> {
  const box = (await overlayOf(app, index).boundingBox())!;
  const [a, b] = [await onPage(app, from, index), await onPage(app, to, index)];
  await app.mouse.move(box.x + a.x, box.y + a.y);
  await app.mouse.down();
  await app.mouse.move(box.x + (a.x + b.x) / 2, box.y + (a.y + b.y) / 2, { steps: 3 });
  await app.mouse.move(box.x + b.x, box.y + b.y, { steps: 3 });
  if (release) await app.mouse.up();
}

/** Keeps how a page looks now, to compare it with later pictures. */
export async function remember(app: Page, name: string, index = 0): Promise<void> {
  await app.evaluate(([key, page]) => {
    const canvas = document.querySelectorAll<HTMLElement>('[data-testid=editor-page]')[page]!.querySelector('canvas')!;
    const copy = new OffscreenCanvas(canvas.width, canvas.height).getContext('2d')!;
    copy.drawImage(canvas, 0, 0);
    ((window as unknown as { shots: Record<string, ImageData> }).shots ??= {})[key] = copy.getImageData(0, 0, canvas.width, canvas.height);
  }, [name, index] as const);
}

/** Number of pixels that differ clearly between two pictures, not counting those between two heights in points. */
export function differences(app: Page, a: string, b: string, except?: { from: number; to: number }, pageHeight = 842): Promise<number> {
  return app.evaluate(([first, second, from, to]) => {
    const { shots } = window as unknown as { shots: Record<string, ImageData> };
    const [one, two] = [shots[first]!, shots[second]!];
    if (one.width !== two.width || one.height !== two.height) return Infinity;
    let count = 0;
    for (let i = 0; i < one.data.length; i += 4) {
      const y = Math.floor(i / 4 / one.width) / one.height;
      if (y >= from && y <= to) continue;
      if ([0, 1, 2].some((k) => Math.abs(one.data[i + k]! - two.data[i + k]!) > 50)) count++;
    }
    return count;
  }, [a, b, (except?.from ?? 1) / (except ? pageHeight : 0.5), (except?.to ?? 1) / (except ? pageHeight : 0.5)] as const);
}

/** The text of every page, with the spaces and line breaks that a reader finds in it. */
export async function readPages(bytes: Uint8Array): Promise<string[]> {
  const document = await openWithPdfjs(bytes);
  try {
    const pages: string[] = [];
    for (let i = 1; i <= document.numPages; i++) {
      const { items } = await (await document.getPage(i)).getTextContent();
      pages.push(items.map((item) => ('str' in item ? item.str + (item.hasEOL ? ' ' : '') : '')).join('').replace(/\s+/g, ' ').trim());
    }
    return pages;
  } finally {
    await document.loadingTask.destroy();
  }
}

/** One field of every kind, and a second page that shows the name again. */
export async function registration(): Promise<Uint8Array> {
  const doc = await makeForm(({ field, widget, drawing }) => {
    const MK = { BC: [0.5] };
    const name = field({ T: string('name'), TU: string('Full name'), FT: 'Tx' });
    const size = field({ T: string('size'), TU: string('Size'), FT: 'Btn', Ff: FLAG.radio | FLAG.noToggleToOff });
    const states = (state: string): Record<string, unknown> => ({ AS: 'Off', AP: { N: { [state]: drawing('0 0 1 rg 3 3 8 8 re f', 14, 14), Off: drawing('', 14, 14) } } });
    const Opt = [['NO', 'Norway'], ['FI', 'Finland'], ['BD', 'Bangladesh']].map((pair) => pair.map(string));
    return [
      [
        widget({ Rect: [72, 700, 312, 720], MK }, name),
        widget({ T: string('about'), TU: string('About you'), FT: 'Tx', Ff: FLAG.multiline, Rect: [72, 600, 312, 680], MK, DA: string('/Helv 10 Tf 0 g') }),
        widget({ T: string('code'), TU: string('Code'), FT: 'Tx', Ff: FLAG.comb, MaxLen: 6, Rect: [72, 560, 252, 584], MK }),
        widget({ T: string('news'), TU: string('Newsletter'), FT: 'Btn', Rect: [72, 520, 86, 534], MK, ...states('Yes') }),
        ...['S', 'M', 'L'].map((state, i) => widget({ Rect: [72 + 40 * i, 490, 86 + 40 * i, 504], MK, ...states(state) }, size)),
        widget({ T: string('country'), TU: string('Country'), FT: 'Ch', Ff: FLAG.combo, Opt, Rect: [72, 450, 232, 470], MK }),
        widget({ T: string('languages'), TU: string('Languages'), FT: 'Ch', Ff: FLAG.multiSelect, Opt: ['Bangla', 'English', 'Finnish'].map(string), Rect: [72, 370, 232, 430], MK }),
        widget({ T: string('number'), TU: string('Number'), FT: 'Tx', Ff: FLAG.readOnly, V: string('4711'), Rect: [350, 700, 450, 720], MK }),
        widget({ T: string('grade'), TU: string('Grade'), FT: 'Ch', Ff: FLAG.readOnly, Opt: ['A', 'B'].map(string), V: string('B'), Rect: [350, 600, 450, 640], MK, AP: { N: drawing('0 0 1 rg 2 2 96 18 re f', 100, 40) } }),
        widget({ T: string('pin'), TU: string('PIN'), FT: 'Tx', Ff: FLAG.password, Rect: [350, 660, 450, 680], MK }),
      ],
      [widget({ Rect: [72, 700, 312, 720], MK }, name), widget({ T: string('town'), TU: string('Town'), FT: 'Tx', Rect: [72, 660, 312, 680], MK })],
      [],
      [],
    ];
  });
  return doc.save();
}

/** Left, top, right and bottom of the two places to sign, in points. */
export const TENANT = [72, 692, 272, 732] as const;
export const LANDLORD = [300, 202, 500, 242] as const;

/** A contract of three pages that two people have to sign. */
export async function contract(): Promise<Uint8Array> {
  const rect = ([left, top, right, bottom]: readonly number[]): number[] => [left!, 792 - bottom!, right!, 792 - top!];
  const doc = await makeForm(({ widget }) => [
    [widget({ T: string('name'), TU: string('Full name'), FT: 'Tx', Rect: [72, 700, 312, 720], MK: { BC: [0.5] } }), widget({ T: string('tenant'), TU: string('Tenant'), FT: 'Sig', Rect: rect(TENANT) })],
    [],
    [widget({ T: string('landlord'), FT: 'Sig', Rect: rect(LANDLORD) })],
  ]);
  return doc.save();
}

const MANUAL = 'Read the manual before you start.';
export const PAYMENT = 'Payment is due within thirty days.';
const REVIEWED_SIZE = 16;
/** The area of some words in one of the lines, whose baseline is at `y`. */
export const wordsIn = (line: string, words: string, y: number): [number, number, number, number] => {
  const x = 72 + textWidth(line.slice(0, line.indexOf(words)), REVIEWED_SIZE);
  return [x, y - 4, x + textWidth(words, REVIEWED_SIZE), y + 13];
};

/** A page that two people have worked on, and a second one. */
export async function reviewed(): Promise<Uint8Array> {
  const doc = await pagesWithNotes(({ note, drawing }) => {
    const [link, marked] = [wordsIn(MANUAL, 'manual', 700), wordsIn(PAYMENT, 'thirty days', 640)];
    const comment = note('Text', [420, 640, 440, 660], { T: string('Anna'), Contents: string('Is this still right? I thought that we had agreed on sixty.') });
    return [[
      note('Link', link, { Border: [0, 0, 0], A: { S: 'URI', URI: string('https://example.com/manual') } }),
      note('Highlight', marked, { QuadPoints: quadsOf(marked), C: [1, 0.9, 0.2] }),
      comment,
      note('Popup', [450, 560, 590, 660], { Parent: comment }),
      note('Text', [420, 640, 440, 660], { T: string('Ben'), IRT: comment, Contents: string('Only until May.') }),
      note('Square', [60, 688, 400, 722], { C: [0.1, 0.5, 0.2], BS: { W: 2 } }),
      note('Stamp', [380, 400, 480, 450], { AP: { N: drawing('0.8 0.1 0.2 rg 0 0 100 50 re f', 100, 50) } }),
    ], []];
  }, { content: `BT /F1 ${REVIEWED_SIZE} Tf 72 700 Td (${MANUAL}) Tj 0 -60 Td (${PAYMENT}) Tj ET` });
  return doc.save({ useObjectStreams: false });
}

/** A page with a text box in a red frame on yellow paper, from 300 to 480 points and 180 to 240 points from the top left, and an answer to it. */
export async function withTextBox(): Promise<Uint8Array> {
  const doc = await pageWithNotes((tools) => {
    const box = acrobatBox(tools, [300, 552, 480, 612], { lines: ['Please check', 'the amounts.'], size: 14, border: 2, more: { T: string('Anna') } });
    return [box, tools.note('Text', [300, 552, 320, 572], { T: string('Ben'), IRT: box, Contents: string('They are right.') })];
  });
  return doc.save({ useObjectStreams: false });
}
