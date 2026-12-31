/** Text colours: the editor shows the colour a page really uses, whatever colour space it is in. */
import { PDFDict, PDFName, type PDFContext } from '@cantoo/pdf-lib';
import { describe, expect, it } from 'vitest';
import { colorSpace, toHex } from '@/pdf/text/color';
import { latin1, rawPdf } from '../helpers/rawPdf';

type Literal = Parameters<PDFContext['obj']>[0];

async function css(build: (context: PDFContext) => unknown, components: number[]): Promise<string> {
  const doc = await rawPdf((context) => [{ content: '', resources: { ColorSpace: { C: context.obj([build(context)] as Literal) } } }]);
  const spaces = doc.getPage(0).node.Resources()!.lookup(PDFName.of('ColorSpace'), PDFDict);
  const list = spaces.lookup(PDFName.of('C')) as unknown as { lookup(i: number): never };
  const space = colorSpace(list.lookup(0), undefined);
  return toHex(space.rgb(components));
}

const tint = (c1: number[], extra: Record<string, unknown> = {}) => ({ FunctionType: 2, Domain: [0, 1], C0: [0, 0, 0, 0], C1: c1, N: 1, ...extra });

describe('colour spaces', () => {
  it('converts the device spaces', async () => {
    expect(await css(() => 'DeviceGray', [0.5])).toBe('#808080');
    expect(await css(() => 'DeviceRGB', [1, 0.2, 0])).toBe('#ff3300');
    expect(await css(() => 'DeviceCMYK', [0, 0, 0, 0])).toBe('#ffffff');
    // The same dark tone PDF.js shows for pure black ink.
    expect(await css(() => 'DeviceCMYK', [0, 0, 0, 1])).toBe('#2c2e35');
  });

  it('uses the number of components of an ICC profile', async () => {
    const icc = (n: number) => (c: PDFContext) => ['ICCBased', c.register(c.stream('', { N: n }))];
    expect(await css(icc(1), [0])).toBe('#000000');
    expect(await css(icc(3), [0, 0, 1])).toBe('#0000ff');
    expect(await css(icc(4), [0, 0, 0, 0])).toBe('#ffffff');
  });

  it('evaluates spot colours through their tint function', async () => {
    expect(await css(() => ['Separation', 'Spot', 'DeviceRGB', { FunctionType: 2, Domain: [0, 1], C0: [1, 1, 1], C1: [0, 0.4, 0], N: 1 }], [1])).toBe('#006600');
    expect(await css(() => ['Separation', 'Black', 'DeviceCMYK', tint([0, 0, 0, 0])], [0])).toBe('#ffffff');
    expect(await css(() => ['Separation', 'All', 'DeviceCMYK', tint([1, 1, 1, 1])], [1])).toBe('#06060c');
  });

  it('evaluates sampled, stitching and calculator functions', async () => {
    const sampled = (c: PDFContext) => [
      'Separation', 'S', 'DeviceRGB',
      c.register(c.stream(latin1('\xff\xff\xff\x00\x00\xff'), { FunctionType: 0, Domain: [0, 1], Range: [0, 1, 0, 1, 0, 1], Size: [2], BitsPerSample: 8 })),
    ];
    expect(await css(sampled, [1])).toBe('#0000ff');
    expect(await css(sampled, [0.5])).toBe('#8080ff');
    const stitched = { FunctionType: 3, Domain: [0, 1], Bounds: [0.5], Encode: [0, 1, 0, 1], Functions: [
      { FunctionType: 2, Domain: [0, 1], C0: [1, 0, 0], C1: [0, 1, 0], N: 1 },
      { FunctionType: 2, Domain: [0, 1], C0: [0, 1, 0], C1: [0, 0, 1], N: 1 },
    ] };
    expect(await css(() => ['Separation', 'S', 'DeviceRGB', stitched], [1])).toBe('#0000ff');
    const calculator = (c: PDFContext) => [
      'Separation', 'S', 'DeviceRGB',
      c.register(c.stream('{ dup 0.5 gt { pop 0 0 1 } { 1 exch sub dup dup } ifelse }', { FunctionType: 4, Domain: [0, 1], Range: [0, 1, 0, 1, 0, 1] })),
    ];
    expect(await css(calculator, [1])).toBe('#0000ff');
    expect(await css(calculator, [0])).toBe('#ffffff');
  });

  it('looks up indexed colours and converts Lab', async () => {
    expect(await css((c) => ['Indexed', 'DeviceRGB', 1, c.register(c.stream(latin1('\x00\x00\x00\xff\x80\x00')))], [1])).toBe('#ff8000');
    expect(await css(() => ['Lab', { WhitePoint: [0.9505, 1, 1.089], Range: [-100, 100, -100, 100] }], [0, 0, 0])).toBe('#000000');
    expect(await css(() => ['Lab', { WhitePoint: [0.9505, 1, 1.089], Range: [-100, 100, -100, 100] }], [100, 0, 0])).toBe('#ffffff');
  });

  it('never fails on damaged definitions', async () => {
    for (const bad of [[], ['Nonsense'], ['Separation'], ['Separation', 'X', 'DeviceRGB', { FunctionType: 9 }], ['Indexed'], ['ICCBased']]) {
      expect(await css(() => bad, [1])).toMatch(/^#[0-9a-f]{6}$/);
    }
  });
});
