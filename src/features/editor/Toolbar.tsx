/** The top of the editor: what is open, the tools, and what to do with the document. */
import { useEffect, useRef, type ReactNode } from 'react';
import { ChevronDown, FolderOpen, Highlighter, ImagePlus, Link, PaintRoller, Pencil, Redo2, Search, Shapes, Signature, SquareCheck, TextCursorInput, Type, Undo2, type LucideIcon } from 'lucide-react';
import { accentStyle } from '../categories';
import type { ToolDefinition } from '../registry';
import { isMac } from '../../app/shell/CommandPalette';
import { Button } from '../../components/ui/Button';
import { cn } from '../../utils/cn';
import type { DocumentForm } from '../../pdf/forms/model';
import { BarButton, PopoverButton, keepFocus } from './controls';
import type { Editor, ToolId } from './editor';
import { useEditorState } from './hooks';

interface ToolEntry {
  id: string;
  label: string;
  /** What it does, in a few words. */
  hint: string;
  icon: LucideIcon;
  shortcut: string;
  /** The kinds that can be chosen in the bar below. */
  kinds?: readonly [ToolId, ...ToolId[]];
}

const TOOLS: readonly ToolEntry[] = [
  { id: 'edit', label: 'Edit', hint: 'Change the text and pictures of the PDF', icon: TextCursorInput, shortcut: 'V', kinds: ['edit'] },
  { id: 'text', label: 'Text', hint: 'Add text', icon: Type, shortcut: 'T', kinds: ['text'] },
  { id: 'image', label: 'Image', hint: 'Add a picture', icon: ImagePlus, shortcut: 'I' },
  { id: 'signature', label: 'Sign', hint: 'Add your signature', icon: Signature, shortcut: 'S' },
  { id: 'draw', label: 'Draw', hint: 'Draw with a pen', icon: Pencil, shortcut: 'D', kinds: ['draw'] },
  { id: 'highlight', label: 'Highlight', hint: 'Highlight, underline or strike through text', icon: Highlighter, shortcut: 'H', kinds: ['highlight', 'underline', 'strike'] },
  { id: 'shapes', label: 'Shapes', hint: 'Rectangles, ellipses, lines and arrows', icon: Shapes, shortcut: 'R', kinds: ['rect', 'ellipse', 'line', 'arrow'] },
  { id: 'whiteout', label: 'Whiteout', hint: 'Cover something', icon: PaintRoller, shortcut: 'W', kinds: ['whiteout'] },
  { id: 'marks', label: 'Marks', hint: 'Checks, crosses, dots and the date', icon: SquareCheck, shortcut: 'M', kinds: ['check', 'cross', 'dot'] },
  { id: 'link', label: 'Link', hint: 'Open a web page with a click', icon: Link, shortcut: 'K', kinds: ['link'] },
];

const MOD = isMac ? '⌘' : 'Ctrl+';

export function Toolbar({ editor, onImage, onSignature }: { editor: Editor; onImage: () => void; onSignature: () => void }) {
  const { tool } = useEditorState(editor);
  /** The kind that was used last comes back when a tool is chosen again. */
  const lastKinds = useRef(new Map<string, ToolId>());
  const current = TOOLS.find(({ kinds }) => kinds?.includes(tool));
  useEffect(() => {
    if (current) lastKinds.current.set(current.id, tool);
  }, [current, tool]);
  const choose = ({ id, kinds }: ToolEntry): void => {
    if (kinds) editor.setTool(lastKinds.current.get(id) ?? kinds[0]);
    else if (id === 'image') onImage();
    else onSignature();
  };
  return (
    <div role="toolbar" aria-label="Tools" className="flex items-center gap-0.5">
      {TOOLS.map((entry) => {
        const { id, label, hint, icon: Icon, shortcut, kinds } = entry;
        const isOn = entry === current;
        return (
          <button
            key={id}
            type="button"
            onMouseDown={keepFocus}
            onClick={() => choose(entry)}
            aria-pressed={kinds ? isOn : undefined}
            title={`${hint} (${shortcut})`}
            data-testid={`tool-${id}`}
            className={cn('flex h-12 w-[58px] shrink-0 select-none flex-col items-center justify-center gap-1 rounded-xl text-[11px] font-medium leading-none transition-colors duration-150', isOn ? 'bg-primary-soft text-primary' : 'text-fg-muted hover:bg-surface-2 hover:text-fg')}
          >
            <Icon size={18} strokeWidth={isOn ? 2.2 : 1.9} aria-hidden />
            {label}
          </button>
        );
      })}
    </div>
  );
}

