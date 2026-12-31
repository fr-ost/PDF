/**
 * The form fields of a page: real controls on top of its picture. The picture
 * shows the answers just as they will be saved, so a control shows its own text
 * only while someone writes in it, and until the picture has caught up.
 */
import { memo, useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type RefObject } from 'react';
import { ChevronDown } from 'lucide-react';
import { LINE_HEIGHT, answerSize, insetOf, isWrittenInRed, shownText } from '../../pdf/forms/layout';
import type { FieldValue, FieldWidget } from '../../pdf/forms/model';
import type { FontBook } from '../../pdf/text/metrics';
import { cn } from '../../utils/cn';
import { isEqual } from '../../utils/isEqual';
import type { PageEdits } from './edits';
import type { Editor, FieldSpot } from './editor';
import { answerFont, answerOf, descriptionOf, isInPicture, missingLetters, placeOf, radioGroups, textIn, type FieldPlace, type ShownAnswers } from './fields';
import { bundledFamily } from './liveFonts';
import type { Session } from './session';

/** Fields with cells use this font for letters, which all have the same width in it: this many ems. */
const MONO = { font: 'cousine-regular', width: 0.6 };

const WORKED_OUT = 'Worked out from other answers';

/** Whether the keyboard is in a toolbar or in another part of the window that should keep it. */
function isKeyboardElsewhere(): boolean {
  const { activeElement } = document;
  return activeElement !== null && activeElement !== document.body && !activeElement.closest('[data-page]');
}

export const FieldLayer = memo(function FieldLayer({ session: { document: doc, editor, fonts }, index, active, zoom, picture, isUsable, onLeave }: {
  session: Session;
  index: number;
  /** These say when an answer has changed, and when more of the document is known. */
  edits: PageEdits | undefined;
  version: number;
  /** The field that is being filled in, if it is on this page. */
  active: FieldSpot | undefined;
  /** Pixels per point. */
  zoom: number;
  picture: ShownAnswers;
  /** Whether fields can be filled in, which is while no other tool is chosen. */
  isUsable: boolean;
  /** Called when the keyboard leaves the fields but not the page. */
  onLeave: () => void;
}) {
  const page = doc.page(index);
  const widgets = page?.text.fields;
  const places = useMemo(() => widgets?.map((widget) => placeOf(widget, page!.toView)) ?? [], [widgets, page]);
  const groups = useMemo(() => radioGroups(widgets ?? [], index), [widgets, index]);
  useEffect(() => {
    if (widgets?.length) void fonts.load(new Set([MONO.font, ...widgets.map(({ look }) => look.font)]));
  }, [fonts, widgets]);
  if (!widgets?.length) return null;

  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.nativeEvent.isComposing) return;
    const key = event.key.toLowerCase();
    if ((event.ctrlKey || event.metaKey) && !event.altKey && (key === 'z' || key === 'y')) {
      if (key === 'y' || event.shiftKey) editor.redo();
      else editor.undo();
    } else if (key === 'escape') onLeave();
    else return;
    event.preventDefault();
  };
  return (
    <div className="pointer-events-none absolute inset-0 select-text" inert={!isUsable} onKeyDown={onKeyDown} data-form>
      {widgets.map((widget, i) => {
        const answer = editor.answer(widget.field);
        return (
          <Field
            key={i}
            editor={editor}
            book={doc.book}
            page={index}
            index={i}
            widget={widget}
            place={places[i]!}
            group={groups[i]!}
            zoom={zoom}
            answer={answer}
            isDrawn={isInPicture(widget, answer, picture)}
            isBare={!!widget.isUndrawn && !picture.isChanged}
            active={active?.index === i ? active : undefined}
          />
        );
      })}
    </div>
  );
});

interface FieldProps {
  editor: Editor;
  book: FontBook;
  page: number;
  index: number;
  widget: FieldWidget;
  place: FieldPlace;
  /** The name that radio buttons share. */
  group: string;
  zoom: number;
  answer: FieldValue;
  /** Whether the picture of the page shows the answer. */
  isDrawn: boolean;
  /** Whether the picture shows nothing here that would have to be covered. */
  isBare: boolean;
  /** Set while this field is being filled in. */
  active: FieldSpot | undefined;
}

