/** How answers are written as numbers, money, dates and the like, and how such answers are read. */
import { describe, expect, it } from 'vitest';
import { expectation, formatAnswer, isBelowZero, printDate, readNumber, storedNumber } from '@/pdf/forms/formats';
import type { AnswerFormat, NumberFormat } from '@/pdf/forms/model';

const number = (extra: Partial<NumberFormat> = {}): NumberFormat => ({ kind: 'number', decimals: 2, group: ',', point: '.', currency: '', isCurrencyFirst: true, ...extra });
const date = (pattern: string): AnswerFormat => ({ kind: 'date', pattern });

describe('a number', () => {
  it.each([
    ['5', '5'], ['1234.5', '1234.5'], ['-1234.50', '-1234.50'], ['+7', '7'], ['.5', '0.5'], ['-,5', '-0.5'], ['12.', '12'], ['007', '007'],
    ['1,234', '1234'], ['1,234.56', '1234.56'], ['1,234,567', '1234567'], ['1.234.567', '1234567'], ['1.234,56', '1234.56'], ['12,34,567.8', '1234567.8'],
    // One comma that cannot be between thousands stands before the decimals.
    ['3,14', '3.14'], ['0,125', '0.125'], ['1234,567', '1234.567'],
    ['1 234,56', '1234.56'], ['1\u202f234,56 €', '1234.56'], ["1'234.50", '1234.50'], ['1’234', '1234'],
    ['$1,234.50', '1234.50'], ['-$5', '-5'], ['$-5', '-5'], ['(5.25)', '-5.25'], ['($5.25)', '-5.25'], ['−5', '-5'], ['৳ 500', '500'], [' 5 ', '5'],
  ])('is understood however it is written: %s', (text, expected) => {
    expect(storedNumber(text)).toBe(expected);
  });

  it.each(['', ' ', '-', '.', ',', 'abc', '5 apples', '1.2.3', '1,2,3', '1-2', '--5', '(5', '5)', '$', '1e5', '12/31/2026', '1,23,', 'Infinity'])('is nothing else: “%s”', (text) => {
    expect(storedNumber(text)).toBeUndefined();
  });

  it('is read the way the form writes it', () => {
    const european = number({ group: '.', point: ',', currency: ' kr.' });
    expect(['1.234', '1.234,5', '1234,5', '3,14', '1,234', '12.34', '500 kr.'].map((text) => storedNumber(text, european))).toEqual(['1234', '1234.5', '1234.5', '3.14', '1.234', '12.34', '500']);
    const percent = number({ isPercent: true });
    expect(['25%', '25 %', '0.25', '2.5%', '25'].map((text) => storedNumber(text, percent))).toEqual(['0.25', '0.25', '0.25', '0.025', '25']);
    expect(storedNumber('25%')).toBeUndefined();
  });

  it('can be very long without taking long', () => {
    const before = performance.now();
    expect(storedNumber(`${'9'.repeat(200_000)}x`)).toBeUndefined();
    expect(storedNumber(`${'9,'.repeat(100_000)}9`)).toBeUndefined();
    expect(storedNumber('9'.repeat(400))).toBeUndefined();
    expect(storedNumber('9'.repeat(30))).toBe('9'.repeat(30));
    expect(performance.now() - before).toBeLessThan(500);
  });

  it('is counted with as other apps do', () => {
    expect([readNumber('1234.5'), readNumber('1,234.5'), readNumber('abc'), readNumber('')]).toEqual([1234.5, 1234.5, undefined, undefined]);
  });
});

describe('how a number is written', () => {
  const write = (text: string, extra: Partial<NumberFormat> = {}): string | undefined => formatAnswer(number(extra), text);

  it('has the decimals and separators that the form wants', () => {
    expect([write('1234567.891'), write('0'), write('.5'), write('1000')]).toEqual(['1,234,567.89', '0.00', '0.50', '1,000.00']);
    expect(write('1234.5', { group: '' })).toBe('1234.50');
    expect(write('1234567.5', { group: '.', point: ',' })).toBe('1.234.567,50');
    expect(write('1234.5', { group: '', point: ',', decimals: 1 })).toBe('1234,5');
    expect(write('1234.5', { group: "'" })).toBe("1'234.50");
    expect(write('1234.5', { decimals: 0 })).toBe('1,235');
  });

  it('is rounded as people do it', () => {
    // The computer has none of these numbers exactly.
    expect(['1.005', '2.675', '1.115', '-1.005', '0.285', '1.45'].map((text) => write(text))).toEqual(['1.01', '2.68', '1.12', '-1.01', '0.29', '1.45']);
    expect(write('999.995')).toBe('1,000.00');
    expect(write('-0.001')).toBe('0.00');
    expect(write('12345678901234567890')).toMatch(/^12,345,678,901,234,56\d,\d{3}\.00$/);
  });

  it('can be an amount of money', () => {
    expect([write('5', { currency: '$' }), write('-5', { currency: '$' }), write('5', { currency: ' €', isCurrencyFirst: false }), write('-5', { currency: ' €', isCurrencyFirst: false })]).toEqual(['$5.00', '-$5.00', '5.00 €', '-5.00 €']);
    expect([write('-5', { currency: '$', hasParentheses: true }), write('-5', { hidesMinus: true, isRed: true }), write('5', { hasParentheses: true })]).toEqual(['($5.00)', '5.00', '5.00']);
  });

  it('can be a share of a hundred', () => {
    expect([write('0.25', { isPercent: true }), write('0.075', { isPercent: true, decimals: 1 }), write('1.005', { isPercent: true, decimals: 1 })]).toEqual(['25.00%', '7.5%', '100.5%']);
  });

  it('says when it is below zero', () => {
    expect([isBelowZero(number(), '-5'), isBelowZero(number(), '5'), isBelowZero(number(), '-0.001'), isBelowZero(date('m/d'), '-5')]).toEqual([true, false, false, false]);
  });

  it('is not made up', () => {
    expect([write('abc'), write(''), write('-')]).toEqual([undefined, undefined, undefined]);
  });
});