export function TopBar({ tool, fileName, editor, form, children, saveLabel, isChanged, isBusy, isFinding, onOpen, onFind, onSave, onFinalCopy }: {
  tool: ToolDefinition;
  fileName: string;
  /** Undefined until the document is open. */
  editor: Editor | undefined;
  form?: DocumentForm;
  /** The tools. */
  children?: ReactNode;
  saveLabel: string;
  isChanged: boolean;
  isBusy: boolean;
  isFinding: boolean;
  onOpen: () => void;
  onFind: () => void;
  onSave: () => void;
  onFinalCopy?: () => void;
}) {
  const Icon = tool.icon;
  return (
    <header className="flex shrink-0 flex-wrap items-center gap-x-3 border-b border-line bg-surface px-3" style={accentStyle(tool.category)}>
      <div className="flex h-14 min-w-0 flex-1 items-center gap-2.5">
        <span className="tint-tile hidden h-8 w-8 shrink-0 place-items-center rounded-lg @md:grid">
          <Icon size={16} aria-hidden />
        </span>
        <div className="min-w-0">
          <h1 className="truncate text-[13.5px] font-semibold leading-5">{tool.name}</h1>
          <p className="truncate text-[12px] leading-4 text-fg-muted" title={fileName}>
            {fileName}
          </p>
        </div>
        <BarButton icon={FolderOpen} label="Open another PDF" onClick={onOpen} />
      </div>
      {children ? (
        <div className="order-last -mx-3 w-[calc(100%+1.5rem)] border-t border-line @5xl:order-none @5xl:mx-0 @5xl:w-auto @5xl:border-0">
          <div className="scroll-fade-x flex overflow-x-auto px-3 py-1 @5xl:p-0">{children}</div>
        </div>
      ) : null}
      <div className="flex h-14 items-center justify-end gap-1 @5xl:flex-1">
        {editor ? <History editor={editor} /> : null}
        <BarButton icon={Search} label="Find and replace" shortcut={`${MOD}F`} isOn={isFinding} disabled={!editor} onClick={onFind} data-testid="find-button" />
        <Button variant="primary" className="ml-1.5" onClick={onSave} disabled={!isChanged || isBusy} data-testid="primary-action">
          {saveLabel}
        </Button>
        {form && (form.hasFields || form.hasNotes) ? <FinalCopy {...form} isBusy={isBusy} onSave={onFinalCopy!} /> : null}
      </div>
    </header>
  );
}

/** Saves the document with everything fixed that could still be changed on top of its pages. */
function FinalCopy({ hasFields, hasNotes, isBusy, onSave }: Pick<DocumentForm, 'hasFields' | 'hasNotes'> & { isBusy: boolean; onSave: () => void }) {
  const what = !hasNotes ? 'the form and its answers' : hasFields ? 'the form, its answers, stamps, drawings and markings' : 'stamps, drawings and markings';
  return (
    <PopoverButton label="More ways to save" width={280} className="-mr-1" face={<ChevronDown size={16} aria-hidden />}>
      <p className="text-[13.5px] font-semibold">Final copy</p>
      <p className="mt-1 text-[13px] leading-5 text-fg-muted">
        In this copy, {what} become part of the page, like printed text. They can’t be {hasFields ? 'changed' : 'moved or deleted'} any more.
      </p>
      <Button
        size="sm"
        className="mt-3 w-full"
        disabled={isBusy}
        onClick={(event) => {
          event.currentTarget.closest<HTMLElement>('[popover]')!.hidePopover();
          onSave();
        }}
      >
        Save final copy
      </Button>
    </PopoverButton>
  );
}

function History({ editor }: { editor: Editor }) {
  const { canUndo, canRedo } = useEditorState(editor);
  return (
    <>
      <BarButton icon={Undo2} label="Undo" shortcut={`${MOD}Z`} disabled={!canUndo} onClick={() => editor.undo()} />
      <BarButton icon={Redo2} label="Redo" shortcut={isMac ? '⇧⌘Z' : 'Ctrl+Y'} disabled={!canRedo} onClick={() => editor.redo()} />
    </>
  );
}
