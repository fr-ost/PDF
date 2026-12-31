/**
 * Scrolls to an element at once. Cards that were never on the screen have an
 * estimated height, so the element moves again when those around it are drawn.
 */
export function bringIntoView(element: Element): void {
  let [last, calm] = [Number.NaN, 0];
  const step = (frames: number): void => {
    element.scrollIntoView({ block: 'nearest', behavior: 'instant' });
    const { top } = element.getBoundingClientRect();
    calm = top === last ? calm + 1 : 0;
    last = top;
    if (calm < 3 && frames > 0 && element.isConnected) requestAnimationFrame(() => step(frames - 1));
  };
  step(30);
}
