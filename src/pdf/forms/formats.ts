/** Writes answers the way a form wants them, as numbers, money, dates or digits, and reads what people type for that. */
import type { AnswerFormat, NumberFormat } from './model';

const digitsIn = (text: string): string => text.replace(/\D/g, '');

// --- Numbers ------------------------------------------------------------------------

/** Between groups of digits. Commas and points can also stand before the decimals. */
const SPACES = /[\s'’]/g;
const GROUPED = /^\d{1,3}([.,])(?:\d{2,3}\1)*\d{3}$/;

/**
 * The number that a text stands for, as it is stored: with a point before its
 * decimals and nothing else. Undefined if it is not a number. `format`: how
 * the form writes it, which decides what a single comma or point means.
 */
export function storedNumber(text: string, format?: NumberFormat): string | undefined {
  let rest = text.replaceAll('−', '-').replace(/\p{Sc}/gu, '').replace(SPACES, '');
  const currency = format?.currency.replace(SPACES, '');
  if (currency) rest = rest.replace(currency, '');
  const isPercent = !!format?.isPercent && rest.endsWith('%');
  if (isPercent) rest = rest.slice(0, -1);
  const [, open, sign, digits = '', close] = /^(\()?([-+])?([\d.,]+)(\))?$/.exec(rest) ?? [];
  if (!/\d/.test(digits) || !!open !== !!close || (open && sign)) return undefined;

  const [groups, usual] = format?.point === ',' ? ['.', ','] : [',', '.'];
  const last = Math.max(digits.lastIndexOf('.'), digits.lastIndexOf(','));
  const mark = digits[last];
  let [whole, decimals] = [digits, ''];
  if (mark) {
    const isRepeated = digits.indexOf(mark) !== last;
    const isGroup = isRepeated || (mark === groups && !digits.includes(usual) && GROUPED.test(digits) && !digits.startsWith('0'));
    if (!isGroup) [whole, decimals] = [digits.slice(0, last), digits.slice(last + 1)];
    if (/[.,]/.test(whole) && !GROUPED.test(whole)) return undefined;
  }
  const number = `${digitsIn(whole) || '0'}${decimals && `.${decimals}`}`;
  if (!Number.isFinite(Number(number))) return undefined;
  // Moving the point this way brings in no errors, as a division would.
  return `${open || sign === '-' ? '-' : ''}${isPercent ? Number(`${number}e-2`) : number}`;
}

export function readNumber(text: string): number | undefined {
  const number = storedNumber(text);
  return number === undefined ? undefined : Number(number);
}

/** The digits of a number without its sign, rounded as people do it. */
export function roundedDigits(value: number, decimals: number, isPercent = false): string {
  const digits = new Intl.NumberFormat('en-US', { style: isPercent ? 'percent' : 'decimal', useGrouping: false, minimumFractionDigits: decimals, maximumFractionDigits: decimals });
  return digits.format(Math.abs(value)).replace('%', '');
}

const isZero = (digits: string): boolean => !/[1-9]/.test(digits);

function writeNumber(format: NumberFormat, value: number): string {
  const { decimals, group, point, currency, isCurrencyFirst, isPercent, hasParentheses, hidesMinus } = format;
  const digits = roundedDigits(value, decimals, isPercent);
  const [whole = '', fraction] = digits.split('.');
  const number = `${whole.replace(/\B(?=(?:\d{3})+$)/g, group)}${fraction ? `${point}${fraction}` : ''}${isPercent ? '%' : ''}`;
  const amount = isCurrencyFirst ? `${currency}${number}` : `${number}${currency}`;
  if (value >= 0 || isZero(digits) || hidesMinus) return amount;
  return hasParentheses ? `(${amount})` : `-${amount}`;
}

/** Whether a number is written as one below zero. */
export function isBelowZero(format: AnswerFormat, text: string): boolean {
  if (format.kind !== 'number') return false;
  const value = readNumber(text) ?? 0;
  return value < 0 && !isZero(roundedDigits(value, format.decimals, format.isPercent));
}

// --- Dates and times ----------------------------------------------------------------

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
/** The parts of a pattern: m stands for the month, and M for minutes. */
const PATTERN = /\\.|d{1,4}|m{1,4}|yyyy|yy|HH?|hh?|MM?|ss?|tt?/g;
/** Years with two digits below this one are in this century. */
const HORIZON = 50;

type DatePart = 'year' | 'month' | 'day' | 'hour' | 'minute' | 'second';
const PARTS: Readonly<Record<string, DatePart>> = { y: 'year', m: 'month', d: 'day', H: 'hour', h: 'hour', M: 'minute', s: 'second' };

const two = (value: number): string => String(value).padStart(2, '0');

export function printDate(pattern: string, date: Date): string {
  const [day, month, year, hour] = [date.getDate(), date.getMonth(), date.getFullYear(), date.getHours()];
  const half = hour < 12 ? 'am' : 'pm';
  const parts: Record<string, string> = {
    d: String(day), dd: two(day), ddd: DAYS[date.getDay()]!.slice(0, 3), dddd: DAYS[date.getDay()]!,
    m: String(month + 1), mm: two(month + 1), mmm: MONTHS[month]!.slice(0, 3), mmmm: MONTHS[month]!,
    yy: two(year % 100), yyyy: String(year).padStart(4, '0'),
    H: String(hour), HH: two(hour), h: String(hour % 12 || 12), hh: two(hour % 12 || 12),
    M: String(date.getMinutes()), MM: two(date.getMinutes()), s: String(date.getSeconds()), ss: two(date.getSeconds()), t: half[0]!, tt: half,
  };
  return pattern.replace(PATTERN, (part) => parts[part] ?? part.slice(1));
}

/** What a pattern asks for, in its order. Names of weekdays say nothing that has to be known. */
const partsOf = (pattern: string): DatePart[] => [...new Set((pattern.match(PATTERN) ?? []).filter((part) => !/^(?:\\|t|ddd)/.test(part)).map((part) => PARTS[part[0]!]!))];

const startsName = (names: readonly string[], word: string): number => (word.length < 3 ? -1 : names.findIndex((name) => name.toLowerCase().startsWith(word)));

/** Reads a date in the order that the pattern has. */
function readDate(pattern: string, text: string): Date | undefined {
  const wanted = partsOf(pattern);
  const found: Partial<Record<DatePart, number>> = {};
  const numbers: string[] = [];
  let half: string | undefined;
  for (const [word] of text.toLowerCase().matchAll(/\d+|\p{L}+/gu)) {
    if (/\d/.test(word)) numbers.push(word);
    else if (found.month === undefined && startsName(MONTHS, word) >= 0) found.month = startsName(MONTHS, word) + 1;
    else if (/^[ap]m?$/.test(word)) half = word[0];
    else if (startsName(DAYS, word) < 0 && !(numbers.length && /^(?:st|nd|rd|th)$/.test(word))) return undefined;
  }
  // The other way round, a year comes first everywhere.
  const order: readonly DatePart[] = numbers[0]?.length === 4 && wanted.includes('year') ? ['year', 'month', 'day', ...wanted.filter((part) => PARTS.H === part || part === 'minute' || part === 'second')] : wanted;
  const year = numbers.findIndex((number) => number.length === 4);
  if (year >= 0 && wanted.includes('year')) found.year = Number(numbers.splice(year, 1)[0]);
  for (const part of order) {
    if (found[part] !== undefined || !wanted.includes(part) || !numbers.length) continue;
    const number = numbers.shift()!;
    if (number.length > 2 || (part === 'year' && number.length < 2)) return undefined;
    found[part] = part === 'year' ? Number(number) + (Number(number) < HORIZON ? 2000 : 1900) : Number(number);
  }
  if (numbers.length || !wanted.length || wanted.some((part) => part !== 'year' && part !== 'minute' && part !== 'second' && found[part] === undefined && !(part === 'hour' && wanted.includes('day')))) return undefined;

  const { year: y = new Date().getFullYear(), month = 1, day = 1, minute = 0, second = 0 } = found;
  let { hour = 0 } = found;
  if (half) {
    if (hour < 1 || hour > 12) return undefined;
    hour = (hour % 12) + (half === 'p' ? 12 : 0);
  }
  const date = new Date(2000, 0, 1, hour, minute, second);
  date.setFullYear(y, month - 1, day);
  const isReal = date.getMonth() === month - 1 && date.getDate() === day && hour < 24 && minute < 60 && second < 60;
  return isReal ? date : undefined;
}

// --- All of them --------------------------------------------------------------------

/** What the form shows for an answer. Undefined if the answer is not what the form expects. */
export function formatAnswer(format: AnswerFormat, text: string): string | undefined {
  if (format.kind === 'number') {
    const value = readNumber(text);
    return value === undefined ? undefined : writeNumber(format, value);
  }
  if (format.kind === 'date') {
    const date = readDate(format.pattern, text);
    return date && printDate(format.pattern, date);
  }
  const digits = [...digitsIn(text)];
  const mask = format.masks.find((own) => own.split('9').length - 1 === digits.length);
  return mask && /^[\d\s().+/-]*$/.test(text) ? mask.replace(/9/g, () => digits.shift()!) : undefined;
}

/** What a form expects, for people. */
export function expectation(format: AnswerFormat, now = new Date()): string {
  if (format.kind === 'number') return 'a number';
  if (format.kind === 'digits') return `${format.masks.map((mask) => mask.split('9').length - 1).join(' or ')} digits`;
  const isTime = partsOf(format.pattern).every((part) => part === 'hour' || part === 'minute' || part === 'second');
  return `a ${isTime ? 'time' : 'date'} like ${printDate(format.pattern, now)}`;
}
