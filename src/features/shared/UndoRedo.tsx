import { Redo2, Undo2 } from 'lucide-react';
import { isMac } from '../../app/shell/CommandPalette';
import { IconButton } from '../../components/ui/Button';
import { useHotkeys } from '../../hooks/useHotkeys';
import type { PageWorkspace } from './usePageWorkspace';

/** Takes changes of the pages back and makes them again, with buttons and the usual keys. */
export function UndoRedo({ ws }: { ws: PageWorkspace }) {
  useHotkeys({ 'mod+z': ws.undo, 'shift+mod+z': ws.redo, 'mod+y': ws.redo });
  return (
    <>
      <IconButton icon={Undo2} label="Undo" title={`Undo (${isMac ? '⌘Z' : 'Ctrl+Z'})`} size="sm" atEnd={!ws.canUndo} onClick={ws.undo} />
      <IconButton icon={Redo2} label="Redo" title={`Redo (${isMac ? '⇧⌘Z' : 'Ctrl+Y'})`} size="sm" atEnd={!ws.canRedo} onClick={ws.redo} />
    </>
  );
}
