/** Finds the colour that covers something on a page without being noticed. */

/** Shades that differ less than this are the same colour. */
const STEP = 12;

/** The colour that most pixels have. */
export function usualColor(data: Uint8ClampedArray): string {
  const groups = new Map<string, [count: number, r: number, g: number, b: number]>();
  for (let i = 0; i < data.length; i += 4) {
    const [r, g, b] = [data[i]!, data[i + 1]!, data[i + 2]!];
    const key = [r, g, b].map((v) => Math.round(v / STEP)).join();
    const group = groups.get(key) ?? [0, 0, 0, 0];
    groups.set(key, [group[0] + 1, group[1] + r, group[2] + g, group[3] + b]);
  }
  const [count, ...sums] = [...groups.values()].reduce((best, next) => (next[0] > best[0] ? next : best), [0, 0, 0, 0]);
  if (!count) return '#ffffff';
  return `#${sums.map((sum) => Math.round(sum / count).toString(16).padStart(2, '0')).join('')}`;
}

/** The colour of the page right around an area, given in points. */
export function colorAround(canvas: HTMLCanvasElement, scale: number, { x, y, w, h }: { x: number; y: number; w: number; h: number }): string {
  const context = canvas.getContext('2d');
  const [left, top] = [Math.max(0, Math.floor(x * scale) - 2), Math.max(0, Math.floor(y * scale) - 2)];
  const [right, bottom] = [Math.min(canvas.width, Math.ceil((x + w) * scale) + 2), Math.min(canvas.height, Math.ceil((y + h) * scale) + 2)];
  if (!context || right - left < 2 || bottom - top < 2) return '#ffffff';
  const [width, height] = [right - left, bottom - top];
  const sides = [[left, top, width, 1], [left, bottom - 1, width, 1], [left, top, 1, height], [right - 1, top, 1, height]] as const;
  const parts = sides.map(([sx, sy, sw, sh]) => context.getImageData(sx, sy, sw, sh).data);
  const all = new Uint8ClampedArray(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    all.set(part, at);
    at += part.length;
  }
  return usualColor(all);
}
