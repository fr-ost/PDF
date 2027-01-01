/** The bar below the tools: everything about what is selected or about the chosen tool. */
import { useMemo, type ReactNode } from 'react';
import {
  AlignCenter, AlignJustify, AlignLeft, AlignRight, ArrowRight, Bold, BringToFront, CalendarDays, Check, Circle, CircleSmall, Copy, FormInput, Highlighter, ImageUp, Info, Italic,
  Minus, PenLine, Signature, Square, Strikethrough, Trash2, TriangleAlert, Underline, X, type LucideIcon,
} from 'lucide-react';
import { linkTarget, type EditorObject } from '../../pdf/engines/annotations';
import { printDate } from '../../pdf/forms/formats';
import { shownText } from '../../pdf/forms/layout';
import { BUNDLED_FACES, bundledFace } from '../../pdf/text/bundled';
import type { Align } from '../../pdf/text/model';
import { isMac } from '../../app/shell/CommandPalette';
import { cn } from '../../utils/cn';
import { BarButton, Choices, ColorButton, FontSelect, HIGHLIGHTS, Hint, OpacityButton, Separator, SizeField, WidthButton } from './controls';
import type { FieldSpot, Item, ToolId } from './editor';
import { descriptionOf, missingLetters, unmetExpectation } from './fields';
import { familiesOf, isBold, isItalic, withFamily } from './fontChoice';
import { useDocument, useEditorState } from './hooks';
import { withColor, withSize } from './looks';
import type { Session } from './session';
import { runsOf } from './shownText';
import { toggleFace, toggleLine } from './textCommands';

const MOD = isMac ? '⌘' : 'Ctrl+';

const ALIGNMENTS: { value: Align; label: string; icon: LucideIcon }[] = [
  { value: 'left', label: 'Align left', icon: AlignLeft },
  { value: 'center', label: 'Centre', icon: AlignCenter },
  { value: 'right', label: 'Align right', icon: AlignRight },
  { value: 'justify', label: 'Justify', icon: AlignJustify },
];

function Note({ children, tone = 'info' }: { children: ReactNode; tone?: 'info' | 'warning' }) {
  const Icon = tone === 'info' ? Info : TriangleAlert;
  return (
    <p className={cn('flex shrink-0 items-center gap-1.5 whitespace-nowrap px-1.5 text-[12.5px]', tone === 'info' ? 'text-fg-muted' : 'text-warning')}>
      <Icon size={14} aria-hidden className="shrink-0" />
      {children}
    </p>
  );
}

const same = <T,>(values: readonly T[]): T | undefined => (values.every((value) => value === values[0]) ? values[0] : undefined);

