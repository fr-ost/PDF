import { describe, expect, it } from 'vitest';
import { usualColor } from '@/features/editor/pageColor';

const pixels = (...colors: [r: number, g: number, b: number, count: number][]): Uint8ClampedArray =>
  new Uint8ClampedArray(colors.flatMap(([r, g, b, count]) => Array.from({ length: count }, () => [r, g, b, 255]).flat()));

describe('the colour of the page around an area', () => {
  it('is the one that most of it has', () => {
    expect(usualColor(pixels([0, 0, 0, 5], [250, 240, 230, 20], [255, 0, 0, 3]))).toBe('#faf0e6');
  });

  it('takes nearly equal shades together', () => {
    // A soft gradient or the noise of a scan, next to dark letters.
    expect(usualColor(pixels([250, 250, 250, 3], [252, 251, 250, 4], [251, 252, 252, 4], [20, 20, 20, 8]))).toBe('#fbfbfb');
  });

  it('is white when there is nothing to look at', () => {
    expect(usualColor(new Uint8ClampedArray())).toBe('#ffffff');
  });
});
