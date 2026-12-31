// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';

const shown = vi.hoisted(() => ({ names: [] as string[] }));
const entries = vi.hoisted(() => ['a', 'b'].map((id) => ({ id, name: `${id}.pdf`, file: new File(['x'], `${id}.pdf`), size: 1, kind: 'pdf', status: 'ready', pageCount: 1 })));
vi.mock('../../src/pdf/workers/client', () => ({ runInWorker: async () => new Uint8Array([0x25, 0x50, 0x44, 0x46]) }));
vi.mock('../../src/components/tool/helpers', async (original) => ({
  ...(await original<typeof import('../../src/components/tool/helpers')>()),
  useToolFiles: () => ({ entries, ready: entries, clear: () => undefined, remove: () => undefined, reorder: () => undefined, sortByName: () => undefined }),
  toSource: async () => ({ bytes: new Uint8Array(), name: 'a.pdf' }),
  recordHistory: (_tool: unknown, _inputs: unknown, outputs: { name: string }[]) => { shown.names = outputs.map((o) => o.name); },
}));
vi.mock('../../src/components/tool/ToolShell', () => ({
  ToolShell: (p: { primary: { label: string; onClick: () => void }; options: ReactNode }) => <div>{p.options}<button type="button" data-testid="run" onClick={p.primary.onClick}>{p.primary.label}</button></div>,
}));

import MergeTool from '../../src/features/merge/MergeTool';
import OrganizeTool from '../../src/features/organize/OrganizeTool';
import ImageToPdfTool from '../../src/features/image-to-pdf/ImageToPdfTool';
import { pagesFileName } from '../../src/features/shared/pageTools';
import { makeOutput } from '../../src/services/export-service/download';
import { baseName, outputName, uniqueNames } from '../../src/utils/filenames';

afterEach(cleanup);

describe('names of saved files', () => {
  const saved = (name: string) => makeOutput(name, new Uint8Array(1), 'pdf').name;

  it('keep the suffix when the original name is long, so they differ from the original', () => {
    for (const length of [112, 120, 160]) {
      const original = `${'Quarterly report of the regional office for the finance committee '.repeat(4).slice(0, length - 1)}x.pdf`;
      expect(saved(outputName(original, 'rotated'))).toMatch(/-rotated\.pdf$/);
      expect(saved(outputName(original, 'protected'))).not.toBe(saved(original));
    }
  });

  it('tell the parts of a split file apart when the original name is long', () => {
    const stem = baseName(`${'Quarterly report of the regional office for the finance committee '.repeat(4)}.pdf`);
    const odd = Array.from({ length: 200 }, (_, i) => i * 2);
    const names = uniqueNames([[0], [1], [2, 3, 4], odd, odd].map((group) => pagesFileName(stem, group))).map(saved);
    expect(names.map((n) => /-pages?-(\d.*)\.pdf$/.exec(n)?.[1])).toEqual(['1', '2', '3-5', '1_3_5_7_9-and-195-more', '1_3_5_7_9-and-195-more (2)']);
  });

  it.each([['Merge', MergeTool], ['Organize', OrganizeTool], ['Images to PDF', ImageToPdfTool]])('get one ending in %s when the user types “.pdf” as well', async (_tool, Tool) => {
    render(<Tool tool={{ id: 'tool' } as never} initialFiles={[]} />);
    for (const typed of ['Contract.pdf', 'Contract.PDF.pdf ']) {
      shown.names = [];
      fireEvent.change(screen.getByLabelText('Output file name'), { target: { value: typed } });
      await act(async () => { fireEvent.click(screen.getByTestId('run')); });
      expect(shown.names).toEqual(['Contract.pdf']);
    }
  });
});