function TextControls({ session: { document, editor }, item }: { session: Session; item: Item }) {
  const looks = editor.looks();
  const fonts = editor.fonts();
  const isTypable = editor.isTypable(item);
  const shown = editor.shown(item)!;
  const page = document.page(item.page);

  const families = useMemo(() => {
    const own = familiesOf(fonts.onPage).map((family, i) => ({ value: `page ${i}`, label: family.name, family }));
    const included = familiesOf(BUNDLED_FACES.flatMap(({ id }) => fonts.book.get(id) ?? [])).map((family, i) => ({ value: `included ${i}`, label: `${family.name} (like ${bundledFace(family.faces[0]!.id)!.like})`, family }));
    return { own, included, all: [...own, ...included] };
  }, [fonts]);
  const chosen = same(looks.map(({ font }) => families.all.find(({ family }) => family.faces.some(({ id }) => id === font))?.value)) ?? '';
  const pageColors = useMemo(() => [...new Set(page?.text.blocks.flatMap(({ styles }) => styles.map(({ color }) => color.toLowerCase())))].slice(0, 7), [page]);
  const size = same(looks.map((look) => Math.round(look.size * 10) / 10));

  // Letters that the font of the document does not have come from another one.
  const standIn = useMemo(() => runsOf(shown).find((run) => run.font !== undefined && run.font !== run.style.font), [shown]);
  const familyOf = (id: string | undefined): string | undefined => (id === undefined ? undefined : fonts.book.get(id)?.family);

  return (
    <>
      <FontSelect
        value={chosen}
        isDisabled={!isTypable}
        groups={[{ label: 'On this page', options: families.own }, { label: 'Included with Unique PDF', options: families.included }].filter(({ options }) => options.length > 0)}
        onChange={(value) => {
          const family = families.all.find((entry) => entry.value === value)?.family;
          const sample = editor.sample();
          if (family) editor.format((style) => withFamily(style, fonts, sample, family));
        }}
      />
      <SizeField value={size} onChange={(next) => editor.format((style) => withSize(style, next))} />
      <Separator />
      <BarButton icon={Bold} label="Bold" shortcut={`${MOD}B`} isOn={looks.every((look) => isBold(look, fonts))} disabled={!isTypable} onClick={() => toggleFace(editor, 'bold')} />
      <BarButton icon={Italic} label="Italic" shortcut={`${MOD}I`} isOn={looks.every((look) => isItalic(look, fonts))} disabled={!isTypable} onClick={() => toggleFace(editor, 'italic')} />
      <BarButton icon={Underline} label="Underline" shortcut={`${MOD}U`} isOn={looks.every((look) => look.underline !== undefined)} onClick={() => toggleLine(editor, 'underline')} />
      <BarButton icon={Strikethrough} label="Strikethrough" isOn={looks.every((look) => look.strike !== undefined)} onClick={() => toggleLine(editor, 'strike')} />
      <ColorButton label="Text colour" value={same(looks.map(({ color }) => color))} own={pageColors} glyph={<span className="text-[13px] font-semibold leading-none">A</span>} onChange={(color) => color && editor.format((style) => withColor(style, color))} />
      <Separator />
      {ALIGNMENTS.map(({ value, label, icon }) => (
        <BarButton key={value} icon={icon} label={label} isOn={shown.align === value} disabled={!isTypable} onClick={() => editor.setAlign(value)} />
      ))}
      <Separator />
      <OpacityButton value={editor.opacity()} onChange={(value) => editor.setOpacity(value)} />
      {!isTypable ? (
        <Hint icon={Info} label="Can’t be retyped">
          Right-to-left and vertical text can be moved, recoloured, resized or deleted, but its letters can’t be changed here.
        </Hint>
      ) : standIn ? (
        <Hint icon={Info} label={`Some letters in ${familyOf(standIn.font)}`}>
          This PDF contains only the letters of {familyOf(standIn.style.font)} that it needed so far. The missing ones are written in {familyOf(standIn.font)}, the closest font that comes with Unique PDF.
        </Hint>
      ) : null}
    </>
  );
}

/** What to do outside of the bar. */
export interface ContextActions {
  /** Replaces the selected picture. */
  onReplace: () => void;
  onDate: () => void;
  /** Replaces the selected signature. */
  onRedraw: () => void;
  onShowPlace: () => void;
}

/** How far someone is with the signatures of a form, and the way to the next one. */
function SigningSteps({ session: { document, editor }, onShowPlace }: { session: Session } & Pick<ContextActions, 'onShowPlace'>) {
  const all = document.form.signatures.length;
  const open = editor.openPlaces().length;
  if (!open) return null;
  return (
    <>
      <BarButton icon={Signature} label="Show where to sign" onClick={onShowPlace}>
        Show where to sign
      </BarButton>
      {all > 1 ? <span className="shrink-0 whitespace-nowrap px-1.5 text-[12.5px] tabular-nums text-fg-muted">{all - open} of {all} signed</span> : null}
    </>
  );
}

