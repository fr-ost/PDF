/** Signing in the editor: which places of a form are still open, and where a signature goes. */
import { beforeEach, describe, expect, it } from 'vitest';
import { Editor } from '@/features/editor/editor';
import type { PageModel } from '@/features/editor/shownText';
import { fitInto, redrawn, signatureAt, type CapturedSignature } from '@/features/editor/signing';
import type { EditorObject } from '@/pdf/engines/annotations';
import type { SignaturePlace } from '@/pdf/forms/model';
import { FontBook } from '@/pdf/text/metrics';
import type { FontInfo } from '@/pdf/text/model';

const arimo: FontInfo = { id: 'arimo-regular', family: 'Arimo', bold: false, italic: false, serif: false, mono: false, ascent: 0.9, descent: -0.2, widths: new Map([...'abcdefgh'].map((c) => [c, 0.5])), substitute: 'arimo-regular', isClose: true, bundled: true };
const book = new FontBook();
book.add([arimo]);
const page = (index: number): PageModel => ({ index, width: 600, height: 800, toView: [1, 0, 0, -1, 0, 800], fonts: book.page([]), text: { box: [0, 0, 600, 800], blocks: [], images: [], fields: [], fonts: [], newFonts: [], notes: [], isScan: false } });
const AREA = { x: 100, y: 500, w: 200, h: 40 };
/** The first two are beside each other. */
const signatures: SignaturePlace[] = [{ page: 0, area: AREA }, { page: 0, area: { ...AREA, x: 350 }, label: 'Witness' }, { page: 2, area: AREA }];
const drawn: CapturedSignature = { strokes: [[0, 0, 1, 1]], aspect: 3, color: '#1d4ed8' };

let editor: Editor;
beforeEach(() => {
  editor = new Editor({ pageCount: 3, page, book, form: { calculations: [], signatures } }, () => 0);
});
const open = (): number[] => editor.openPlaces().map((place) => signatures.indexOf(place));

