/** The scrolling view of all pages: how large they are, which ones are in sight, and how to get to another one. */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { Area } from '../../pdf/engines/annotations';
import type { OpenDocument } from './openDocument';

/** Space around the pages and between them, in pixels. */
export const MARGIN = 28;
export const GAP = 18;

/** Pixels per point at 100 %. */
export const FULL_SIZE = 4 / 3;
const [SMALLEST, LARGEST] = [0.1 * FULL_SIZE, 6 * FULL_SIZE];
/** A page is not opened larger than this, however wide the window is. */
const COMFORTABLE = 1.25 * FULL_SIZE;
const STEPS = [0.1, 0.25, 0.33, 0.5, 0.67, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5, 6].map((step) => step * FULL_SIZE);

/** A page that fills the width, or a fixed size. */
type Zoom = { fit: number; most: number } | { scale: number };

/** What someone sees, kept while they look at something else. */
export interface View {
  page: number;
  mode?: Zoom;
  top?: number;
}

/** A place in the document that stays where it is on the screen. */
interface Anchor {
  page: number;
  u: number;
  v: number;
  x: number;
  y: number;
}

export interface Stage {
  scroller: (element: HTMLDivElement | null) => void;
  frame: (page: number, element: HTMLDivElement | null) => void;
  /** Pixels of the screen per point. 0 until the size of the window is known. */
  zoom: number;
  /** The first and last page that are in sight or nearly so. */
  first: number;
  last: number;
  /** The page that someone is looking at. */
  page: number;
  zoomIn: () => void;
  zoomOut: () => void;
  fit: () => void;
  goTo: (page: number) => void;
  /** Brings a part of a page into the middle of the window, unless it can be seen well enough. */
  show: (page: number, area: Area) => void;
  /** The middle of what can be seen, in points of that page. */
  center: () => { page: number; x: number; y: number };
}