function ObjectControls({ object, session, item, onRedraw, onShowPlace }: { object: Exclude<EditorObject, { type: 'text' }>; session: Session; item: Item } & Pick<ContextActions, 'onRedraw' | 'onShowPlace'>) {
  const { editor } = session;
  const opacity = <OpacityButton value={object.opacity} onChange={(value) => editor.setOpacity(value)} />;
  switch (object.type) {
    case 'rect':
    case 'ellipse':
      return (
        <>
          <ColorButton label="Outline" value={object.stroke} isOptional onChange={(stroke) => editor.change({ stroke })} />
          <ColorButton label="Fill" value={object.fill} isOptional onChange={(fill) => editor.change({ fill })} />
          <WidthButton value={object.strokeWidth} onChange={(strokeWidth) => editor.change({ strokeWidth })} />
          {opacity}
        </>
      );
    case 'draw':
    case 'line':
    case 'arrow':
      return (
        <>
          <ColorButton label="Colour" value={object.color} onChange={(color) => color && editor.change({ color })} />
          <WidthButton value={object.width} onChange={(width) => editor.change({ width })} />
          {opacity}
        </>
      );
    case 'whiteout':
      return (
        <>
          <ColorButton label="Colour" value={object.color} onChange={(color) => color && editor.change({ color })} />
          <WhiteoutNote />
        </>
      );
    case 'link': {
      const isWrong = object.url.trim() !== '' && !linkTarget(object.url);
      return (
        <>
          <label className="flex shrink-0 items-center gap-2 pl-1.5 text-[13px] font-medium">
            Opens
            <input
              type="text"
              inputMode="url"
              data-link-address
              autoComplete="off"
              spellCheck={false}
              placeholder="example.com or name@example.com"
              value={object.url}
              aria-invalid={isWrong || undefined}
              onChange={(event) => editor.change({ url: event.target.value })}
              className="h-8 w-72 rounded-lg border border-line-strong/80 bg-surface px-2.5 text-[13px] font-normal outline-none placeholder:text-fg-subtle focus:border-primary aria-[invalid=true]:border-danger dark:bg-surface-2/60"
            />
          </label>
          {isWrong ? <Note tone="warning">This is not a web or email address.</Note> : null}
        </>
      );
    }
    case 'image':
      return opacity;
    case 'signature':
      return (
        <>
          <BarButton icon={PenLine} label="Draw the signature again" onClick={onRedraw}>
            Draw again
          </BarButton>
          <ColorButton label="Colour" value={object.color} onChange={(color) => color && editor.change({ color })} />
          {opacity}
          {editor.placeOf(item) ? (
            <Hint icon={Info} label="Drawn, not certified">
              Your drawn signature becomes part of the page and replaces the form’s signature field. Such fields can also hold digital signatures with a certificate. If someone asks for one of those, sign in an app that supports them.
            </Hint>
          ) : null}
          <SigningSteps session={session} onShowPlace={onShowPlace} />
        </>
      );
    default:
      return (
        <>
          <ColorButton label="Colour" value={object.color} colors={object.type === 'highlight' && !object.line ? HIGHLIGHTS : undefined} onChange={(color) => color && editor.change({ color })} />
          {opacity}
        </>
      );
  }
}

/** What is to know about the form field that is being filled in. */
function FieldNotes({ session: { document, editor }, spot }: { session: Session; spot: FieldSpot }) {
  const widget = document.page(spot.page)?.text.fields[spot.index];
  if (!widget) return null;
  const { field, look } = widget;
  const isText = field.kind === 'text' || field.kind === 'choice';
  const answer = editor.answer(field);
  const missing = isText ? missingLetters(document.book, look, shownText(field, answer)) : [];
  const expected = unmetExpectation(field, answer);
  const { format } = field;
  return (
    <>
      <p className="flex min-w-0 items-center gap-1.5 whitespace-nowrap px-1.5 text-[13px] font-medium">
        <FormInput size={15} aria-hidden className="shrink-0 text-primary" />
        <span className="truncate">{descriptionOf(field) ?? 'Form field'}</span>
      </p>
      {field.isRequired ? <Note>Required</Note> : null}
      {field.maxLength ? <Note>{[...(answer[0] ?? '')].length} of {field.maxLength} characters</Note> : null}
      {format?.kind === 'date' && !field.isReadOnly ? (
        <BarButton icon={CalendarDays} label="Fill in today’s date" onClick={() => editor.fill(field, [printDate(format.pattern, new Date())])}>
          Today
        </BarButton>
      ) : null}
      {expected ? <Note tone="warning">The form expects {expected}</Note> : null}
      {field.isCalculated ? <Note>Worked out from other answers</Note> : null}
      {field.isScripted ? (
        <Hint icon={Info} label="Calculated in other apps">
          The form has a script that works out this answer. Unique PDF does not run scripts, so you can fill it in yourself. An app that does run them may replace your answer.
        </Hint>
      ) : null}
      {missing.length ? (
        <Hint icon={TriangleAlert} label={`${missing.map((letter) => `“${letter}”`).join(', ')} can’t be drawn`}>
          Your answer is saved in the form with all its characters. None of the included fonts has {missing.length > 1 ? 'these' : 'this one'}, so only apps that have such a font will show {missing.length > 1 ? 'them' : 'it'}.
        </Hint>
      ) : null}
    </>
  );
}

