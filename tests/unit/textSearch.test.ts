import { describe, expect, it } from 'vitest';
import { textFinder } from '../../src/pdf/textSearch';

const find = (query: string, text: string, options: { caseSensitive?: boolean; wholeWord?: boolean } = {}): string[] =>
  textFinder(query, { caseSensitive: false, wholeWord: false, ...options })(text).map(({ start, end }) => text.slice(start, end));

describe('text search', () => {
  it.each([
    ['a word in any case', 'smith', 'Mr Smith and Mrs SMITH', ['Smith', 'SMITH']],
    ['words on two lines', 'John Smith', 'signed by John\nSmith', ['John\nSmith']],
    ['words without a space between them', 'John Smith', 'JohnSmith', ['JohnSmith']],
    ['a word that is hyphenated at the end of a line', 'Johannesson', 'by Alexander Johannes-\nson in May', ['Johannes-\nson']],
    ['a word with a soft hyphen', 'Johannesson', 'Johannes\u00adson, Johannes\u00ad\nson', ['Johannes\u00adson', 'Johannes\u00ad\nson']],
    ['a typographic apostrophe', "O'Brien", 'Conan O’Brien, Conan O´Brien', ['O’Brien', 'O´Brien']],
    ['typographic quotation marks', '"Falcon"', 'the “Falcon” project', ['“Falcon”']],
    ['long dashes', '9876-5432', 'account 9876–5432', ['9876–5432']],
    ['an ellipsis', 'wait...', 'wait…', ['wait…']],
    ['ligatures and full-width letters', 'office 12', 'oﬃce １２', ['oﬃce １２']],
    ['an accent that is a character of its own', 'José', 'Jose\u0301 and José', ['Jose\u0301', 'José']],
    ['an accent that is drawn before or after its letter', 'Müller René', 'M¨uller Ren´e, Mu¨ller Rene´', ['M¨uller Ren´e', 'Mu¨ller Rene´']],
    ['letters that change their length in capitals', 'Weiß', 'HERR WEISS, Herr Weiß', ['WEISS', 'Weiß']],
    ['a number in groups', 'DE89370400440532013000', 'IBAN DE89 3704 0044 0532 0130 00.', ['DE89 3704 0044 0532 0130 00']],
    ['a number in groups on two lines', '9876-5432-1000', '9876-5432-\n1000', ['9876-5432-\n1000']],
    ['a number without its groups', '9876 5432', '98765432', ['98765432']],
    ['letters that are set wide apart', 'John Smith', 'J O H N   S M I T H', ['J O H N   S M I T H']],
    ['a word with stray spaces', 'Property', 'P ro p erty', ['P ro p erty']],
    ['an address that is broken at its punctuation', 'john@example.com', 'john@\nexample.com', ['john@\nexample.com']],
    ['invisible characters', 'Smith', 'S\u200bmi\u200dth', ['S\u200bmi\u200dth']],
  ])('finds %s', (_, query, text, matches) => {
    expect(find(query, text)).toEqual(matches);
  });

  it.each([
    ['the end and the start of two other words', 'art', 'bar tender'],
    ['two short numbers next to each other', '2026', '20 26'],
    ['words with a dash between them', 'notable', 'not - able'],
    ['an empty search', '  ', 'some text'],
  ])('does not take %s for a match', (_, query, text) => {
    expect(find(query, text)).toEqual([]);
  });

  it('respects “Match case” and “Whole words”', () => {
    expect(find('smith', 'Smith smith', { caseSensitive: true })).toEqual(['smith']);
    expect(find('art', 'art, start, Artist', { wholeWord: true })).toEqual(['art']);
    expect(find('A+', 'A+ (a+)', { caseSensitive: true })).toEqual(['A+']);
  });
});