export function useStage({ sizes }: Pick<OpenDocument, 'sizes'>, memory: View): Stage {
  const [element, setElement] = useState<HTMLDivElement | null>(null);
  const frames = useRef(new Map<number, HTMLDivElement>());
  const anchor = useRef<Anchor>(null);
  const [view, setView] = useState({ width: 0, height: 0 });
  const [mode, setMode] = useState<Zoom>(memory.mode ?? { fit: 0, most: COMFORTABLE });
  const [range, setRange] = useState({ first: memory.page, last: memory.page, page: memory.page });
  memory.mode = mode;
  memory.page = range.page;

  const fitting = 'fit' in mode ? Math.min(mode.most, (view.width - 2 * MARGIN) / sizes[mode.fit]!.width) : mode.scale;
  const zoom = view.width === 0 ? 0 : Math.min(LARGEST, Math.max(SMALLEST, fitting));

  const tops = useMemo(() => {
    let top = MARGIN;
    return sizes.map(({ height }) => {
      const own = top;
      top += height * zoom + GAP;
      return own;
    });
  }, [sizes, zoom]);

  /** Remembers what is at a point of the window, by default in its middle. */
  const hold = useCallback((at?: { clientX: number; clientY: number }) => {
    if (!element) return;
    const box = element.getBoundingClientRect();
    const [x, y] = at ? [at.clientX, at.clientY] : [box.left + box.width / 2, box.top + box.height / 2];
    let nearest = Infinity;
    for (const [page, frame] of frames.current) {
      const rect = frame.getBoundingClientRect();
      const distance = Math.max(rect.top - y, 0, y - rect.bottom);
      if (distance >= nearest || rect.width === 0) continue;
      nearest = distance;
      anchor.current = { page, u: (x - rect.left) / rect.width, v: (y - rect.top) / rect.height, x, y };
    }
  }, [element]);

  useLayoutEffect(() => {
    if (!element) return;
    const measure = (): void => {
      const { clientWidth: width, clientHeight: height } = element;
      if (width === 0) return;
      hold();
      setView((old) => (old.width === width && old.height === height ? old : { width, height }));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [element, hold]);

  // Puts what was remembered back to where it was.
  const isStarted = useRef(false);
  useLayoutEffect(() => {
    if (!element || zoom === 0) return;
    if (!isStarted.current) {
      isStarted.current = true;
      element.scrollTop = memory.top ?? 0;
    } else if (anchor.current) {
      const { page, u, v, x, y } = anchor.current;
      const rect = frames.current.get(page)?.getBoundingClientRect();
      if (rect) element.scrollBy({ left: rect.left + u * rect.width - x, top: rect.top + v * rect.height - y, behavior: 'instant' });
    }
    anchor.current = null;
  }, [element, zoom, view, memory]);

  useLayoutEffect(() => {
    if (!element || zoom === 0) return;
    let request = 0;
    const update = (): void => {
      request = 0;
      const { scrollTop, clientHeight } = element;
      memory.top = scrollTop;
      const bottom = (page: number): number => tops[page]! + sizes[page]!.height * zoom;
      const [from, to, middle] = [scrollTop - 0.6 * clientHeight, scrollTop + 1.6 * clientHeight, scrollTop + 0.45 * clientHeight];
      let first = 0;
      while (first < sizes.length - 1 && bottom(first) < from) first++;
      let last = first;
      while (last < sizes.length - 1 && tops[last + 1]! < to) last++;
      let page = first;
      while (page < last && bottom(page) + GAP / 2 < middle) page++;
      setRange((old) => (old.first === first && old.last === last && old.page === page ? old : { first, last, page }));
    };
    const schedule = (): void => {
      request ||= requestAnimationFrame(update);
    };
    update();
    element.addEventListener('scroll', schedule, { passive: true });
    return () => {
      cancelAnimationFrame(request);
      element.removeEventListener('scroll', schedule);
    };
  }, [element, sizes, tops, zoom, view, memory]);

  const zoomTo = useCallback((next: Zoom, at?: { clientX: number; clientY: number }) => {
    hold(at);
    setMode(next);
  }, [hold]);

  // Zooming with the wheel would otherwise enlarge the whole window.
  useEffect(() => {
    if (!element) return;
    const onWheel = (event: WheelEvent): void => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      const factor = Math.exp(-Math.min(25, Math.max(-25, event.deltaY)) / 100);
      zoomTo({ scale: Math.min(LARGEST, Math.max(SMALLEST, zoom * factor)) }, event);
    };
    element.addEventListener('wheel', onWheel, { passive: false });
    return () => element.removeEventListener('wheel', onWheel);
  }, [element, zoom, zoomTo]);

  const scrollTo = useCallback((top: number, left?: number) => {
    if (!element) return;
    // Long ways take too long to watch.
    const isShort = Math.abs(top - element.scrollTop) < 3 * element.clientHeight && !matchMedia('(prefers-reduced-motion: reduce)').matches;
    element.scrollTo({ top, ...(left !== undefined && { left }), behavior: isShort ? 'smooth' : 'instant' });
  }, [element]);

  const goTo = useCallback((page: number) => scrollTo(tops[Math.min(sizes.length - 1, Math.max(0, page))]! - GAP), [scrollTo, sizes.length, tops]);

  const show = useCallback((page: number, { x, y, w, h }: Area) => {
    const frame = frames.current.get(page);
    if (!element || !frame || zoom === 0) return;
    /** Where to scroll along one side. What does not fit into the window begins at its edge. */
    const along = (start: number, size: number, from: number, length: number): number => {
      const seen = Math.min(start + size, from + length) - Math.max(start, from);
      return seen >= Math.min(size, 0.6 * length) ? from : start - Math.max(GAP, (length - size) / 2);
    };
    scrollTo(along(tops[page]! + y * zoom, h * zoom, element.scrollTop, element.clientHeight), along(frame.offsetLeft + x * zoom, w * zoom, element.scrollLeft, element.clientWidth));
  }, [element, scrollTo, tops, zoom]);

  const center = useCallback(() => {
    const { page } = range;
    const { width, height } = sizes[page]!;
    const [box, frame] = [element?.getBoundingClientRect(), frames.current.get(page)?.getBoundingClientRect()];
    if (!box || !frame || zoom === 0) return { page, x: width / 2, y: height / 2 };
    const middle = (low: number, high: number, start: number, size: number, length: number): number => (Math.max(low, start) + Math.min(high, start + size) - 2 * start) / 2 / size * length;
    return { page, x: middle(box.left, box.right, frame.left, frame.width, width), y: middle(box.top, box.bottom, frame.top, frame.height, height) };
  }, [element, range, sizes, zoom]);

  return {
    scroller: setElement,
    frame: useCallback((page, own) => void (own ? frames.current.set(page, own) : frames.current.delete(page)), []),
    zoom,
    ...range,
    zoomIn: () => zoomTo({ scale: STEPS.find((step) => step > zoom * 1.01) ?? LARGEST }),
    zoomOut: () => zoomTo({ scale: STEPS.findLast((step) => step < zoom * 0.99) ?? SMALLEST }),
    fit: () => zoomTo({ fit: range.page, most: LARGEST }),
    goTo,
    show,
    center,
  };
}
