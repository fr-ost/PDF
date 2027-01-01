/** Words with letters that no font has. The fonts of this computer draw them, and the page gets the picture. */
import { Fragment, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { Bold, Italic } from 'lucide-react';
import { Button } from '../../components/ui/Button';
import { Dialog } from '../../components/ui/Dialog';
import { TextArea } from '../../components/ui/Form';
import type { FontFamily } from '../../pdf/winAnsi';
import { drawLetters, type DrawnLetters } from '../../utils/letterPicture';
import { BackToPage, BarButton, ColorButton, FontSelect, SizeField } from './controls';
import type { UnwrittenWords } from './editor';
import type { LetteringLook } from './lettering';

const FONTS: { value: FontFamily; label: string }[] = [
  { value: 'Helvetica', label: 'Sans serif' },
  { value: 'Times', label: 'Serif' },
  { value: 'Courier', label: 'Monospace' },
];
/** CSS pixels per point. */
const PIXELS = 96 / 72;
/** More letters than this are not named one by one. */
const FEW = 3;

/** The first letters of a list, each in quotation marks. */
const Quoted = ({ letters }: { letters: readonly string[] }) => (
  <>
    {letters.slice(0, FEW).map((letter, i) => (
      <Fragment key={letter}>
        {i > 0 ? ', ' : ''}“<bdi>{letter}</bdi>”
      </Fragment>
    ))}
    {letters.length > FEW ? ' and others' : ''}
  </>
);

/** Whether the rest of a text makes sense without the letters that no font has. */
const isRestUseful = ({ text, missing }: UnwrittenWords): boolean => missing.length <= FEW && /[\p{L}\p{N}]/u.test(missing.reduce((rest, letter) => rest.replaceAll(letter, ''), text));

export function LetteringDialog({ words, look, onClose, onLeaveOut, onUse }: {
  words: UnwrittenWords;
  look: LetteringLook;
  onClose: () => void;
  /** Writes the words without the letters that no font has. */
  onLeaveOut: () => void;
  onUse: (text: string, look: LetteringLook, drawn: DrawnLetters) => void;
}) {
  const field = useRef<HTMLTextAreaElement>(null);
  const [text, setText] = useState(words.text);
  const [{ font, bold, italic, color, size }, setLook] = useState(look);
  const change = (next: Partial<LetteringLook>): void => setLook((now) => ({ ...now, ...next }));
  const isNew = words.input !== undefined;
  const { room, missing } = words;
  useEffect(() => {
    const end = field.current!.value.length;
    field.current!.setSelectionRange(end, end);
  }, []);

  const draw = (): DrawnLetters => drawLetters(text, { font, bold, italic, color }, size, room);
  const shown = useDeferredValue(text);
  const sample = useMemo(() => (shown.trim() ? drawLetters(shown, { font, bold, italic, color }, size, room) : undefined), [shown, font, bold, italic, color, size, room]);
  const use = (): void => {
    if (text.trim()) onUse(text, { font, bold, italic, color, size }, draw());
  };

  return (
    <BackToPage.Provider value={() => field.current?.focus()}>
      <Dialog
        open
        onClose={onClose}
        title={isNew ? 'Add text as a picture' : 'Change text'}
        description={
          isNew ? (
            <>
              None of the included fonts has <Quoted letters={missing} />. The fonts of this computer can draw the text, and it is added as a picture. It can’t be searched or copied.
            </>
          ) : undefined
        }
        size="lg"
        footer={
          <>
            {isNew && isRestUseful(words) ? (
              <Button variant="ghost" className="mr-auto" onClick={onLeaveOut}>
                Leave out <Quoted letters={missing} />
              </Button>
            ) : null}
            <Button onClick={onClose}>Cancel</Button>
            <Button variant="primary" disabled={!text.trim()} onClick={use}>
              {isNew ? 'Add picture' : 'Change text'}
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <TextArea
            ref={field}
            aria-label="Text"
            data-autofocus
            dir="auto"
            rows={2}
            value={text}
            onChange={(event) => setText(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.nativeEvent.isComposing) use();
            }}
            className="text-[15px]"
          />
          <div className="flex flex-wrap items-center gap-1.5">
            <FontSelect value={font} groups={[{ label: 'Kind of font', options: FONTS }]} onChange={(value) => change({ font: value as FontFamily })} />
            <SizeField value={size} onChange={(next) => change({ size: next(size) })} />
            <BarButton icon={Bold} label="Bold" isOn={bold} onClick={() => change({ bold: !bold })} />
            <BarButton icon={Italic} label="Italic" isOn={italic} onClick={() => change({ italic: !italic })} />
            <ColorButton label="Text colour" value={color} glyph={<span className="text-[13px] font-semibold leading-none">A</span>} onChange={(value) => value && change({ color: value })} />
          </div>
          {/* Paper is white, whatever the theme. */}
          <div className="grid min-h-28 place-items-center overflow-hidden rounded-xl border border-line-strong/80 bg-white p-4">
            {sample ? <img src={sample.url} alt="" className="max-h-56 max-w-full object-contain" style={{ width: sample.width * size * PIXELS }} /> : null}
          </div>
        </div>
      </Dialog>
    </BackToPage.Provider>
  );
}
