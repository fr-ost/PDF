// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';

const calls = vi.hoisted(() => [] as { op: string; payload: { plan?: { page: number }[]; groups?: number[][] } }[]);
vi.mock('../../src/pdf/workers/client', () => ({
  runInWorker: vi.fn(async (op: string, payload: (typeof calls)[number]['payload']) => {
    calls.push({ op, payload });
    return new Uint8Array([0x25, 0x50, 0x44, 0x46]);
  }),
}));
vi.mock('../../src/components/tool/helpers', async (original) => ({
  ...(await original<typeof import('../../src/components/tool/helpers')>()),
  useToolFiles: () => ({ entries: [{ id: 'f', name: 'report.pdf', kind: 'pdf', status: 'ready', pageCount: 10 }], clear: () => undefined }),
  toSource: async () => ({ bytes: new Uint8Array(), name: 'report.pdf' }),
  recordHistory: () => undefined,
}));
vi.mock('../../src/components/tool/ToolShell', () => ({
  ToolShell: (p: { primary: { label: string; disabled?: boolean; onClick: () => void }; options: ReactNode }) => (
    <div>
      {p.options}
      <button type="button" data-testid="run" disabled={p.primary.disabled} onClick={p.primary.onClick}>{p.primary.label}</button>
    </div>
  ),
}));
vi.mock('../../src/components/tool/PageGrid', () => ({ PageGrid: () => null }));
vi.mock('../../src/features/shared/SelectionBar', () => ({ SelectionBar: () => null }));

import ExtractTool from '../../src/features/extract/ExtractTool';

afterEach(() => {
  cleanup();
  calls.length = 0;
});

const run = () => screen.getByTestId('run') as HTMLButtonElement;
async function type(...keystrokes: string[]) {
  render(<ExtractTool tool={{ id: 'extract' } as never} initialFiles={[]} />);
  const input = screen.getByLabelText('Pages to extract');
  for (const value of keystrokes) fireEvent.change(input, { target: { value } });
  if (!run().disabled) await act(async () => { fireEvent.click(run()); });
}

describe('Extract pages: the range field and the selection stay in sync', () => {
  it('extracts nothing while the typed range is not valid', async () => {
    await type('1', '12'); // page 12 of a 10-page file does not exist
    expect(calls.map((c) => c.payload.plan?.map((p) => p.page + 1))).toEqual([]);
    expect(run().disabled).toBe(true);
  });

  it('clears the selection when the field is emptied', async () => {
    await type('1', '1-', '1-3', '');
    expect(calls.map((c) => c.payload.plan?.map((p) => p.page + 1))).toEqual([]);
    expect(run().disabled).toBe(true);
  });
});
