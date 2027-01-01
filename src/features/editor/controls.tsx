/**
 * The small controls above the page. A click on one leaves the keyboard where
 * it is, so that someone who changes the look of a word can go on typing.
 */
import { createContext, useContext, useId, useRef, useState, type ButtonHTMLAttributes, type CSSProperties, type MouseEvent, type ReactNode, type ToggleEvent } from 'react';
import { Check, ChevronDown, Info, Minus, Plus, TriangleAlert, type LucideIcon } from 'lucide-react';
import { cn } from '../../utils/cn';

/** Gives the keyboard back to the page, for controls that need it themselves. */
export const BackToPage = createContext<() => void>(() => undefined);

export const keepFocus = (event: MouseEvent): void => event.preventDefault();

const BUTTON = 'inline-flex h-8 shrink-0 select-none items-center justify-center gap-1.5 rounded-lg text-[13px] font-medium transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-35';
const REST = 'text-fg-muted hover:bg-surface-3/70 hover:text-fg';
const ON = 'bg-primary-soft text-primary';

export function BarButton({ icon: Icon, label, shortcut, isOn, isDanger, children, className, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & {
  icon?: LucideIcon;
  /** Also what the button is called when it shows no text. With a text that is not enough, give an `aria-label`, too. */
  label: string;
  shortcut?: string;
  /** For switches: whether it is on. */
  isOn?: boolean;
  isDanger?: boolean;
}) {
  return (
    <button
      type="button"
      onMouseDown={keepFocus}
      title={shortcut ? `${label} (${shortcut})` : label}
      aria-label={children ? undefined : label}
      aria-pressed={isOn}
      className={cn(BUTTON, children ? 'px-2.5' : 'w-8', isOn ? ON : isDanger ? 'text-fg-muted hover:bg-danger-soft hover:text-danger' : REST, className)}
      {...rest}
    >
      {Icon ? <Icon size={16} strokeWidth={2} aria-hidden /> : null}
      {children}
    </button>
  );
}

export const Separator = () => <span className="mx-1 h-5 w-px shrink-0 bg-line" aria-hidden />;

/** A button that opens a small panel below it. */
export function PopoverButton({ label, value, face, children, width = 232, className }: { label: string; /** What the button shows, if that is text. */ value?: string; face: ReactNode; children: ReactNode; width?: number; className?: string }) {
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const [isOpen, setOpen] = useState(false);
  const place = (event: ToggleEvent<HTMLDivElement>): void => {
    if (event.newState !== 'open') return;
    const { left, bottom } = button.current!.getBoundingClientRect();
    Object.assign(event.currentTarget.style, { left: `${Math.max(8, Math.min(left, innerWidth - width - 8))}px`, top: `${bottom + 6}px` });
  };
  return (
    <>
      <button ref={button} type="button" popoverTarget={id} onMouseDown={keepFocus} title={label} aria-label={value ? `${label}: ${value}` : label} aria-expanded={isOpen} className={cn(BUTTON, 'px-2', isOpen ? 'bg-surface-3 text-fg' : REST, className)}>
        {face}
      </button>
      <div
        id={id}
        popover="auto"
        role="group"
        aria-label={label}
        onBeforeToggle={place}
        onToggle={(event) => setOpen(event.newState === 'open')}
        onMouseDown={(event) => {
          if (!(event.target instanceof HTMLInputElement)) event.preventDefault();
        }}
        style={{ width }}
        className="fixed inset-auto m-0 rounded-2xl border border-line bg-surface p-3.5 text-fg shadow-pop open:animate-pop-in"
      >
        {children}
      </div>
    </>
  );
}

/** Something to know, in a few words. */
export function Note({ children, tone = 'info' }: { children: ReactNode; tone?: 'info' | 'warning' }) {
  const Icon = tone === 'info' ? Info : TriangleAlert;
  return (
    <p className={cn('flex shrink-0 items-center gap-1.5 whitespace-nowrap px-1.5 text-[12.5px]', tone === 'info' ? 'text-fg-muted' : 'text-warning')}>
      <Icon size={14} aria-hidden className="shrink-0" />
      <span>{children}</span>
    </p>
  );
}

/** Something to know about what is selected that is too long for the bar. */
export function Hint({ icon: Icon, label, children }: { icon: LucideIcon; label: string; children: ReactNode }) {
  return (
    <PopoverButton label={label} width={296} face={<><Icon size={14} aria-hidden className="shrink-0" />{label}</>} className="whitespace-nowrap">
      <p className="text-[13px] leading-5">{children}</p>
    </PopoverButton>
  );
}

export function RangeRow({ label, value, onChange, min, max, step, format }: { label: string; value: number; onChange: (value: number) => void; min: number; max: number; step: number; format: (value: number) => string }) {
  const id = useId();
  const fill = `${((Math.min(max, Math.max(min, value)) - min) / (max - min)) * 100}%`;
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between text-[12.5px]">
        <label htmlFor={id} className="font-medium">
          {label}
        </label>
        <span className="tabular-nums text-fg-muted">{format(value)}</span>
      </div>
      <input id={id} type="range" className="range w-full" min={min} max={max} step={step} value={value} onChange={(event) => onChange(event.target.valueAsNumber)} style={{ '--fill': fill } as CSSProperties} />
    </div>
  );
}

