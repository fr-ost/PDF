import { describe, expect, test } from 'vitest';
import { linkTarget } from '@/pdf/engines/annotations';

describe('the address that a link opens', () => {
  test.each([
    ['example.com', 'https://example.com/'],
    ['  example.com/a page.pdf ', 'https://example.com/a%20page.pdf'],
    ['http://intranet/wiki', 'http://intranet/wiki'],
    ['example.com:8080/a', 'https://example.com:8080/a'],
    ['localhost:8080', 'https://localhost:8080/'],
    ['https://münchen.de', 'https://xn--mnchen-3ya.de/'],
    ['https://my_shop.example.com.', 'https://my_shop.example.com./'],
    ['https://[2001:db8::1]:8443/', 'https://[2001:db8::1]:8443/'],
    ['192.168.0.1/admin', 'https://192.168.0.1/admin'],
    ['name@example.com', 'mailto:name@example.com'],
    ['mailto:?subject=Hello', 'mailto:?subject=Hello'],
    ['tel:+47 22 22 22 22', 'tel:+47 22 22 22 22'],
  ])('%s', (typed, opened) => {
    expect(linkTarget(typed)).toBe(opened);
  });

  test.each(['', ' ', 'not an address', 'https://not an address', 'exa"mple.com', 'example..com', '.com', 'https://...', '(soon)', 'mailto:', 'mailto:nobody', 'tel:', 'tel:later', 'javascript:alert(1)', 'file:///etc/hosts', 'data:text/html,hello'])('%j is not one', (typed) => {
    expect(linkTarget(typed)).toBeUndefined();
  });
});