const Field = memo(function Field({ editor, book, page, index, widget, place, group, zoom, answer, isDrawn, isBare, active }: FieldProps) {
  const { field, look, state } = widget;
  const isBox = field.kind === 'check' || field.kind === 'radio';
  const isFixed = field.isReadOnly || !!field.isPassword;
  const control = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!active?.isRevealed) return;
    control.current!.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    if (!isKeyboardElsewhere()) control.current!.focus({ preventScroll: true });
  }, [active]);

  const said = isBox ? '' : shownText(field, answer);
  const isOwn = !isBox && (!isDrawn || (!isFixed && (active !== undefined || !!field.isList || missingLetters(book, look, said).length > 0)));
  const description = field.isPassword ? 'Passwords are never saved in a PDF.' : field.isCalculated ? WORKED_OUT : descriptionOf(field);
  const isEmpty = answer.length === 0;
  const shared = {
    disabled: isFixed && !field.isCalculated,
    'aria-label': field.kind === 'radio' ? `${field.label}: ${state}` : field.label,
    'aria-required': field.isRequired || undefined,
    onFocus: () => editor.enterField({ page, index }),
    onBlur: () => editor.leaveField({ page, index }),
  };
  return (
    <div
      title={description}
      className={cn('page-field', active && 'is-active', isOwn && 'is-own', isBare && 'is-bare', field.isCalculated ? 'is-calculated' : field.isReadOnly && 'is-fixed', field.isRequired && isEmpty && 'is-needed')}
      style={{
        left: (place.x - place.width / 2) * zoom, top: (place.y - place.height / 2) * zoom, width: place.width * zoom, height: place.height * zoom,
        transform: place.angle ? `rotate(${place.angle}deg)` : undefined, '--field-paper': look.background ?? '#fff',
      } as CSSProperties}
    >
      {isBox ? (
        <>
          <input
            ref={control as RefObject<HTMLInputElement | null>}
            type={field.kind === 'radio' ? 'radio' : 'checkbox'}
            name={field.kind === 'radio' ? group : undefined}
            checked={answer[0] === state}
            onChange={(event) => editor.fill(field, event.currentTarget.checked ? [state!] : [])}
            // Some groups can be left without a choice again.
            onClick={() => field.kind === 'radio' && answer[0] === state && !field.isSticky && editor.fill(field, [])}
            className="page-field-box"
            {...shared}
          />
          {isDrawn ? null : <Mark isOn={answer[0] === state} isRound={field.kind === 'radio'} color={look.color} isBare={isBare} />}
        </>
      ) : (
        <Writing ref={control} field={field} look={look} answer={answer} said={said} width={place.width} height={place.height} zoom={zoom} book={book} isActive={active !== undefined} onAnswer={(value) => editor.fill(field, value)} shared={shared} />
      )}
      {field.kind === 'choice' && !field.isList && !isFixed ? <ChevronDown className="page-field-arrow" size={Math.min(13, 0.8 * place.height * zoom)} strokeWidth={2.5} aria-hidden /> : null}
    </div>
  );
});

/** Stands in for the mark of the form until the page has been drawn again. */
function Mark({ isOn, isRound, color, isBare }: { isOn: boolean; isRound: boolean; color: string; isBare: boolean }) {
  return (
    <svg viewBox="-1 -1 2 2" className="page-field-mark" aria-hidden>
      {isBare ? null : isRound ? <circle r={0.8} fill="var(--field-paper)" /> : <rect x={-0.85} y={-0.85} width={1.7} height={1.7} fill="var(--field-paper)" />}
      {!isOn ? null : isRound ? <circle r={0.45} fill={color} /> : <path d="M-0.55 0.05-0.15 0.45 0.55-0.45" fill="none" stroke={color} strokeWidth={0.24} />}
    </svg>
  );
}

