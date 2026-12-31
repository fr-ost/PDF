import { useRef } from 'react';
import { Copy, FileOutput, FilePlus2, ListRestart, RotateCcw, RotateCw, Trash2, X } from 'lucide-react';
import type { ToolProps } from '../registry';
import { ToolShell } from '../../components/tool/ToolShell';
import { PageGrid } from '../../components/tool/PageGrid';
import { Dropzone } from '../../components/tool/Dropzone';
import { ResultPanel } from '../../components/tool/TaskPanels';
import { OutputNameField, SOURCE_COLORS, recordHistory, toSource, useOutputName, useToolFiles } from '../../components/tool/helpers';
import { Button, IconButton } from '../../components/ui/Button';
import { Alert } from '../../components/ui/Feedback';
import { useFocusAfterRemoval } from '../../hooks/useFocus';
import { useHotkeys } from '../../hooks/useHotkeys';
import { useTask } from '../../hooks/useTask';
import { runInWorker } from '../../pdf/workers/client';
import { makeOutput, type OutputFile } from '../../services/export-service/download';
import { baseName } from '../../utils/filenames';
import { pluralize } from '../../utils/format';
import { usePageWorkspace } from '../shared/usePageWorkspace';
import { SelectionBar } from '../shared/SelectionBar';
import { UndoRedo } from '../shared/UndoRedo';
import { toGridPages } from '../shared/pageTools';

export default function OrganizeTool({ tool, initialFiles }: ToolProps) {
  const files = useToolFiles(tool, initialFiles);
  const ws = usePageWorkspace(files.entries);
  const task = useTask<OutputFile[]>();
  const fileList = useRef<HTMLUListElement>(null);
  useFocusAfterRemoval(fileList, files.entries.length);
  const removeSelected = () => ws.remove(ws.selected);
  useHotkeys({ delete: removeSelected, backspace: removeSelected }, !task.running && !task.result);
  const first = ws.ready[0];
  const name = useOutputName(files, first ? `${baseName(first.name)}-organized` : 'organized');

  // Retry repeats the action that failed (save everything or only the selected pages).
  const lastSelectedOnly = useRef(false);
  const run = (selectedOnly: boolean) => {
    lastSelectedOnly.current = selectedOnly;
    return task.run(async ({ signal, progress }) => {
      const list = selectedOnly ? ws.pages.filter((p) => ws.selected.has(p.key)) : ws.pages;
      const { files: used, plan } = ws.plan(list);
      const sources = await Promise.all(used.map(toSource));
      const bytes = await runInWorker(selectedOnly ? 'assembleNew' : 'assembleInPlace', { sources, plan }, { signal, onProgress: progress });
      const outputs = [makeOutput(`${name.value}${selectedOnly && !name.typed ? '-selection' : ''}.pdf`, bytes, 'pdf', { pageCount: plan.length })];
      recordHistory(tool, used, outputs);
      return outputs;
    });
  };

  return (
    <ToolShell
      tool={tool}
      files={files}
      task={task}
      primary={{ label: 'Save PDF', onClick: () => void run(false), disabled: ws.pages.length === 0, hint: `${pluralize(ws.pages.length, 'page')} from ${pluralize(ws.ready.length, 'file')}` }}
      onRetry={() => void run(lastSelectedOnly.current)}
      result={task.result ? <ResultPanel outputs={task.result} onBack={task.reset} onStartOver={() => { task.reset(); files.clear(); }} /> : null}
      options={
        <>
          <div>
            <p className="mb-2 text-[13px] font-medium">Files</p>
            <ul ref={fileList} className="space-y-1.5">
              {files.entries.map((e, i) => (
                <li key={e.id} tabIndex={-1} className="flex items-center gap-2 text-sm">
                  <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: SOURCE_COLORS[i % SOURCE_COLORS.length] }} aria-hidden />
                  <span className="min-w-0 flex-1 truncate" title={e.name}>{e.name}</span>
                  <IconButton icon={X} label={`Remove ${e.name}`} size="sm" variant="danger-ghost" onClick={() => files.remove(e.id)} />
                </li>
              ))}
            </ul>
            <Dropzone compact accept={['pdf']} multiple onFiles={(f) => void files.add(f)} className="mt-3" title="Add PDFs" disabled={task.running} />
          </div>
          <OutputNameField id="org-name" name={name} />
          <Button className="w-full" icon={FileOutput} disabled={ws.selected.size === 0 || task.running} onClick={() => void run(true)}>
            Extract selected as new PDF
          </Button>
        </>
      }
    >
      {files.entries.map((e) =>
        e.status === 'error' ? (
          <Alert key={e.id} tone="danger" className="mb-4" title="This file can’t be opened" action={<Button size="sm" variant="secondary" onClick={() => files.remove(e.id)}>Remove</Button>}>
            {e.error}
          </Alert>
        ) : null,
      )}
      <SelectionBar keys={ws.pages.map((p) => p.key)} selected={ws.selected} onChange={ws.setSelected}>
        <Button size="sm" variant="ghost" icon={RotateCcw} disabled={!ws.selected.size} onClick={() => ws.rotate(ws.selected, -90)}>Left</Button>
        <Button size="sm" variant="ghost" icon={RotateCw} disabled={!ws.selected.size} onClick={() => ws.rotate(ws.selected, 90)}>Right</Button>
        <Button size="sm" variant="ghost" icon={Copy} disabled={!ws.selected.size} onClick={() => ws.duplicate(ws.selected)}>Duplicate</Button>
        <Button size="sm" variant="ghost" icon={Trash2} disabled={!ws.selected.size} onClick={removeSelected}>Delete</Button>
        <Button size="sm" variant="ghost" icon={FilePlus2} disabled={!ws.pages.length} title={ws.selected.size ? 'Add a blank page after the selected pages' : 'Add a blank page at the end'} onClick={ws.addBlank}>Blank page</Button>
        <UndoRedo ws={ws} />
        <Button size="sm" variant="ghost" icon={ListRestart} disabled={!ws.modified} onClick={ws.reset}>Reset</Button>
      </SelectionBar>
      <PageGrid
        pages={toGridPages(ws.pages, files.entries, { colors: SOURCE_COLORS, numbered: true }).map((p) => ({ ...p, badge: p.rotation ? <span className="rounded bg-primary px-1.5 py-0.5 text-[10px] font-semibold text-primary-fg">{p.rotation}°</span> : undefined }))}
        selected={ws.selected}
        onSelect={ws.setSelected}
        sortable
        onReorder={ws.reorder}
        actions={(p) => (
          <>
            <IconButton icon={RotateCw} label={`Rotate page ${p.position}`} size="sm" variant="solid" onClick={() => ws.rotate([p.key], 90)} />
            <IconButton icon={Copy} label={`Duplicate page ${p.position}`} size="sm" variant="solid" onClick={() => ws.duplicate([p.key])} />
            <IconButton icon={Trash2} label={`Delete page ${p.position}`} size="sm" variant="solid" onClick={() => ws.remove([p.key])} />
          </>
        )}
      />
      {ws.pages.length === 0 && ws.ready.length > 0 ? <p className="py-10 text-center text-sm text-fg-muted">All pages were removed. Undo or Reset brings them back.</p> : null}
    </ToolShell>
  );
}
