// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { RedactionReport, type RedactionCheck } from '../../src/features/security/RedactionReport';

afterEach(cleanup);

const nowhere = { pages: [], places: [] };
const word = (text: string, extra: Partial<RedactionCheck['words'][number]> = {}) => ({ text, caseSensitive: false, wholeWord: false, ...nowhere, ...extra });

/** What the report says, one line for each message. */
function report(check: Partial<RedactionCheck>, hiddenInformationRemoved = true): string[] {
  render(<RedactionReport check={{ areas: 2, words: [], drawnByHand: false, unread: [], unreadPages: [], ...check }} hiddenInformationRemoved={hiddenInformationRemoved} />);
  return screen.getAllByRole('status').map((message) => message.textContent!);
}

describe('report about a redacted file', () => {
  it('confirms that the words are gone', () => {
    const [message, ...more] = report({ words: [word('Jane'), word('Roe')] });
    expect(more).toEqual([]);
    expect(message).toMatch(/^Verified/);
    expect(message).toContain('“Jane” and “Roe”');
    expect(message).toContain('the 2 redacted areas');
    expect(message).toContain('Words in pictures can’t be checked.');
  });

  it('does not claim more than was checked', () => {
    const [boxesOnly] = report({ areas: 1, drawnByHand: true });
    expect(boxesOnly).toMatch(/^Marked areas checked/);
    expect(boxesOnly).toContain('the redacted area.');
    expect(boxesOnly).toContain('was not searched for the same words');
    cleanup();
    expect(report({ words: [word('Jane')], drawnByHand: true })[0]).toContain('What you marked by hand was not searched for elsewhere.');
    cleanup();
    expect(report({ words: [word('Jane')], unread: ['files', 'signatures', 'unknownFormats'] })[0]).toContain('Attached files, certificates of digital signatures and parts in an unknown format were not searched.');
  });

  it('names the pages and places where a word is left', () => {
    const [warning, areas] = report({ words: [word('Jane', { pages: [1, 2, 4], places: ['bookmarks', 'layers'] }), word('Roe')] }, false);
    expect(warning).toMatch(/^“Jane” can still be found/);
    expect(warning).toContain('on pages 2-3, 5 (in the text or in a note, link or form field), in the bookmarks and in the names of layers');
    expect(warning).toContain('Go back to mark it on these pages.');
    expect(warning).toContain('Turn on “Remove hidden information”');
    expect(areas).toMatch(/^Marked areas checked/);
    expect(document.body.textContent).not.toContain('Verified');
  });

  it('names the pages that could not be read', () => {
    const [warning, areas] = report({ words: [word('Jane'), word('Roe')], unreadPages: [1, 2] });
    expect(warning).toMatch(/^The text of pages 2-3 could not be read/);
    expect(warning).toContain('“Jane” and “Roe” may still be there, but can’t be found in the rest of the new file.');
    expect(areas).toMatch(/^Marked areas checked/);
    expect(document.body.textContent).not.toContain('Verified');
    cleanup();
    const [found, unread] = report({ words: [word('Jane', { pages: [0] })], unreadPages: [6] });
    expect(found).toMatch(/^“Jane” can still be found/);
    expect(unread).toContain('The text of page 7 could not be read“Jane” may still be there.');
  });

  it('only gives advice that helps', () => {
    const [kept] = report({ words: [word('Jane', { places: ['linkTargets'] })] }, false);
    expect(kept).toContain('can’t be changed here');
    expect(kept).not.toContain('Remove hidden information');
    cleanup();
    const [longer] = report({ words: [word('Ann', { pages: [0], wholeWord: true })] });
    expect(longer).toContain('on page 1 (');
    expect(longer).toContain('Go back to mark it on this page.');
    expect(longer).toContain('Longer words that contain it count as well.');
  });
});
