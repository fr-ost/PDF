/** One page of the document: its picture, what was added to it, and what can be done with both. */
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useToast } from '../../components/ui/Toast';
import type { Answers, SignaturePlace } from '../../pdf/forms/model';
import { byId } from '../../utils/byId';
import type { Match } from './editor';
import type { ShownAnswers } from './fields';
import { useDocument, useEditorState, useLatest } from './hooks';
import { ObjectLayers } from './ObjectLayers';
import { PagePainter, type Live } from './pagePainter';
import { PageOverlay } from './PageOverlay';
import { cornersOf } from './pictures';
import type { Session } from './session';

/** More pixels than this take too long to draw. Pages in high magnification are drawn a little less sharp. */
const MAX_PIXELS = 24_000_000;
const NO_ANSWERS: Answers = {};

export const PageView = memo(function PageView({ session, index, zoom, scale, matches, current, onSign }: {
  session: Session;
  index: number;
  /** Pixels per point as the browser counts them. */
  zoom: number;
  /** Pixels of the screen per point, for drawing the page. */
  scale: number;
  /** What was found on this page. */
  matches: readonly Match[];
  current: Match | undefined;
  onSign: (place: SignaturePlace) => void;
}) {
  const { document, editor, fonts } = session;
  const state = useEditorState(editor);
  const version = useDocument(document);
  const toast = useToast();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const painter = useRef<PagePainter>(null);
  const { width, height } = document.sizes[index]!;
  const page = document.page(index);
  const edits = state.edits.pages[index];
  const { selected } = state;
  const isTyping = state.typing !== undefined && !state.isDragging;
  const [picture, setPicture] = useState<ShownAnswers>();

  useEffect(() => {
    // Pages that someone only scrolls past are not read.
    const timer = setTimeout(() => void document.read(index), 60);
    return () => clearTimeout(timer);
  }, [document, index]);

  const showError = useLatest(() => toast.show(`Page ${index + 1} cannot be shown with this change. It may still be saved correctly.`, 'error'));
  useLayoutEffect(() => {
    const own = new PagePainter(document, index, fonts, canvasRef.current!, {
      onError: (error) => {
        console.warn(`Page ${index + 1} could not be drawn.`, error);
        showError.current();
      },
      onPaint: (_, shown) => {
        const next = { fields: shown?.fields ?? NO_ANSWERS, isChanged: shown !== undefined };
        setPicture((old) => (old && old.fields === next.fields && old.isChanged === next.isChanged ? old : next));
      },
      onNotes: (after, notes) => {
        if (document.page(index)?.text.notes.length) editor.showNotes(index, after, notes);
      },
    });
    painter.current = own;
    return () => own.close();
  }, [document, editor, fonts, index, showError]);

  const live = useMemo((): Live | undefined => {
    if (selected?.page !== index) return undefined;
    if (selected.kind === 'block') {
      // Only the exact picture can move a text box with its frame.
      const shown = isTyping || !byId(page?.text.blocks, selected.id)?.box ? editor.shown(selected) : undefined;
      return shown && { part: { block: selected.id }, shown };
    }
    const picture = editor.picture(selected);
    return picture && page && { part: { image: selected.id }, corners: cornersOf(picture, page.toView, picture.change?.matrix) };
    // The editor is asked for what these say has changed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editor, selected, edits, page, index, isTyping]);

  useLayoutEffect(() => {
    painter.current?.update({ edits, scale: Math.min(scale, Math.sqrt(MAX_PIXELS / (width * height))), live });
  }, [edits, scale, live, width, height]);

  return (
    <>
      <canvas ref={canvasRef} className="absolute inset-0 h-full w-full" aria-hidden />
      <ObjectLayers session={session} index={index} />
      <PageOverlay session={session} index={index} state={state} version={version} zoom={zoom} matches={matches} current={current} canvas={canvasRef} picture={picture} onSign={onSign} />
    </>
  );
});
