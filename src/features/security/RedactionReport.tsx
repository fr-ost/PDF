/** Tells what was checked in a redacted file, and where words can still be found. */
import { Alert } from '../../components/ui/Feedback';
import type { StoragePlace, WordLocations } from '../../pdf/engines/fileSearch';
import type { UnreadData } from '../../pdf/engines/storedText';
import { formatPageList } from '../../pdf/pageRanges';

/** A word that was searched for and marked. */
export interface MarkedWord {
  text: string;
  caseSensitive: boolean;
  wholeWord: boolean;
}

export interface RedactionCheck {
  /** Number of marked areas. None of them has any text left. */
  areas: number;
  /** Some areas were marked without a search, so their words are not known. */
  drawnByHand: boolean;
  words: (MarkedWord & WordLocations)[];
  unread: UnreadData[];
  /** Damaged pages: what they say is not known. */
  unreadPages: number[];
}

const PLACES: Record<StoragePlace, string> = {
  properties: 'in the document properties',
  bookmarks: 'in the bookmarks',
  tags: 'in the tags for screen readers',
  files: 'in the list of attached files',
  scripts: 'in a script',
  fields: 'in a form field that is on no page',
  linkTargets: 'in the names of link targets',
  pageLabels: 'in the page labels',
  layers: 'in the names of layers',
  other: 'in other hidden information',
};
/** Links and viewers need these, so they are never removed. */
const KEPT: StoragePlace[] = ['linkTargets', 'pageLabels', 'layers'];

const UNREAD: Record<UnreadData, string> = {
  files: 'attached files',
  signatures: 'certificates of digital signatures',
  programData: 'private data of other programs',
  unknownFormats: 'parts in an unknown format',
};

const list = (items: string[]): string => new Intl.ListFormat('en-GB').format(items);
const listPages = (pages: number[]): string => `page${pages.length > 1 ? 's' : ''} ${formatPageList(pages)}`;

export function RedactionReport({ check, hiddenInformationRemoved }: { check: RedactionCheck; hiddenInformationRemoved: boolean }) {
  const { areas, words, drawnByHand, unreadPages } = check;
  const left = words.filter(({ pages, places }) => pages.length + places.length > 0);
  const marked = list(words.map(({ text }) => `“${text}”`));
  const markedAreas = areas === 1 ? 'the redacted area' : `the ${areas} redacted areas`;
  const unread = list(check.unread.map((data) => UNREAD[data]));
  const notSearched = words.length > 0 && unread ? ` ${unread.charAt(0).toUpperCase()}${unread.slice(1)} were not searched.` : '';
  return (
    <div className="space-y-2">
      {left.map((word) => (
        <Alert key={word.text} tone="warning" title={`“${word.text}” can still be found`}>
          {whereLeft(word, hiddenInformationRemoved)}
        </Alert>
      ))}
      {unreadPages.length > 0 ? (
        <Alert tone="warning" title={`The text of ${listPages(unreadPages)} could not be read`}>
          {marked} may still be there{left.length === 0 ? ', but can’t be found in the rest of the new file' : ''}.
        </Alert>
      ) : null}
      {words.length > 0 && left.length + unreadPages.length === 0 ? (
        <Alert tone="success" title="Verified">
          No text is left in {markedAreas}, and {marked} can’t be found anywhere in the text or the hidden information of the new file.
          {drawnByHand ? ' What you marked by hand was not searched for elsewhere.' : ''} Words in pictures can’t be checked.{notSearched}
        </Alert>
      ) : (
        <Alert title="Marked areas checked">
          No text is left in {markedAreas}.{words.length === 0 ? ' The rest of the file was not searched for the same words. Use “Find text to redact” to look for them.' : ''}{notSearched}
        </Alert>
      )}
    </div>
  );
}

function whereLeft({ pages, places, wholeWord }: RedactionCheck['words'][number], hiddenInformationRemoved: boolean): string {
  const where = places.map((place) => PLACES[place]);
  if (pages.length > 0) where.unshift(`on ${listPages(pages)} (in the text or in a note, link or form field)`);
  const sentences = [`It is still ${list(where)}.`];
  if (pages.length > 0) sentences.push(`Go back to mark it on ${pages.length > 1 ? 'these pages' : 'this page'}.`);
  if (!hiddenInformationRemoved && places.some((place) => !KEPT.includes(place))) sentences.push('Turn on “Remove hidden information” to delete it from the parts that are not visible.');
  if (places.some((place) => KEPT.includes(place))) sentences.push('Names of link targets, page labels and layers can’t be changed here.');
  if (wholeWord) sentences.push('Longer words that contain it count as well.');
  return sentences.join(' ');
}
