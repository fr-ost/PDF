import type { ReactNode } from 'react';
import { parsePageRanges } from '../../pdf/pageRanges';
import { Button } from '../../components/ui/Button';
import { useHotkeys } from '../../hooks/useHotkeys';
import { pluralize } from '../../utils/format';

/** Has a line before it, which is cut off where the group starts a new row. */
const GROUP = 'relative flex flex-wrap items-center gap-1 before:absolute before:-left-[7px] before:top-1/2 before:h-5 before:w-px before:-translate-y-1/2 before:bg-line';

/** Selection helpers above page grids: all / none / invert / odd / even. */
export function SelectionBar({ keys, selected, onChange, children, noun = 'page' }: { keys: string[]; selected: Set<string>; onChange: (s: Set<string>) => void; children?: ReactNode; noun?: string }) {
  const all = () => onChange(new Set(keys));
  useHotkeys({ 'mod+a': all });
  const pick = (expr: string) => {
    const r = parsePageRanges(expr, keys.length);
    if (r.ok) onChange(new Set(r.pages.map((i) => keys[i]!)));
  };
  return (
    <div className="mb-4 rounded-2xl border border-line bg-surface/90 px-2 py-1.5 shadow-card" role="toolbar" aria-label="Selection">
      <div className="flex flex-wrap items-center gap-x-[13px] gap-y-1.5 overflow-clip [overflow-clip-margin:5px]">
        <span className="flex h-8 items-center pl-2 text-[13px] font-medium tabular-nums" aria-live="polite">
          {selected.size > 0 ? `${selected.size} of ${pluralize(keys.length, noun)} selected` : pluralize(keys.length, noun)}
        </span>
        <div className={GROUP}>
          <Button size="sm" variant="ghost" onClick={all}>All</Button>
          <Button size="sm" variant="ghost" disabled={selected.size === 0} onClick={() => onChange(new Set())}>None</Button>
          <Button size="sm" variant="ghost" onClick={() => onChange(new Set(keys.filter((k) => !selected.has(k))))}>Invert</Button>
          <Button size="sm" variant="ghost" onClick={() => pick('odd')}>Odd</Button>
          <Button size="sm" variant="ghost" disabled={keys.length < 2} onClick={() => pick('even')}>Even</Button>
        </div>
        {children ? <div className={GROUP}>{children}</div> : null}
      </div>
    </div>
  );
}
