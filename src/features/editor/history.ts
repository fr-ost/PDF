/** Undo and redo. */
import { isEqual } from '../../utils/isEqual';

export interface History<T> {
  past: readonly T[];
  present: T;
  future: readonly T[];
  /** The step that further changes of the same kind are added to. */
  open?: { key: string; at: number };
}

const LIMIT = 200;
/** Pause that starts a new step while someone is typing, in milliseconds. */
const PAUSE = 1000;

export const emptyHistory = <T>(present: T): History<T> => ({ past: [], present, future: [] });

/** Records a change. Changes with the same key belong to one step, unless there is a pause between them. */
export function record<T>(history: History<T>, value: T, key: string | undefined, now: number): History<T> {
  if (isEqual(value, history.present)) return history;
  const { past, present, open } = history;
  const continues = key !== undefined && open?.key === key && now - open.at < PAUSE && past.length > 0;
  const before = continues ? past : [...past, present].slice(-LIMIT);
  // Back where the step began: there is nothing to undo.
  if (isEqual(value, before.at(-1))) return { past: before.slice(0, -1), present: before.at(-1)!, future: [] };
  return { past: before, present: value, future: [], ...(key !== undefined && { open: { key, at: now } }) };
}

export function undo<T>({ past, present, future }: History<T>): History<T> {
  return past.length ? { past: past.slice(0, -1), present: past.at(-1)!, future: [present, ...future] } : { past, present, future };
}

export function redo<T>({ past, present, future }: History<T>): History<T> {
  return future.length ? { past: [...past, present], present: future[0]!, future: future.slice(1) } : { past, present, future };
}
