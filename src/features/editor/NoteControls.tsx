/** The bar for a comment, a marking, a stamp or a link of another app: what it says, and where it leads. */
import { linkTarget } from '../../pdf/engines/annotations';
import type { NoteInfo } from '../../pdf/notes/model';
import { AddressField, BarButton, Note, PopoverButton } from './controls';
import type { Editor, Item } from './editor';
import { useEditorState } from './hooks';
import { NOTE_KINDS } from './noteKinds';

/** More of them would push everything else out of the bar. */
const MOST_CHIPS = 3;

export function NoteControls({ editor, item, note }: { editor: Editor; item: Item; note: NoteInfo }) {
  const { icon: Icon, name } = NOTE_KINDS[note.kind];
  return (
    <>
      <p className="flex shrink-0 items-center gap-1.5 whitespace-nowrap px-1.5 text-[13px] font-medium">
        <Icon size={15} aria-hidden className="shrink-0 text-primary" />
        {name}
      </p>
      {note.kind === 'link' ? <LinkTarget editor={editor} item={item} note={note} /> : <Words note={note} />}
      {note.kind === 'redaction' ? <Note>Only marked so far. Redact PDF removes what is below it.</Note> : null}
    </>
  );
}

function LinkTarget({ editor, item, note: { url = '', page } }: { editor: Editor; item: Item; note: NoteInfo }) {
  const { edits } = useEditorState(editor);
  // What is wrong with the addresses of a document is not the fault of who reads it.
  const isChanged = edits.pages[item.page]?.notes[item.id]?.url !== undefined;
  return (
    <>
      <AddressField value={url} isWrong={isChanged && url.trim() !== '' && !linkTarget(url)} onChange={(next) => editor.change({ url: next })} />
      {url || isChanged ? null : <Note>{page === undefined ? 'Opens something other than a web page.' : `Goes to page ${page + 1}.`} Enter an address to change that.</Note>}
    </>
  );
}

/** Who wrote something, what it says, and the answers to it. */
export function Words({ note: { author, text, file, replies = [] } }: { note: Pick<NoteInfo, 'author' | 'text' | 'file' | 'replies'> }) {
  const first = text ?? replies[0]?.text;
  if (first === undefined) return file || author ? <span className="truncate px-1.5 text-[13px] text-fg-muted">{file ?? `By ${author}`}</span> : null;
  const thread = [...(text === undefined ? [] : [{ author, text }]), ...replies];
  const by = thread[0]!.author;
  return (
    <>
      {file ? <span className="shrink-0 px-1.5 text-[13px] text-fg-muted">{file}</span> : null}
      <PopoverButton
        label="Whole comment"
        value={by ? `${by}: ${first}` : first}
        width={320}
        className="max-w-md"
        face={
          <span className="truncate">
            {by ? <span className="text-fg">{by}: </span> : null}
            {first}
          </span>
        }
      >
        <ul className="max-h-72 select-text space-y-3 overflow-y-auto" onMouseDown={(event) => event.stopPropagation()}>
          {thread.map((entry, i) => (
            <li key={i} className="text-[13px] leading-5">
              {entry.author ? <p className="font-medium">{entry.author}</p> : null}
              <p className="whitespace-pre-wrap wrap-anywhere text-fg-muted">{entry.text}</p>
            </li>
          ))}
        </ul>
      </PopoverButton>
    </>
  );
}

/** The links and markings of the words where the caret is, or of what is selected. */
export function NoteChips({ editor }: { editor: Editor }) {
  return editor.notesHere().slice(0, MOST_CHIPS).map((item) => {
    const { icon, name } = NOTE_KINDS[editor.note(item)!.kind];
    const label = `Select this ${name.toLowerCase()}`;
    return (
      <BarButton key={item.id} icon={icon} label={label} aria-label={label} onClick={() => editor.select(item)}>
        {name}
      </BarButton>
    );
  });
}
