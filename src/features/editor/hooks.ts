import { useEffect, useRef, useState, useSyncExternalStore, type RefObject } from 'react';
import { describeError } from '../../pdf/errors';
import { getDocumentProxy } from '../../pdf/renderers/documents';
import { toSource } from '../../components/tool/helpers';
import type { FileEntry } from '../../hooks/useFileList';
import { hasChanges } from './edits';
import type { Editor, EditorState } from './editor';
import type { OpenDocument } from './openDocument';
import { closeSession, openSession, startEngines, type Session } from './session';

export const useEditorState = (editor: Editor): EditorState => useSyncExternalStore(editor.subscribe, () => editor.state);

/** Renders again whenever more of the document has been read. Returns how often that was. */
export const useDocument = (document: OpenDocument): number => useSyncExternalStore(document.subscribe, () => document.version);

const nothing = (): (() => void) => () => undefined;
export const useHasChanges = (session: Session | undefined): boolean => useSyncExternalStore(session?.editor.subscribe ?? nothing, () => !!session && hasChanges(session.editor.state.edits));

/** Opens the chosen file for editing, and closes it when another one is chosen or the editor is left. */
export function useSession(entry: FileEntry | undefined): { session?: Session; error?: unknown; retry: () => void } {
  const [opened, setOpened] = useState<{ session?: Session; error?: unknown }>({});
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!entry) return;
    const engines = startEngines();
    let session: Session | undefined;
    let isLeft = false;
    (async () => {
      const original = await getDocumentProxy(entry.id);
      if (!original) throw new Error('The document is no longer open.');
      session = await openSession(await toSource(entry), original, engines);
      if (isLeft) closeSession(session);
      else setOpened({ session });
    })().catch((error: unknown) => {
      engines.close();
      if (isLeft) return;
      console.warn('The document could not be opened for editing.', describeError(error).message);
      setOpened({ error });
    });
    return () => {
      isLeft = true;
      if (session) closeSession(session);
      else engines.close();
      setOpened({});
    };
    // The entry gets new properties while it is open; only another file is another document.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entry?.id, attempt]);
  return { ...opened, retry: () => setAttempt((n) => n + 1) };
}

export function useDevicePixelRatio(): number {
  const [ratio, setRatio] = useState(devicePixelRatio);
  useEffect(() => {
    const query = matchMedia(`(resolution: ${ratio}dppx)`);
    const update = (): void => setRatio(devicePixelRatio);
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, [ratio]);
  return ratio;
}

/** The value, once it has not changed for a moment. */
export function useSettled<T>(value: T, delay: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), delay);
    return () => clearTimeout(timer);
  }, [value, delay]);
  return settled;
}

/** Always the newest version of a function, for listeners that stay. */
export function useLatest<T>(value: T): RefObject<T> {
  const ref = useRef(value);
  ref.current = value;
  return ref;
}
