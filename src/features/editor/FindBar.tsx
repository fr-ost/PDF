/** Finds text in the whole document, and replaces it. */
import { useCallback, useEffect, useMemo, useRef, useState, type InputHTMLAttributes, type ReactNode, type Ref } from 'react';
import { ArrowDown, ArrowUp, CaseSensitive, ChevronRight, WholeWord, X } from 'lucide-react';
import { useToast } from '../../components/ui/Toast';
import { Button } from '../../components/ui/Button';
import { cn } from '../../utils/cn';
import { pluralize } from '../../utils/format';
import { isEqual } from '../../utils/isEqual';
import { BarButton } from './controls';
import type { Match } from './editor';
import { useEditorState } from './hooks';
import type { Session } from './session';

export interface Found {
  matches: readonly Match[];
  current: Match | undefined;
}

export const NOTHING_FOUND: Found = { matches: [], current: undefined };

/** A field with its buttons inside. */
function Entry({ children, ...rest }: InputHTMLAttributes<HTMLInputElement> & { ref?: Ref<HTMLInputElement>; children?: ReactNode }) {
  return (
    <span className="flex h-9 min-w-0 flex-1 items-center gap-0.5 rounded-lg border border-line-strong/80 bg-surface pr-0.5 focus-within:border-primary dark:bg-surface-2/60">
      <input type="text" autoComplete="off" spellCheck={false} className="h-full min-w-0 flex-1 bg-transparent px-2.5 text-[13px] outline-none placeholder:text-fg-subtle" {...rest} />
      {children}
    </span>
  );
}