const percent = (value: number): string => `${Math.round(value * 100)}%`;

export function OpacityButton({ value, onChange }: { value: number; onChange: (value: number) => void }) {
  return (
    <PopoverButton label="Opacity" value={percent(value)} face={<><OpacityIcon value={value} /><span className="tabular-nums">{percent(value)}</span></>}>
      <RangeRow label="Opacity" value={value} onChange={onChange} min={0.05} max={1} step={0.05} format={percent} />
    </PopoverButton>
  );
}

const OpacityIcon = ({ value }: { value: number }) => (
  <svg width="15" height="15" viewBox="0 0 16 16" aria-hidden>
    <circle cx="8" cy="8" r="6.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
    <path d="M8 1.5a6.5 6.5 0 0 1 0 13z" fill="currentColor" opacity={Math.max(0.15, value)} />
  </svg>
);

const points = (value: number): string => `${Math.round(value * 100) / 100} pt`;

export function WidthButton({ value, onChange, max = 16 }: { value: number; onChange: (value: number) => void; max?: number }) {
  return (
    <PopoverButton
      label="Line width"
      value={points(value)}
      face={
        <>
          <span className="flex w-4 items-center" aria-hidden>
            <span className="w-full rounded-full bg-current" style={{ height: Math.min(9, Math.max(1, value)) }} />
          </span>
          <span className="tabular-nums">{points(value)}</span>
        </>
      }
    >
      <RangeRow label="Line width" value={value} onChange={onChange} min={0.5} max={max} step={0.5} format={points} />
    </PopoverButton>
  );
}

const INKS = ['#000000', '#374151', '#6b7280', '#d1d5db', '#ffffff', '#dc2626', '#ea580c', '#f59e0b', '#16a34a', '#0891b2', '#2563eb', '#7c3aed', '#db2777', '#78350f'];
export const HIGHLIGHTS = ['#fde047', '#86efac', '#7dd3fc', '#f9a8d4', '#fdba74', '#c4b5fd', '#fca5a5'];

function Swatch({ color, isOn, onClick, label }: { color: string | null; isOn: boolean; onClick: () => void; label: string }) {
  return (
    <button type="button" aria-label={label} title={label} aria-pressed={isOn} onClick={onClick} className={cn('relative grid h-6 w-6 place-items-center rounded-full border border-black/15 transition-transform duration-150 hover:scale-110 dark:border-white/20', isOn && 'ring-2 ring-primary ring-offset-2 ring-offset-surface')} style={{ background: color ?? NONE }}>
      {isOn && color ? <Check size={13} strokeWidth={3} aria-hidden style={{ color: isLight(color) ? '#111' : '#fff' }} /> : null}
    </button>
  );
}

