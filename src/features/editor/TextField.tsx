/**
 * The text field behind the caret. It is invisible and holds the text that is
 * being edited, so that typing, pasting, dictation and input methods all work
 * the way they do everywhere else. The page itself shows the letters.
 */
import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { isMac } from '../../app/shell/CommandPalette';
import { applyMatrix } from '../../pdf/matrix';
import type { CaretMove, Editor, Item, Typing } from './editor';
import { useLatest } from './hooks';
import type { ShownText } from './shownText';
import { toggleFace, toggleLine } from './textCommands';
import { plainText } from './typing';

/** What a key does to the caret, where the field's own idea of a line is not that of the page. */
function moveOf({ key, ctrlKey, metaKey, altKey }: KeyboardEvent): CaretMove | undefined {
  const mod = isMac ? metaKey : ctrlKey;
  if (altKey || (isMac && ctrlKey)) return undefined;
  switch (key) {
    case 'ArrowUp':
      return isMac && mod ? 'start' : mod ? undefined : 'up';
    case 'ArrowDown':
      return isMac && mod ? 'end' : mod ? undefined : 'down';
    case 'ArrowLeft':
      return isMac && mod ? 'lineStart' : undefined;
    case 'ArrowRight':
      return isMac && mod ? 'lineEnd' : undefined;
    case 'Home':
      return mod ? 'start' : 'lineStart';
    case 'End':
      return mod ? 'end' : 'lineEnd';
    default:
      return undefined;
  }
}

/** Whether someone is looking for something, and wants to go on writing there. */
const isSearching = (): boolean => document.activeElement?.closest('[data-find-bar]') != null;

interface TextFieldProps {
  editor: Editor;
  item: Item;
  shown: ShownText;
  typing: Typing;
  zoom: number;
  /** Whether the caret follows a pointer. The page must not move below it. */
  isPointing: () => boolean;
  /** Called when the keyboard leaves the text but not the page. */
  onLeave: () => void;
}

export const TextField = forwardRef<HTMLTextAreaElement, TextFieldProps>(function TextField({ editor, item, shown, typing, zoom, isPointing, onLeave }, ref) {
  const field = useRef<HTMLTextAreaElement>(null);
  useImperativeHandle(ref, () => field.current!);
  /** What an input method is putting together. It gets into the document when it is finished. */
  const [composed, setComposed] = useState<string>();
  const isComposing = useRef(false);
  const text = plainText(shown.text.chars);
  const { anchor, caret } = typing;

  useLayoutEffect(() => {
    const element = field.current!;
    if (isComposing.current) return;
    if (element.value !== text) element.value = text;
    const [from, to] = [Math.min(anchor, caret.offset), Math.max(anchor, caret.offset)];
    const isBackward = caret.offset < anchor;
    if (element.selectionStart !== from || element.selectionEnd !== to || (from !== to && (element.selectionDirection === 'backward') !== isBackward)) element.setSelectionRange(from, to, isBackward ? 'backward' : 'forward');
  });

  useEffect(() => {
    if (!isSearching()) field.current!.focus({ preventScroll: true });
  }, [item.page, item.kind, item.id]);

  const { s, top, bottom } = shown.layout.caret(caret);
  const [x, y] = applyMatrix(shown.matrix, s, top);
  const height = Math.max(8, (top - bottom) * zoom);
  const { matrix } = shown;

  // Keeps the caret in sight.
  const place = useRef<HTMLDivElement>(null);
  const isHeld = useLatest(isPointing);
  useEffect(() => {
    if (!isHeld.current()) place.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [caret, item.page, item.id, isHeld]);

  const apply = (element: HTMLTextAreaElement): void => editor.type(element.value, element.selectionEnd);

  const onSelect = (event: FormEvent<HTMLTextAreaElement>): void => {
    const { value, selectionStart, selectionEnd, selectionDirection } = event.currentTarget;
    // While the text differs, the change itself is still to come.
    if (isComposing.current || value !== text) return;
    const [from, to] = selectionDirection === 'backward' ? [selectionEnd, selectionStart] : [selectionStart, selectionEnd];
    if (from !== anchor || to !== caret.offset) editor.setCaret(from, { offset: to });
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (event.nativeEvent.isComposing) return;
    const move = moveOf(event);
    const key = event.key.toLowerCase();
    const isCommand = (event.ctrlKey || event.metaKey) && !event.altKey;
    const commands: Record<string, () => void> = {
      z: () => (event.shiftKey ? editor.redo() : editor.undo()),
      y: () => editor.redo(),
      b: () => toggleFace(editor, 'bold', true),
      i: () => toggleFace(editor, 'italic', true),
      u: () => toggleLine(editor, 'underline', true),
    };
    if (key === 'tab' && !editor.selectNext(item.page, event.shiftKey ? -1 : 1)) return;
    // Escape closes an open menu first. The browser does that.
    if (key === 'escape' && document.querySelector(':popover-open')) return;
    if (move) editor.moveCaret(move, event.shiftKey);
    else if (key === 'escape') editor.escape();
    else if (isCommand && commands[key]) commands[key]();
    else if (key !== 'tab') return;
    event.preventDefault();
    if (!editor.state.typing) onLeave();
  };

  return (
    <div ref={place} className="pointer-events-none absolute scroll-m-16" style={{ left: x * zoom, top: y * zoom, height, width: 1, transform: `matrix(${matrix[0]},${matrix[1]},${-matrix[2]},${-matrix[3]},0,0)`, transformOrigin: '0 0' }}>
      <textarea
        ref={field}
        aria-label="Text on the page"
        data-testid="text-editor"
        data-text-field
        wrap="off"
        rows={1}
        spellCheck={false}
        autoCapitalize="off"
        autoComplete="off"
        autoCorrect="off"
        className="absolute inset-0 h-full w-px resize-none overflow-hidden whitespace-pre border-0 bg-transparent p-0 text-transparent caret-transparent opacity-0 outline-none"
        style={{ fontSize: height * 0.8, lineHeight: `${height}px` }}
        defaultValue=""
        onInput={(event) => {
          if (!isComposing.current) apply(event.currentTarget);
        }}
        onSelect={onSelect}
        onKeyDown={onKeyDown}
        onBeforeInput={(event) => {
          // The document has its own history.
          const { inputType } = event.nativeEvent as unknown as InputEvent;
          if (inputType === 'historyUndo' || inputType === 'historyRedo') event.preventDefault();
        }}
        onCompositionStart={() => {
          isComposing.current = true;
          setComposed('');
        }}
        onCompositionUpdate={(event) => setComposed(event.data)}
        onCompositionEnd={(event) => {
          isComposing.current = false;
          setComposed(undefined);
          apply(event.currentTarget);
        }}
      />
      {composed ? (
        <span className="absolute left-0 top-0 whitespace-pre border-b border-black bg-white px-0.5 text-black shadow-card" style={{ fontSize: height * 0.75, lineHeight: `${height}px` }}>
          {composed}
        </span>
      ) : null}
    </div>
  );
});