/** Everything that text stands in: lines, paragraphs, cells, menus and lists. */
function Writing({ ref, field, look, answer, said, width, height, zoom, book, isActive, onAnswer, shared }: {
  ref: RefObject<HTMLElement | null>;
  field: FieldWidget['field'];
  look: FieldWidget['look'];
  answer: FieldValue;
  said: string;
  width: number;
  height: number;
  zoom: number;
  book: FontBook;
  isActive: boolean;
  onAnswer: (value: FieldValue) => void;
  shared: object;
}) {
  /** What someone is typing. Numbers are stored without their separators. */
  const [typed, setTyped] = useState<{ text: string; answer: FieldValue }>();
  const isRaw = !field.format || (isActive && !field.isCalculated);
  const text = !isRaw ? said : typed && isEqual(typed.answer, answer) ? typed.text : textIn(field, answer);
  const type = (next: string): void => {
    const value = answerOf(field, next);
    setTyped({ text: next, answer: value });
    onAnswer(value);
  };
  const font = answerFont(book, look);
  const shown = field.format ? text : said;
  const size = answerSize(field, look, width, height, shown, font);
  // The frame of the field stays visible around the control.
  const edge = look.border * zoom;
  const inside = (insetOf(look) - look.border) * zoom;
  const style: CSSProperties = {
    font: `${size * zoom}px/${LINE_HEIGHT} "${bundledFamily(look.font)}", sans-serif`, color: !isRaw && isWrittenInRed(field, answer) ? '#f00' : look.color, textAlign: look.align, textAlignLast: field.kind === 'choice' ? look.align : undefined,
    inset: edge, width: width * zoom - 2 * edge, height: height * zoom - 2 * edge, padding: `0 ${inside}px`,
  };
  const typing = { ...shared, value: text, readOnly: field.isCalculated, maxLength: field.maxLength, autoComplete: 'off', spellCheck: false };

  if (field.kind === 'choice' && (field.isList || !field.isEditable)) {
    const options = field.options ?? [];
    const chosen = options.flatMap((option, i) => (answer.includes(option.value) ? [String(i)] : []));
    const isUnknown = answer.length > 0 && !chosen.length;
    return (
      <select
        ref={ref as RefObject<HTMLSelectElement | null>}
        multiple={field.isMultiple}
        size={field.isList ? Math.max(2, options.length) : undefined}
        value={field.isMultiple ? chosen : (chosen[0] ?? (isUnknown ? 'other' : ''))}
        onChange={(event) => onAnswer([...event.currentTarget.selectedOptions].flatMap((option) => options[option.value === '' ? -1 : Number(option.value)]?.value ?? []))}
        className={cn('page-field-text', field.isList && 'page-field-list')}
        style={{ ...style, '--row': `${LINE_HEIGHT * size * zoom}px`, '--inside': `${inside}px`, ...(field.isList && { padding: 0 }) } as CSSProperties}
        {...shared}
      >
        {field.isList ? null : <option value="" aria-label="No answer" />}
        {isUnknown ? <option value="other" hidden>{answer[0]}</option> : null}
        {options.map(({ label }, i) => <option key={i} value={i}>{label}</option>)}
      </select>
    );
  }
  if (field.isMultiline) {
    return <textarea ref={ref as RefObject<HTMLTextAreaElement | null>} className="page-field-text" style={{ ...style, padding: `${inside}px` }} {...typing} onChange={(event) => type(event.currentTarget.value)} />;
  }
  const list = field.options?.length ? `options of ${field.name}` : undefined;
  return (
    <>
      <input ref={ref as RefObject<HTMLInputElement | null>} type={field.isPassword ? 'password' : 'text'} list={list} className="page-field-text" style={field.isComb ? { ...style, ...inCells(field.maxLength!, [...shown], look, size, width, zoom, font.width) } : style} {...typing} onChange={(event) => type(event.currentTarget.value)} />
      {list ? <datalist id={list}>{field.options!.map(({ label }, i) => <option key={i} value={label} />)}</datalist> : null}
    </>
  );
}

/** Spreads letters so that every one is in the middle of its cell. */
function inCells(cells: number, letters: string[], { align, font }: FieldWidget['look'], size: number, width: number, zoom: number, widthOf: (text: string) => number): CSSProperties {
  // Digits have the same width in all fonts.
  const isEven = letters.every((letter) => /\d/.test(letter));
  const letter = (isEven ? widthOf('0') : MONO.width) * size * zoom;
  const cell = (width * zoom) / cells;
  const first = align === 'left' ? 0 : align === 'right' ? cells - letters.length : Math.floor((cells - letters.length) / 2);
  return {
    fontFamily: `"${bundledFamily(isEven ? font : MONO.font)}", monospace`, letterSpacing: cell - letter, textAlign: 'left',
    // The space behind the last letter must not make the text scroll.
    left: 0, width: width * zoom + cell, padding: `0 0 0 ${first * cell + (cell - letter) / 2}px`, clipPath: `inset(0 ${cell}px 0 0)`,
    backgroundImage: `linear-gradient(to right, transparent calc(100% - 1px), var(--field-line) 0)`, backgroundSize: `${cell}px 100%`,
  };
}
