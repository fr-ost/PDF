/** Which page is in sight and how large it is, at the bottom of the pages. */
import { useState } from 'react';
import { ChevronDown, ChevronUp, MoveHorizontal, ZoomIn, ZoomOut } from 'lucide-react';
import { BarButton } from './controls';
import { FULL_SIZE, type Stage } from './useStage';

export function ViewControls({ stage, pageCount }: { stage: Stage; pageCount: number }) {
  /** The number that someone is typing. */
  const [draft, setDraft] = useState<string>();
  const { page, zoom } = stage;
  const go = (): void => {
    const number = parseInt(draft ?? '', 10);
    if (number >= 1) stage.goTo(number - 1);
    setDraft(undefined);
  };
  return (
    <div role="toolbar" aria-label="View" className="absolute bottom-4 left-1/2 z-10 flex -translate-x-1/2 items-center rounded-2xl border border-line bg-surface p-1 shadow-pop">
      {pageCount > 1 ? (
        <>
          <BarButton icon={ChevronUp} label="Previous page" shortcut="Page Up" disabled={page === 0} onClick={() => stage.goTo(page - 1)} />
          <span className="flex items-center gap-1 px-0.5 text-[12.5px] tabular-nums text-fg-muted">
            <input
              aria-label="Page number"
              inputMode="numeric"
              value={draft ?? page + 1}
              onFocus={(event) => event.currentTarget.select()}
              onChange={(event) => setDraft(event.target.value)}
              onBlur={go}
              onKeyDown={(event) => {
                if (event.key === 'Enter') event.currentTarget.blur();
              }}
              style={{ width: `${Math.max(2, String(pageCount).length) + 1.4}ch` }}
              className="h-7 rounded-md border border-transparent bg-transparent text-center font-medium text-fg outline-none hover:border-line-strong focus:border-primary focus:bg-surface"
            />
            <span className="whitespace-nowrap" data-testid="page-count">of {pageCount}</span>
          </span>
          <BarButton icon={ChevronDown} label="Next page" shortcut="Page Down" disabled={page === pageCount - 1} onClick={() => stage.goTo(page + 1)} />
          <span className="mx-1 h-5 w-px bg-line" aria-hidden />
        </>
      ) : null}
      <BarButton icon={ZoomOut} label="Zoom out" onClick={stage.zoomOut} />
      <span className="w-11 text-center text-[12.5px] font-medium tabular-nums" data-testid="zoom-level">
        {Math.round((zoom / FULL_SIZE) * 100)}%
      </span>
      <BarButton icon={ZoomIn} label="Zoom in" onClick={stage.zoomIn} />
      <BarButton icon={MoveHorizontal} label="Fit to width" onClick={stage.fit} />
    </div>
  );
}
