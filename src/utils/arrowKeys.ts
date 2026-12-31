import type { KeyboardEvent } from 'react';

/**
 * Key handler for a group of options that is one tab stop (radio buttons,
 * tabs): an arrow key moves the focus and chooses the option it lands on, as
 * in native radio groups. With `columns`, ↑ and ↓ move by a row of a grid.
 */
export function chooseWithArrowKeys(event: KeyboardEvent<HTMLElement>, columns = 1): void {
  const steps: Record<string, number | undefined> = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: columns, ArrowUp: -columns };
  const step = steps[event.key];
  if (!step || event.altKey || event.ctrlKey || event.metaKey) return;
  const options = [...event.currentTarget.querySelectorAll<HTMLElement>('[role="radio"], [role="tab"]')];
  const next = options[(options.indexOf(event.target as HTMLElement) + step + options.length) % options.length];
  event.preventDefault();
  next?.focus();
  next?.click();
}
