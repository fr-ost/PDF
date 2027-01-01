/** The sample document of the editor captures, and the editor with some work done in it. */
import type { BrowserContext, Page } from '@playwright/test';
import { PDFDocument } from '@cantoo/pdf-lib';
import { click, drag, locate, overlayOf, print } from '../e2e/editorHelpers';
import { addFiles, expect, openTool, pdfFile } from '../e2e/fixtures';

const PAGE = `
  @page { size: 595pt 842pt; margin: 0 }
  * { box-sizing: border-box }
  body { margin: 0; font: 10.5pt/1.55 Inter, "Liberation Sans", sans-serif; color: #1f2430 }
  section { position: relative; height: 842pt; padding: 34pt 56pt; break-after: page; overflow: hidden }
  header { display: flex; justify-content: space-between; align-items: center; font-weight: 600; color: #0f766e }
  header span:last-child { font-weight: 400; color: #6b7280 }
  .mark { display: inline-block; width: 15pt; height: 15pt; margin-right: 7pt; vertical-align: -3pt; border-radius: 4pt 9pt; background: #0f766e }
  h1 { font: 700 25pt/1.15 Inter, sans-serif; letter-spacing: -0.5pt; margin: 20pt 0 9pt }
  h2 { font: 650 13pt/1.3 Inter, sans-serif; margin: 15pt 0 4pt }
  p { margin: 0 }
  table { width: 100%; border-collapse: collapse; margin-top: 2pt; font: inherit }
  td, th { padding: 3.5pt 0; border-bottom: 0.75pt solid #e2e5ea; text-align: left; font-weight: 400 }
  th { color: #6b7280; font-size: 9pt }
  td:last-child, th:last-child { text-align: right }
  tr:last-child td { font-weight: 650; border: 0 }
  .sign { display: flex; gap: 60pt; margin-top: 48pt }
  .sign div { flex: 1; border-top: 0.75pt solid #9aa1ad; padding-top: 5pt; font-size: 9pt; color: #6b7280 }`;

const top = (number: number): string => `<header><span><i class="mark"></i>Harbor &amp; Pine Studio</span><span>Page ${number} of 3</span></header>`;

/** A proposal of three pages, printed like any web page. */
export async function proposal(context: BrowserContext): Promise<Uint8Array> {
  const printed = await print(context, `<style>${PAGE}</style>
    <section>${top(1)}
      <h1>A new website for Lumen Coffee</h1>
      <p>Thank you for the warm welcome in your roastery last week. This proposal describes how we would rebuild your website, what it costs and when it can be ready.</p>
      <h2>What you get</h2>
      <p>A new design for phones and computers, an online shop with up to 60 products, and training for your team. All texts and pictures stay yours, and you can move to another provider at any time.</p>
      <h2>Cost and schedule</h2>
      <table>
        <tr><th>Step</th><th>Time</th><th>Price</th></tr>
        <tr><td>Design</td><td>3 weeks</td><td>$4,200</td></tr>
        <tr><td>Online shop</td><td>4 weeks</td><td>$5,600</td></tr>
        <tr><td>Launch and training</td><td>1 week</td><td>$900</td></tr>
        <tr><td>Total</td><td>8 weeks</td><td>$10,700</td></tr>
      </table>
      <p style="margin-top:9pt">The first draft is ready on 8 February. Payment is due 30 days after the launch.</p>
      <div class="sign"><div>For Lumen Coffee</div><div>For Harbor &amp; Pine Studio</div></div>
    </section>
    <section>${top(2)}
      <h1>How we work</h1>
      <p>We meet once a week and show you what is new. You can try every version on your own phone, and nothing goes online before you agree.</p>
      <h2>Design</h2>
      <p>We start with three directions and turn your favorite into a full design. Your colors and your logo stay as they are.</p>
      <h2>Online shop</h2>
      <p>Customers pay by card or on delivery. Orders arrive by email and in a list that your team can sort, print and export.</p>
      <h2>Launch and training</h2>
      <p>We move your current pages, check every link and show your team how to add products, change prices and write news.</p>
    </section>
    <section>${top(3)}
      <h1>Questions and answers</h1>
      <h2>Who looks after the website later?</h2>
      <p>You do, with the training that is part of this proposal. We are there for the first three months and answer within one working day.</p>
      <h2>What if we need more than 60 products?</h2>
      <p>The shop can grow. Every 50 additional products take one day.</p>
    </section>`);
  const doc = await PDFDocument.load(printed);
  while (doc.getPageCount() > 3) doc.removePage(doc.getPageCount() - 1);
  doc.setTitle('A new website for Lumen Coffee');
  return doc.save();
}