describe('a date', () => {
  const now = new Date(2026, 11, 31, 15, 4, 5);

  it('is written the way the form wants', () => {
    const patterns = ['m/d/yy', 'mm/dd/yyyy', 'dd-mmm-yy', 'd. mmmm yyyy', 'dddd, mmm d', 'ddd', 'yyyy-mm-dd HH:MM:ss', 'h:M:s t', 'hh:MM tt', 'H\\h', 'mmm-yy'];
    expect(patterns.map((pattern) => printDate(pattern, now))).toEqual(['12/31/26', '12/31/2026', '31-Dec-26', '31. December 2026', 'Thursday, Dec 31', 'Thu', '2026-12-31 15:04:05', '3:4:5 p', '03:04 pm', '15h', 'Dec-26']);
    expect(printDate('h:MM tt', new Date(2026, 0, 1, 0, 30))).toBe('12:30 am');
  });

  it('is read in the order of the form', () => {
    const read = (pattern: string, text: string): string | undefined => formatAnswer(date(pattern), text);
    expect(read('mm/dd/yyyy', '1/5/2024')).toBe('01/05/2024');
    expect(read('dd.mm.yyyy', '1.5.2024')).toBe('01.05.2024');
    expect(read('dd-mmm-yy', '5 January 2024')).toBe('05-Jan-24');
    expect(read('mm/dd/yyyy', 'Jan 5, 2024')).toBe('01/05/2024');
    expect(read('mm/dd/yyyy', '5 sept 2024')).toBe('09/05/2024');
    expect(read('mm/dd/yyyy', '2024-01-05')).toBe('01/05/2024');
    expect(read('d-mmm-yyyy', '5/1/2024')).toBe('5-Jan-2024');
    expect(read('yy-mm-dd', '24-1-5')).toBe('24-01-05');
    expect(read('mm/dd/yyyy', '1/5/49')).toBe('01/05/2049');
    expect(read('mm/dd/yyyy', '1/5/50')).toBe('01/05/1950');
    expect(read('mmm-yy', '3/2024')).toBe('Mar-24');
    // Without a year it is this one.
    expect(read('mm/dd/yyyy', '1/5')).toBe(`01/05/${new Date().getFullYear()}`);
    expect(read('m/d', '01/05')).toBe('1/5');
    expect(read('m/d/yyyy HH:MM', '1/5/2024 7:30 pm')).toBe('1/5/2024 19:30');
    expect(read('m/d/yyyy HH:MM', '1/5/2024')).toBe('1/5/2024 00:00');
  });

  it('can be a time', () => {
    const read = (pattern: string, text: string): string | undefined => formatAnswer(date(pattern), text);
    expect([read('HH:MM', '7:05'), read('h:MM tt', '19:05'), read('h:MM tt', '7:05 PM'), read('HH:MM:ss', '7:5'), read('HH:MM', '12:15 am'), read('HH:MM', '7pm')]).toEqual(['07:05', '7:05 pm', '7:05 pm', '07:05:00', '00:15', '19:00']);
  });

  it.each([['mm/dd/yyyy', '13/45/2024'], ['mm/dd/yyyy', '2/30/2024'], ['mm/dd/yyyy', 'tomorrow'], ['mm/dd/yyyy', '1'], ['mm/dd/yyyy', '1/5/202'], ['mm/dd/yyyy', '1/2/3/4'], ['HH:MM', '25:00'], ['HH:MM', '7:60'], ['mm/dd/yyyy', '1/5/2024 soon'], ['HH:MM', '13:00 pm'], ['mm/dd/yyyy', '']])('is not made up: %s from “%s”', (pattern, text) => {
    expect(formatAnswer(date(pattern), text)).toBeUndefined();
  });

  it('knows leap years', () => {
    expect(formatAnswer(date('mm/dd/yyyy'), '2/29/2024')).toBe('02/29/2024');
    expect(formatAnswer(date('mm/dd/yyyy'), '2/29/2023')).toBeUndefined();
  });
});

describe('digits', () => {
  it('get what the form writes between them', () => {
    const phone: AnswerFormat = { kind: 'digits', masks: ['(999) 999-9999', '999-9999'] };
    expect(['5551234567', '555.123.4567', '(555) 123-4567', '555 1234', '12345'].map((text) => formatAnswer(phone, text))).toEqual(['(555) 123-4567', '(555) 123-4567', '(555) 123-4567', '555-1234', undefined]);
    expect(formatAnswer({ kind: 'digits', masks: ['99999-9999'] }, '123456789')).toBe('12345-6789');
    // Letters among them mean something else.
    expect(formatAnswer({ kind: 'digits', masks: ['99999'] }, 'ab12345')).toBeUndefined();
  });
});

describe('what a form expects', () => {
  it('is said with an example', () => {
    const day = new Date(2026, 11, 31, 15, 4);
    expect(expectation(number(), day)).toBe('a number');
    expect(expectation(date('mm/dd/yyyy'), day)).toBe('a date like 12/31/2026');
    expect(expectation(date('HH:MM'), day)).toBe('a time like 15:04');
    expect(expectation({ kind: 'digits', masks: ['(999) 999-9999', '999-9999'] }, day)).toBe('10 or 7 digits');
    expect(expectation({ kind: 'digits', masks: ['99999'] }, day)).toBe('5 digits');
  });
});