/** How “no colour” looks: a line across white. */
const NONE = 'linear-gradient(135deg, #fff 45%, #dc2626 45%, #dc2626 55%, #fff 55%)';

function isLight(color: string): boolean {
  const [r, g, b] = [1, 3, 5].map((at) => parseInt(color.slice(at, at + 2), 16)) as [number, number, number];
  return 0.3 * r + 0.59 * g + 0.11 * b > 150;
}

export function ColorButton({ label, value, onChange, isOptional, colors = INKS, own = [], glyph }: {
  label: string;
  /** Null: no colour. Undefined: several colours. */
  value: string | null | undefined;
  onChange: (value: string | null) => void;
  /** Whether there can be no colour. */
  isOptional?: boolean;
  colors?: readonly string[];
  /** Colours that the document uses. */
  own?: readonly string[];
  /** What is drawn above a bar of the colour. */
  glyph?: ReactNode;
}) {
  const id = useId();
  const swatches = (list: readonly string[]) => list.map((color) => <Swatch key={color} color={color} label={`Colour ${color}`} isOn={value?.toLowerCase() === color} onClick={() => onChange(color)} />);
  return (
    <PopoverButton
      label={label}
      width={236}
      face={
        glyph ? (
          <span className="flex flex-col items-center gap-0.5">
            {glyph}
            <span className="h-[3px] w-4 rounded-full border border-black/10 dark:border-white/20" style={{ background: value ?? NONE }} />
          </span>
        ) : (
          <>
            <span className="h-4 w-4 rounded-full border border-black/15 dark:border-white/25" style={{ background: value === undefined ? 'conic-gradient(#dc2626, #f59e0b, #16a34a, #2563eb, #dc2626)' : (value ?? NONE) }} />
            {label}
          </>
        )
      }
    >
      <div className="space-y-3">
        {own.length > 0 ? (
          <div className="space-y-2">
            <p className="text-[12px] font-medium text-fg-muted">On this page</p>
            <div className="flex flex-wrap gap-2">{swatches(own)}</div>
          </div>
        ) : null}
        <div className="flex flex-wrap gap-2 border-line [&:not(:first-child)]:border-t [&:not(:first-child)]:pt-3">
          {isOptional ? <Swatch color={null} label="None" isOn={value === null} onClick={() => onChange(null)} /> : null}
          {swatches(colors)}
        </div>
        <div className="flex items-center justify-between border-t border-line pt-3">
          <label htmlFor={id} className="text-[12.5px] font-medium">
            Another colour
          </label>
          <input id={id} type="color" value={value ?? '#000000'} onChange={(event) => onChange(event.target.value)} className="h-7 w-10 cursor-pointer rounded-lg border border-line bg-surface p-0.5" />
        </div>
      </div>
    </PopoverButton>
  );
}

/** One of a few kinds of a tool. */
export function Choices<T extends string>({ label, value, onChange, options }: { label: string; value: T; onChange: (value: T) => void; options: readonly { value: T; label: string; icon: LucideIcon; shortcut?: string }[] }) {
  return (
    <div role="group" aria-label={label} className="flex shrink-0 items-center gap-0.5 rounded-xl bg-surface-3/60 p-0.5">
      {options.map(({ value: own, label: name, icon: Icon, shortcut }) => (
        <button
          key={own}
          type="button"
          onMouseDown={keepFocus}
          onClick={() => onChange(own)}
          aria-pressed={own === value}
          title={shortcut ? `${name} (${shortcut})` : name}
          data-testid={`kind-${own}`}
          className={cn('inline-flex h-7 items-center gap-1.5 whitespace-nowrap rounded-[10px] px-2.5 text-[12.5px] font-medium transition-colors duration-150', own === value ? 'bg-surface text-fg shadow-[0_1px_2px_rgb(0_0_0/0.12)] dark:bg-surface-2' : 'text-fg-muted hover:text-fg')}
        >
          <Icon size={14} aria-hidden />
          {name}
        </button>
      ))}
    </div>
  );
}