export function FindBar({ session: { document, editor }, page, onFound, onClose }: { session: Session; /** The page that someone is looking at. */ page: number; onFound: (found: Found) => void; onClose: () => void }) {
  const toast = useToast();
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const [matchCase, setMatchCase] = useState(false);
  const [wholeWords, setWholeWords] = useState(false);
  const [isReplacing, setReplacing] = useState(false);
  const [replacement, setReplacement] = useState('');
  /** The match that someone is looking at. */
  const [focus, setFocus] = useState<Match>();
  const { edits } = useEditorState(editor);
  const [pagesRead, setPagesRead] = useState(0);
  const isReading = pagesRead < document.pageCount;

  // The rest of the document is read as soon as someone looks for something.
  useEffect(() => {
    let isClosed = false;
    void (async () => {
      for (let i = 0; i < document.pageCount && !isClosed; i++) {
        await document.read(i).catch(() => undefined);
        if (!isClosed) setPagesRead(i + 1);
      }
    })();
    return () => {
      isClosed = true;
    };
  }, [document]);

  // Looking through all pages again after every single one would take too long.
  const batch = isReading ? Math.floor(pagesRead / 20) : -1;
  const matches = useMemo(
    () => (query ? editor.find(query, { matchCase, wholeWords }) : []),
    // The editor looks at the document as it is when these change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [editor, query, matchCase, wholeWords, edits, batch],
  );
  const at = focus ? matches.findIndex((match) => isEqual(match, focus)) : -1;
  const current = matches[at];
  const show = useCallback((match: Match): void => {
    setFocus(match);
    editor.showMatch(match);
  }, [editor]);

  // A search begins on the page that was in sight.
  const start = useRef(page);
  useEffect(() => {
    if (!query) start.current = page;
  }, [query, page]);
  useEffect(() => {
    if (!focus && matches.length) show(matches.find(({ item }) => item.page >= start.current) ?? matches[0]!);
  }, [focus, matches, show]);

  const go = (direction: 1 | -1): void => {
    if (matches.length) show(matches[at < 0 ? (direction > 0 ? 0 : matches.length - 1) : (at + direction + matches.length) % matches.length]!);
  };

  const latest = useRef(onFound);
  latest.current = onFound;
  useEffect(() => latest.current({ matches, current }), [matches, current]);
  useEffect(() => () => latest.current(NOTHING_FOUND), []);
  useEffect(() => input.current?.focus(), []);

  /** Says why something was not replaced. Letters that no font has are reported elsewhere. */
  const refuse = (count: number): void => {
    if (!editor.state.missing.length) toast.show(`${pluralize(count, 'match', 'matches')} can’t be changed.`, 'error');
  };
  const replaceOne = (): void => {
    if (!current) return;
    if (!editor.replaceMatches([current], replacement)) {
      refuse(1);
      return;
    }
    const rest = editor.find(query, { matchCase, wholeWords });
    const { item, from } = current;
    const isBehind = (match: Match): boolean => match.item.page > item.page || (isEqual(match.item, item) && match.from >= from + replacement.length);
    const next = rest.find(isBehind) ?? rest[Math.min(at, rest.length - 1)];
    if (next) show(next);
  };
  const replaceAll = (): void => {
    const count = editor.replaceMatches(matches, replacement);
    if (count) toast.show(`Replaced ${pluralize(count, 'match', 'matches')}.`, 'success');
    if (count < matches.length) refuse(matches.length - count);
  };
  const look = (change: () => void): void => {
    setFocus(undefined);
    change();
  };

  const status = !query ? '' : matches.length ? `${at < 0 ? '–' : at + 1} of ${matches.length}` : isReading ? '' : 'No matches';
  return (
    <div
      role="search"
      aria-label="Find and replace"
      data-find-bar
      data-testid="find-bar"
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          onClose();
        }
      }}
      className="absolute right-4 top-3 z-20 w-[min(400px,calc(100%-2rem))] animate-pop-in rounded-2xl border border-line bg-surface p-2 shadow-pop"
    >
      <div className="flex items-center gap-1">
        <BarButton icon={ChevronRight} label={isReplacing ? 'Hide replace' : 'Show replace'} aria-expanded={isReplacing} onClick={() => setReplacing(!isReplacing)} className={cn('w-6 [&>svg]:transition-transform', isReplacing && '[&>svg]:rotate-90')} />
        <Entry
          ref={input}
          aria-label="Find in document"
          placeholder="Find in document"
          value={query}
          onChange={(event) => look(() => setQuery(event.target.value))}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
            event.preventDefault();
            go(event.shiftKey ? -1 : 1);
          }}
        >
          <span className="shrink-0 whitespace-nowrap px-1 text-[12px] tabular-nums text-fg-muted" role="status" data-testid="find-status">
            {status}
          </span>
          <BarButton icon={CaseSensitive} label="Match case" isOn={matchCase} onClick={() => look(() => setMatchCase(!matchCase))} />
          <BarButton icon={WholeWord} label="Whole words" isOn={wholeWords} onClick={() => look(() => setWholeWords(!wholeWords))} />
        </Entry>
        <BarButton icon={ArrowUp} label="Previous match" shortcut="Shift+Enter" disabled={!matches.length} onClick={() => go(-1)} className="w-7" />
        <BarButton icon={ArrowDown} label="Next match" shortcut="Enter" disabled={!matches.length} onClick={() => go(1)} className="w-7" />
        <BarButton icon={X} label="Close" shortcut="Esc" onClick={onClose} className="w-7" />
      </div>
      {isReplacing ? (
        <div className="mt-1.5 flex animate-fade-in items-center gap-1 pl-7">
          <Entry
            aria-label="Replace with"
            placeholder="Replace with"
            value={replacement}
            onChange={(event) => setReplacement(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
              event.preventDefault();
              replaceOne();
            }}
          />
          <Button size="sm" disabled={!matches.length} onClick={replaceOne}>
            Replace
          </Button>
          <Button size="sm" disabled={!matches.length || isReading} onClick={replaceAll}>
            Replace all
          </Button>
        </div>
      ) : null}
      {isReading && query ? (
        <p className="px-2 pb-0.5 pt-2 text-[12px] tabular-nums text-fg-muted">
          Reading page {pagesRead + 1} of {document.pageCount}…
        </p>
      ) : null}
    </div>
  );
}