describe('a place for a signature', () => {
  it('is open until something lies on it, and again when that is gone', () => {
    expect(open()).toEqual([0, 1, 2]);
    editor.add(signatureAt(signatures[1]!, drawn));
    expect(open()).toEqual([0, 2]);
    expect(editor.state.selected).toMatchObject({ page: 0, kind: 'object' });
    editor.undo();
    expect(open()).toEqual([0, 1, 2]);
    editor.redo();
    editor.select({ page: 0, kind: 'object', id: editor.state.edits.objects[0]!.id });
    editor.drag(editor.state.selected!)(0, -200);
    editor.drop();
    expect(open()).toEqual([0, 1, 2]);
  });

  it('is used up by everything that the saved file shows there', () => {
    const base = { page: 2, opacity: 1 };
    const objects: [EditorObject, boolean][] = [
      [{ ...base, id: 'a', type: 'draw', points: [110, 510, 200, 530, 290, 515], color: '#000000', width: 2 }, true],
      [{ ...base, id: 'b', type: 'text', x: 110, y: 510, align: 'left', chars: [...'abcd'].map((text) => ({ text, style: 0 })), styles: [{ font: 'arimo-regular', size: 20, color: '#000000', opacity: 1, rise: 0, spacing: 0, stretch: 1, slant: 0 }] }, true],
      [{ ...base, id: 'c', type: 'image', assetId: 'p', x: 120, y: 500, w: 60, h: 40 }, true],
      [{ ...base, id: 'd', type: 'link', url: 'example.com', ...AREA }, false],
      [{ ...base, id: 'e', type: 'rect', stroke: '#000000', strokeWidth: 1, fill: null, x: 90, y: 490, w: 220, h: 60 }, false],
      [{ ...base, id: 'f', page: 1, type: 'whiteout', color: '#ffffff', ...AREA }, false],
    ];
    for (const [object, isUsed] of objects) {
      editor.add(object);
      expect(open().includes(2), object.type).toBe(!isUsed);
      editor.undo();
    }
  });

  it('is found one after the other, wherever someone is', () => {
    const next = (page?: number): number => signatures.indexOf(editor.nextPlace(page)!);
    expect([next(), next(1), next(2)]).toEqual([0, 2, 2]);
    const seen = [0, 0, 0, 0].map(() => {
      editor.showPlace(editor.nextPlace()!);
      return signatures.indexOf(editor.state.place!);
    });
    // Behind the last one comes the first one.
    expect(seen).toEqual([0, 1, 2, 0]);
    // The signature that is selected says where someone is.
    editor.add(signatureAt(signatures[1]!, drawn));
    expect(next()).toBe(2);
    editor.add(signatureAt(signatures[2]!, drawn));
    expect(next()).toBe(0);
    editor.add(signatureAt(signatures[0]!, drawn));
    expect(editor.nextPlace()).toBeUndefined();
  });

  it('does not exist on the pages after the last one', () => {
    editor = new Editor({ pageCount: 9, page, book, form: { calculations: [], signatures: signatures.slice(0, 1) } });
    expect(editor.nextPlace(5)).toBe(signatures[0]);
  });

  it('is known for what lies on it', () => {
    const inPlace = signatureAt(signatures[1]!, drawn);
    const free = { ...inPlace, id: 'free', y: 100 };
    for (const object of [inPlace, free, { ...inPlace, id: 'other page', page: 1 }]) editor.add(object);
    expect([inPlace.id, 'free', 'other page', 'unknown'].map((id) => editor.placeOf({ page: 0, kind: 'object', id }))).toEqual([signatures[1], undefined, undefined, undefined]);
  });

  it('gets the keyboard when someone asks for it', () => {
    editor.select({ page: 1, kind: 'object', id: 'x' });
    editor.showPlace(signatures[2]!);
    expect(editor.state).toMatchObject({ place: signatures[2], tool: 'edit' });
    expect(editor.state.selected).toBeUndefined();
    editor.leavePlace(signatures[0]!);
    expect(editor.state.place).toBe(signatures[2]);
    editor.leavePlace(signatures[2]!);
    expect(editor.state.place).toBeUndefined();
    editor.showPlace(signatures[2]!);
    editor.add(signatureAt(signatures[2]!, drawn));
    expect(editor.state.place).toBeUndefined();
  });
});

describe('a signature', () => {
  it('is as large as its place allows, in the middle of it', () => {
    expect(fitInto({ x: 0, y: 0, w: 200, h: 40 }, 2)).toEqual({ x: 60, y: 0, w: 80, h: 40 });
    expect(fitInto({ x: 10, y: 20, w: 100, h: 100 }, 4)).toEqual({ x: 10, y: 57.5, w: 100, h: 25 });
    const object = signatureAt(signatures[0]!, drawn);
    expect(object).toMatchObject({ page: 0, type: 'signature', strokes: drawn.strokes, color: '#1d4ed8', opacity: 1 });
    // It keeps a little distance from the edge.
    expect(object.h).toBeGreaterThan(30);
    expect(object.h).toBeLessThan(40);
    expect(object.w / object.h).toBeCloseTo(3);
    expect(object.x + object.w / 2).toBeCloseTo(200);
    expect(object.y + object.h / 2).toBeCloseTo(520);
  });

  it('can be drawn again where it is', () => {
    const wide = { ...drawn, aspect: 6, color: '#111827' };
    // In a place of the form, it fills that again.
    const inPlace = signatureAt(signatures[0]!, drawn);
    expect(redrawn(inPlace, wide, signatures[0])).toEqual({ ...signatureAt(signatures[0]!, wide), id: inPlace.id });
    // Anywhere else, it stays about as large as it was.
    const free = { ...inPlace, x: 20, y: 20, w: 90, h: 30 };
    const next = redrawn(free, wide, undefined);
    expect(next.w * next.h).toBeCloseTo(2700);
    expect(next.w / next.h).toBeCloseTo(6);
    expect([next.x + next.w / 2, next.y + next.h / 2]).toEqual([expect.closeTo(65), expect.closeTo(35)]);
    expect(redrawn(next, drawn, undefined)).toMatchObject({ w: expect.closeTo(90) as number, h: expect.closeTo(30) as number });
  });
});
