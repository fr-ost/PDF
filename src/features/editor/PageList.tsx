/** Small pictures of all pages, as they are now, to get around in the document. */
import { memo, useEffect, useRef, useState } from 'react';
import { PageThumbnail } from '../../components/tool/PageThumbnail';
import { renderPageToCanvas } from '../../pdf/renderers/render';
import { cn } from '../../utils/cn';
import { changesOf, type PageEdits } from './edits';
import { useEditorState, useSettled } from './hooks';
import { ObjectLayers } from './ObjectLayers';
import type { Session } from './session';

const WIDTH = 92;
/** How long nothing has changed before the small picture follows. */
const PAUSE = 700;

/** A page whose own text or pictures were changed. */
function ChangedPage({ session: { document }, index, edits }: { session: Session; index: number; edits: PageEdits }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const settled = useSettled(edits, PAUSE);
  const [isDrawn, setDrawn] = useState(false);
  useEffect(() => {
    const abort = new AbortController();
    void (async () => {
      const exact = await document.exact(index, changesOf(settled));
      try {
        // Drawn elsewhere first, so that the old picture stays until the new one is there.
        const { canvas: next } = await renderPageToCanvas(exact.page, (WIDTH / document.sizes[index]!.width) * devicePixelRatio, { signal: abort.signal });
        const target = canvas.current;
        if (abort.signal.aborted || !target) return;
        [target.width, target.height] = [next.width, next.height];
        target.getContext('2d')?.drawImage(next, 0, 0);
        setDrawn(true);
      } finally {
        exact.close();
      }
    })().catch(() => undefined);
    return () => abort.abort();
  }, [document, index, settled]);
  return <canvas ref={canvas} className={cn('absolute inset-0 h-full w-full bg-white', !isDrawn && 'invisible')} aria-hidden />;
}

const PageButton = memo(function PageButton({ session, docId, index, edits, isCurrent, isChanged, onGo }: { session: Session; docId: string; index: number; edits: PageEdits | undefined; isCurrent: boolean; isChanged: boolean; onGo: (page: number) => void }) {
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (isCurrent) button.current?.scrollIntoView({ block: 'nearest' });
  }, [isCurrent]);
  const { width, height } = session.document.sizes[index]!;
  return (
    <button ref={button} type="button" onClick={() => onGo(index)} aria-current={isCurrent ? 'page' : undefined} aria-label={`Page ${index + 1}${isChanged ? ', changed' : ''}`} className="group flex w-full scroll-m-4 flex-col items-center gap-1.5 rounded-xl py-1.5 outline-offset-0">
      <span className={cn('relative block overflow-hidden rounded-[3px] bg-white transition-shadow duration-150', isCurrent ? 'shadow-[0_0_0_2px_var(--color-surface),0_0_0_4px_var(--color-primary)]' : 'page-shadow group-hover:shadow-[0_0_0_2px_var(--color-line-strong)]')} style={{ width: WIDTH, aspectRatio: `${width} / ${height}` }}>
        <PageThumbnail docId={docId} pageIndex={index} width={WIDTH} className="absolute inset-0 h-full" />
        {edits ? <ChangedPage session={session} index={index} edits={edits} /> : null}
        <ObjectLayers session={session} index={index} />
      </span>
      <span className={cn('flex items-center gap-1 text-[11.5px] tabular-nums leading-none', isCurrent ? 'font-semibold text-fg' : 'text-fg-muted')}>
        {index + 1}
        {isChanged ? <span className="h-1.5 w-1.5 rounded-full bg-primary" aria-hidden /> : null}
      </span>
    </button>
  );
});

export function PageList({ session, docId, page, onGo }: { session: Session; docId: string; page: number; onGo: (page: number) => void }) {
  const { edits } = useEditorState(session.editor);
  const withObjects = new Set(edits.objects.map((object) => object.page));
  return (
    <nav aria-label="Pages" className="hidden w-[132px] shrink-0 overflow-y-auto overscroll-contain border-r border-line bg-surface px-2 py-3 @4xl:block" data-testid="page-list">
      {session.document.sizes.map((_, i) => (
        <PageButton key={i} session={session} docId={docId} index={i} edits={edits.pages[i]} isCurrent={i === page} isChanged={edits.pages[i] !== undefined || withObjects.has(i)} onGo={onGo} />
      ))}
    </nav>
  );
}