const WhiteoutNote = () => <Note>Covers what is below it, but does not remove it. For secrets, use Redact PDF.</Note>;

const MARKUPS = [
  { value: 'highlight', label: 'Highlight', icon: Highlighter, shortcut: 'H' },
  { value: 'underline', label: 'Underline', icon: Underline, shortcut: 'U' },
  { value: 'strike', label: 'Strikethrough', icon: Strikethrough },
] as const;
const SHAPES = [
  { value: 'rect', label: 'Rectangle', icon: Square, shortcut: 'R' },
  { value: 'ellipse', label: 'Ellipse', icon: Circle, shortcut: 'E' },
  { value: 'line', label: 'Line', icon: Minus, shortcut: 'L' },
  { value: 'arrow', label: 'Arrow', icon: ArrowRight, shortcut: 'A' },
] as const;
const MARKS = [
  { value: 'check', label: 'Check', icon: Check, shortcut: 'M' },
  { value: 'cross', label: 'Cross', icon: X },
  { value: 'dot', label: 'Dot', icon: CircleSmall },
] as const;

const kindIn = <T extends { value: ToolId }>(kinds: readonly T[], tool: ToolId): T['value'] | undefined => kinds.find(({ value }) => value === tool)?.value;

function ToolControls({ session, tool, page, onDate, onShowPlace }: { session: Session; tool: ToolId; page: number } & Pick<ContextActions, 'onDate' | 'onShowPlace'>) {
  const { document, editor } = session;
  const { defaults } = useEditorState(editor);
  const pick = (value: ToolId): void => editor.setTool(value);
  const markup = kindIn(MARKUPS, tool);
  if (markup) {
    const { color, opacity } = defaults[markup];
    return (
      <>
        <Choices label="Kind of marking" value={markup} onChange={pick} options={MARKUPS} />
        <ColorButton label="Colour" value={color} colors={markup === 'highlight' ? HIGHLIGHTS : undefined} onChange={(next) => next && editor.setDefaults(markup, { color: next })} />
        <OpacityButton value={opacity} onChange={(next) => editor.setDefaults(markup, { opacity: next })} />
        <Note>Drag over text, or click a word.</Note>
      </>
    );
  }
  const shape = kindIn(SHAPES, tool);
  if (shape) {
    const isLine = shape === 'line' || shape === 'arrow';
    return (
      <>
        <Choices label="Kind of shape" value={shape} onChange={pick} options={SHAPES} />
        {isLine ? (
          <>
            <ColorButton label="Colour" value={defaults.line.color} onChange={(color) => color && editor.setDefaults('line', { color })} />
            <WidthButton value={defaults.line.width} onChange={(width) => editor.setDefaults('line', { width })} />
          </>
        ) : (
          <>
            <ColorButton label="Outline" value={defaults.shape.stroke} isOptional onChange={(stroke) => editor.setDefaults('shape', { stroke })} />
            <ColorButton label="Fill" value={defaults.shape.fill} isOptional onChange={(fill) => editor.setDefaults('shape', { fill })} />
            <WidthButton value={defaults.shape.strokeWidth} onChange={(strokeWidth) => editor.setDefaults('shape', { strokeWidth })} />
          </>
        )}
        <Note>Drag on the page. Hold Shift for {isLine ? 'straight lines' : 'equal sides'}.</Note>
      </>
    );
  }
  const mark = kindIn(MARKS, tool);
  if (mark) {
    return (
      <>
        <Choices label="Kind of mark" value={mark} onChange={pick} options={MARKS} />
        <ColorButton label="Colour" value={defaults.mark.color} onChange={(color) => color && editor.setDefaults('mark', { color })} />
        <Separator />
        <BarButton icon={CalendarDays} label="Add today's date" onClick={onDate} data-testid="add-date">
          Today’s date
        </BarButton>
        <Note>Click where the mark should go.</Note>
      </>
    );
  }
  switch (tool) {
    case 'text':
      return <Note>Click where the new text should start, or drag a box for it.</Note>;
    case 'draw':
      return (
        <>
          <ColorButton label="Colour" value={defaults.draw.color} onChange={(color) => color && editor.setDefaults('draw', { color })} />
          <WidthButton value={defaults.draw.width} onChange={(width) => editor.setDefaults('draw', { width })} />
          <OpacityButton value={defaults.draw.opacity} onChange={(opacity) => editor.setDefaults('draw', { opacity })} />
          <Note>Draw on the page.</Note>
        </>
      );
    case 'whiteout':
      return (
        <>
          <Note>Drag over what should be covered.</Note>
          <WhiteoutNote />
        </>
      );
    case 'link':
      return <Note>Drag over what people should click to open a link.</Note>;
    default:
      return (
        <>
          <SigningSteps session={session} onShowPlace={onShowPlace} />
          <PageNote page={document.page(page)} />
        </>
      );
  }
}

