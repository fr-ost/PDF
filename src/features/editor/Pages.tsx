/** All pages below each other. Only those in sight are drawn. */
import { useMemo, type ReactNode } from 'react';
import type { SignaturePlace } from '../../pdf/forms/model';
import type { Match } from './editor';
import { useDevicePixelRatio, useEditorState, useSettled } from './hooks';
import { PageView } from './PageView';
import type { Session } from './session';
import { GAP, MARGIN, type Stage } from './useStage';

const NONE: readonly Match[] = [];
/** Room below the last page, for the controls that float there. */
const BELOW = 76;

export function Pages({ session, stage, matches, current, onSign, children }: { session: Session; stage: Stage; matches: readonly Match[]; current: Match | undefined; /** Has to stay the same function. */ onSign: (place: SignaturePlace) => void; children?: ReactNode }) {
  const { document, editor } = session;
  const { selected, field, place } = useEditorState(editor);
  const ratio = useDevicePixelRatio();
  const { zoom } = stage;
  // While someone zooms, the pictures are stretched.
  const drawn = useSettled(zoom, 140) || zoom;
  const found = useMemo(() => {
    const byPage = new Map<number, Match[]>();
    for (const match of matches) byPage.set(match.item.page, [...(byPage.get(match.item.page) ?? []), match]);
    return byPage;
  }, [matches]);
  return (
    <div ref={stage.scroller} className="relative min-h-0 min-w-0 flex-1 overflow-auto overscroll-contain" data-testid="pages">
      <div className="mx-auto flex w-max min-w-full flex-col items-center" style={{ padding: MARGIN, paddingBottom: BELOW, gap: GAP }}>
        {zoom > 0
          ? document.sizes.map(({ width, height }, page) => {
              // What someone works on stays, wherever they scroll.
              const isShown = (page >= stage.first && page <= stage.last) || page === selected?.page || page === field?.page || page === place?.page;
              // Whole pixels of the screen, so that nothing is blurred.
              const size = (points: number): number => Math.max(1, Math.floor(points * zoom * ratio)) / ratio;
              return (
                <div key={page} ref={(element) => stage.frame(page, element)} className="page-sheet page-shadow relative isolate shrink-0 bg-white" style={{ width: size(width), height: size(height) }} data-testid="editor-page">
                  {isShown ? <PageView session={session} index={page} zoom={zoom} scale={drawn * ratio} matches={found.get(page) ?? NONE} current={current?.item.page === page ? current : undefined} onSign={onSign} /> : null}
                </div>
              );
            })
          : null}
      </div>
      {children}
    </div>
  );
}
