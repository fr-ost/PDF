import type { MouseEvent } from 'react';

/**
 * Click handler that ignores the second click of a double-click: for buttons
 * that appear where another button was just pressed, and for actions that must
 * not run twice. Clicks from the keyboard (detail 0) always count.
 */
export function onFirstClick(action: () => void): (event: MouseEvent) => void {
  return (event) => {
    if (event.detail <= 1) action();
  };
}
