/**
 * Many buttons disappear with what they start: run, cancel, start over,
 * remove a file. The browser then drops the focus, so the keyboard begins
 * again at the top of the page and a screen reader says nothing. These
 * helpers move the focus on to whatever took the place of the button.
 */
import { useEffect, useRef, type RefObject } from 'react';

/** Focuses an element, unless the user is busy elsewhere (in a dialog, in the sidebar, in a field that is still there). */
export function takeLostFocus(el: Element | null | undefined, options?: FocusOptions): void {
  // A dropped focus is on <body>, or on a container of the element that takes focus from clicks.
  if (el instanceof HTMLElement && document.activeElement?.contains(el)) el.focus(options);
}

/** Moves a dropped focus to the element that `target` finds when `step` changes. */
export function useFocusOnStep<T>(step: T, target: (before: T) => HTMLElement | null): void {
  const last = useRef(step);
  const find = useRef(target);
  find.current = target;
  useEffect(() => {
    const before = last.current;
    last.current = step;
    if (before !== step) takeLostFocus(find.current(before), { preventScroll: true });
  }, [step]);
}

/** When an item is removed while the focus is in it, moves the focus to the item that takes its place. The items, or something in them, must be focusable. */
export function useFocusAfterRemoval(list: RefObject<HTMLElement | null>, count: number): void {
  const last = useRef({ count, index: -1 });
  useEffect(() => {
    const onFocus = (e: FocusEvent) => {
      last.current.index = [...(list.current?.children ?? [])].findIndex((item) => item.contains(e.target as Node));
    };
    document.addEventListener('focusin', onFocus);
    return () => document.removeEventListener('focusin', onFocus);
  }, [list]);
  useEffect(() => {
    const removed = count < last.current.count;
    last.current.count = count;
    const items = list.current?.children;
    if (!removed || !items || last.current.index < 0) return;
    const item = items[Math.min(last.current.index, items.length - 1)];
    takeLostFocus(item?.matches('[tabindex]') ? item : item?.querySelector('[tabindex]'));
  }, [list, count]);
}