/** A signature, drawn in a box of 1 × 1. */
const SIGNATURE = [
  [[0.06, 0.62], [0.1, 0.4], [0.17, 0.16], [0.21, 0.12], [0.2, 0.3], [0.14, 0.62], [0.11, 0.84], [0.16, 0.86], [0.24, 0.62], [0.28, 0.5], [0.28, 0.64], [0.32, 0.66], [0.37, 0.5], [0.39, 0.52], [0.38, 0.66], [0.43, 0.64], [0.47, 0.48], [0.5, 0.48], [0.49, 0.62], [0.53, 0.66], [0.58, 0.46], [0.63, 0.2], [0.65, 0.14], [0.62, 0.4], [0.61, 0.64], [0.66, 0.6], [0.72, 0.5], [0.76, 0.56], [0.82, 0.58], [0.95, 0.46]],
  [[0.3, 0.86], [0.5, 0.79], [0.8, 0.76]],
];

async function sign(app: Page): Promise<void> {
  const pad = (await app.getByTestId('signature-pad').boundingBox())!;
  const at = ([x, y]: number[]): [number, number] => [pad.x + x! * pad.width, pad.y + y! * pad.height];
  for (const stroke of SIGNATURE) {
    await app.mouse.move(...at(stroke[0]!));
    await app.mouse.down();
    for (const point of stroke.slice(1)) await app.mouse.move(...at(point), { steps: 4 });
    await app.mouse.up();
  }
  await app.getByTestId('use-signature').click();
}

/** Opens the proposal, signs it, highlights a sentence and leaves two words of a paragraph selected. */
export async function workInEditor(app: Page, context: BrowserContext): Promise<void> {
  const bytes = await proposal(context);
  await openTool(app, 'edit');
  await addFiles(app, [pdfFile('proposal.pdf', bytes)]);
  await expect(app.getByTestId('page-text').first()).toBeAttached();
  await app.waitForTimeout(800);

  await app.getByTestId('tool-signature').click();
  await sign(app);
  const line = await locate(bytes, 'For Lumen Coffee');
  const signature = app.getByTestId('object-signature');
  await expect(signature).toBeVisible();
  const area = async (): Promise<{ left: number; top: number; right: number; bottom: number }> => {
    const [box, page] = [(await signature.boundingBox())!, (await overlayOf(app).boundingBox())!];
    const scale = page.width / 595;
    return { left: (box.x - page.x) / scale, top: (box.y - page.y) / scale, right: (box.x + box.width - page.x) / scale, bottom: (box.y + box.height - page.y) / scale };
  };
  const first = await area();
  await drag(app, { x: first.right, y: first.bottom }, { x: first.left + 0.68 * (first.right - first.left), y: first.top + 0.68 * (first.bottom - first.top) });
  const { left, top, right, bottom } = await area();
  const [x, y] = [(left + right) / 2, (top + bottom) / 2];
  await drag(app, { x, y }, { x: line.x + 34, y: line.y - 9 - (bottom - top) / 2 });

  await app.getByTestId('tool-highlight').click();
  const payment = await locate(bytes, 'Payment is due 30 days after the launch.');
  await drag(app, { x: payment.x - 106, y: payment.y }, { x: payment.x + 101, y: payment.y });

  await app.getByTestId('tool-edit').click();
  const words = await locate(bytes, '60 products');
  await click(app, { x: words.x - 24, y: words.y });
  for (const key of ['Shift+Control+ArrowRight', 'Shift+Control+ArrowRight']) await app.keyboard.press(key);
}