/** What can be done with what is on a page. */
function PageNote({ page }: { page: ReturnType<Session['document']['page']> }) {
  if (page?.isUnreadable) return <Note tone="warning">What is on this page can’t be changed. You can still add to it.</Note>;
  if (page?.text.isScan) return <Note tone="warning">This page is a scan, so its text is part of a picture. Cover it with Whiteout and write over it.</Note>;
  if (page?.text.fields.some(({ field }) => !field.isReadOnly)) return <Note>Click a form field to fill it in, or text to change it.</Note>;
  return <Note>Click text to change it, or a picture to move or replace it.</Note>;
}

export function ContextBar({ session, page, onReplace, onDate, onRedraw, onShowPlace }: { session: Session; /** The page that someone is looking at. */ page: number } & ContextActions) {
  const { editor, document } = session;
  const { selected, tool, field } = useEditorState(editor);
  useDocument(document);
  const object = selected && editor.object(selected);
  const isText = selected && editor.shown(selected) !== undefined;
  const isPicture = selected && editor.picture(selected) !== undefined;
  const isThere = isText || isPicture || object;
  const isDraft = object?.type === 'text' && object.chars.length === 0;
  return (
    <div role="toolbar" aria-label={isThere ? 'Selection' : 'Tool settings'} className="flex h-11 shrink-0 items-center border-b border-line bg-surface-2/50" data-testid="context-bar">
      <div className="scroll-fade-x flex h-full min-w-0 flex-1 items-center gap-1 overflow-x-auto px-3">
        {isText ? (
          <TextControls session={session} item={selected} />
        ) : isPicture ? (
          <>
            <BarButton icon={ImageUp} label="Replace picture" onClick={onReplace} data-testid="replace-picture">
              Replace
            </BarButton>
            <OpacityButton value={editor.opacity()} onChange={(value) => editor.setOpacity(value)} />
          </>
        ) : object && object.type !== 'text' ? (
          <ObjectControls object={object} session={session} item={selected} onRedraw={onRedraw} onShowPlace={onShowPlace} />
        ) : field ? (
          <FieldNotes session={session} spot={field} />
        ) : (
          <ToolControls session={session} tool={tool} page={page} onDate={onDate} onShowPlace={onShowPlace} />
        )}
      </div>
      {isThere ? (
        <span className="flex shrink-0 items-center gap-0.5 pr-3">
          <Separator />
          {object && !isDraft ? (
            <>
              <BarButton icon={Copy} label="Duplicate" shortcut={`${MOD}D`} onClick={() => editor.duplicate()} />
              <BarButton icon={BringToFront} label="Bring to front" onClick={() => editor.toFront()} />
            </>
          ) : null}
          <BarButton icon={Trash2} label="Delete" isDanger onClick={() => editor.remove()} data-testid="delete-selection" />
        </span>
      ) : null}
    </div>
  );
}
