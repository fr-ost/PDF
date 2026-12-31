import type { FileEntry } from '../../hooks/useFileList';
import type { WorkspacePage } from './usePageWorkspace';
import type { GridPage } from '../../components/tool/PageGrid';
import { pageListForName } from '../../pdf/pageRanges';

/** Name of a file that holds some pages of a document: "report-page-5.pdf", "report-pages-1-3_6.pdf". */
export function pagesFileName(stem: string, pages: number[]): string {
  return `${stem}-page${pages.length === 1 ? '' : 's'}-${pageListForName(pages)}.pdf`;
}

/** The cards of a page grid. `numbered` labels say where a page is now and where it comes from, for grids that change the order. */
export function toGridPages(pages: WorkspacePage[], entries: FileEntry[], options: { colors?: string[]; numbered?: boolean } = {}): GridPage[] {
  const fileIndex = new Map(entries.map((e, i) => [e.id, i]));
  return pages.map((p, i) => {
    const fi = fileIndex.get(p.fileId) ?? 0;
    const page = `page ${p.pageIndex + 1}${entries.length > 1 ? ` of ${entries[fi]?.name}` : ''}`;
    return {
      key: p.key,
      docId: p.fileId,
      pageIndex: p.pageIndex,
      position: i + 1,
      rotation: p.rotation,
      label: options.numbered ? `${i + 1} · ${p.isBlank ? 'blank page' : page}` : `Page ${p.pageIndex + 1}`,
      ...(p.isBlank ? { isBlank: true } : options.colors ? { color: options.colors[fi % options.colors.length] } : {}),
    };
  });
}