/** What a link opens. */
export function AddressField({ value, isWrong, onChange }: { value: string; isWrong: boolean; onChange: (value: string) => void }) {
  const back = useContext(BackToPage);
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
          value={value}
          aria-invalid={isWrong || undefined}
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' && event.key !== 'Escape') return;
            event.preventDefault();
            event.stopPropagation();
            back();
          }}
          className="h-8 w-72 rounded-lg border border-line-strong/80 bg-surface px-2.5 text-[13px] font-normal outline-none placeholder:text-fg-subtle focus:border-primary aria-[invalid=true]:border-danger dark:bg-surface-2/60"
        />
      </label>
      {isWrong ? <Note tone="warning">This is not a web or email address.</Note> : null}
    </>
  );
}

export function SizeField({ value, onChange }: {
  /** Undefined: several sizes. */
  value: number | undefined;
  /** Gets what happens to a size, because there can be several. */
  onChange: (change: (size: number) => number) => void;
}) {
  const back = useContext(BackToPage);
  /** What someone is typing, which may not be a size yet. */
  const [draft, setDraft] = useState<string>();
  const round = (size: number): number => Math.round(size * 10) / 10;
  const set = (change: (size: number) => number): void => onChange((size) => Math.min(400, Math.max(1, round(change(round(size))))));
  const finish = (): void => {
    const size = parseFloat((draft ?? '').replace(',', '.'));
    if (Number.isFinite(size) && size > 0) set(() => size);
    setDraft(undefined);
  };
  const step = (direction: 1 | -1): void => set((size) => (direction > 0 ? Math.floor(size + 1) : Math.ceil(size - 1)));
  const stepButton = 'grid h-8 w-6 place-items-center text-fg-muted transition-colors hover:text-fg';
  return (
    <div className="flex h-8 shrink-0 items-center rounded-lg border border-line-strong/80 bg-surface dark:bg-surface-2/60" role="group" aria-label="Font size">
      <button type="button" aria-label="Smaller" title="Smaller" onMouseDown={keepFocus} onClick={() => step(-1)} className={stepButton}>
        <Minus size={13} aria-hidden />
      </button>
      <input
        aria-label="Font size in points"
        inputMode="decimal"
        value={draft ?? (value === undefined ? '' : String(round(value)))}
        placeholder="–"
        onFocus={(event) => event.currentTarget.select()}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={finish}
        onKeyDown={(event) => {
          if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
            event.preventDefault();
            setDraft(undefined);
            step(event.key === 'ArrowUp' ? 1 : -1);
          } else if (event.key === 'Enter') {
            event.preventDefault();
            back();
          } else if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            setDraft(undefined);
            back();
          }
        }}
        className="h-full w-9 bg-transparent text-center text-[13px] tabular-nums outline-none"
      />
      <button type="button" aria-label="Larger" title="Larger" onMouseDown={keepFocus} onClick={() => step(1)} className={stepButton}>
        <Plus size={13} aria-hidden />
      </button>
    </div>
  );
}

export function FontSelect({ value, groups, onChange, isDisabled }: { /** Empty: several fonts. */ value: string; groups: { label: string; options: { value: string; label: string }[] }[]; onChange: (value: string) => void; isDisabled?: boolean }) {
  const back = useContext(BackToPage);
  return (
    <div className="relative shrink-0">
      <select
        aria-label="Font"
        value={value}
        disabled={isDisabled}
        onChange={(event) => {
          onChange(event.target.value);
          back();
        }}
        className="h-8 w-36 cursor-pointer appearance-none @2xl:w-44 @4xl:w-52 truncate rounded-lg border border-line-strong/80 bg-surface pl-2.5 pr-7 text-[13px] text-fg hover:border-line-strong disabled:cursor-not-allowed disabled:opacity-50 dark:bg-surface-2/60"
      >
        {value ? null : <option value="">Several fonts</option>}
        {groups.map(({ label, options }) => (
          <optgroup key={label} label={label}>
            {options.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </optgroup>
        ))}
      </select>
      <ChevronDown size={14} className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-fg-subtle" aria-hidden />
    </div>
  );
}
