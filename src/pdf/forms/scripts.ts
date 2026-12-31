/**
 * Understands the scripts that forms use for totals and for the look of
 * answers: the calls that every viewer has built in, and simple formulas.
 * Nothing is ever run. A script that does anything else is not understood.
 */
import type { AnswerFormat, Formula, FormulaCall, NumberFormat } from './model';

type Token = { kind: 'name' | 'sign'; text: string } | { kind: 'text'; value: string } | { kind: 'number'; value: number };
type Value = string | number | boolean;

class NotUnderstood extends Error {}

const TOKEN = /\s+|\/\/[^\n\r]*|\/\*[\s\S]*?\*\/|(?<number>(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)|(?<name>[A-Za-z_$][\w$]*)|(?<text>"(?:[^"\\\n\r]|\\[\s\S])*"|'(?:[^'\\\n\r]|\\[\s\S])*')|(?<sign>[-+*/%()[\],;.=])/y;
const ESCAPES: Readonly<Record<string, string>> = { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', v: '\v', 0: '\0' };

/** What stands between quotation marks. */
const unquoted = (written: string): string =>
  written.slice(1, -1).replace(/\\(?:u([\da-fA-F]{4})|x([\da-fA-F]{2})|([\s\S]))/g, (_, unicode?: string, hex?: string, other = '') => (unicode ?? hex ? String.fromCharCode(parseInt((unicode ?? hex)!, 16)) : (ESCAPES[other] ?? other)));

function tokensOf(script: string): Token[] {
  const tokens: Token[] = [];
  for (let at = 0; at < script.length; at = TOKEN.lastIndex) {
    TOKEN.lastIndex = at;
    const groups = TOKEN.exec(script)?.groups;
    if (!groups) throw new NotUnderstood();
    if (groups.number) tokens.push({ kind: 'number', value: Number(groups.number) });
    else if (groups.name) tokens.push({ kind: 'name', text: groups.name });
    else if (groups.text) tokens.push({ kind: 'text', value: unquoted(groups.text) });
    else if (groups.sign) tokens.push({ kind: 'sign', text: groups.sign });
  }
  return tokens;
}

/** A field itself, before anything is asked of it. */
class Reference {
  constructor(readonly name: string) {}
}

/** The functions that formulas can use, and with how many parts. */
const FUNCTIONS: Readonly<Record<string, [FormulaCall, least: number, most: number]>> = {
  AFMakeNumber: ['number', 1, 1], Number: ['number', 1, 1], parseFloat: ['number', 1, 1],
  'Math.abs': ['abs', 1, 1], 'Math.round': ['round', 1, 1], 'Math.floor': ['floor', 1, 1], 'Math.ceil': ['ceil', 1, 1], 'Math.min': ['min', 1, Infinity], 'Math.max': ['max', 1, Infinity],
};
const SIMPLE: Readonly<Record<string, FormulaCall>> = { SUM: 'sum', PRD: 'product', AVG: 'average', MIN: 'min', MAX: 'max' };
/** Larger or deeper formulas are not meant for a form. */
const MOST_PARTS = 1000;
const DEEPEST = 100;

class Reader {
  private at = 0;
  private readonly tokens: readonly Token[];
  /** What was given a name, and of how many parts it is made. */
  private readonly names = new Map<string, { part: Formula | Reference; size: number }>();
  private size = 0;
  private depth = 0;

  constructor(script: string) {
    this.tokens = tokensOf(script);
  }

  private get isAtEnd(): boolean {
    return this.at >= this.tokens.length;
  }

  private isNext(...words: string[]): boolean {
    return words.every((word, i) => {
      const token = this.tokens[this.at + i];
      return token && 'text' in token && token.text === word;
    });
  }

  /** Goes on if the next tokens are these words and signs. */
  private take(...words: string[]): boolean {
    const isNext = this.isNext(...words);
    if (isNext) this.at += words.length;
    return isNext;
  }

  private expect(...words: string[]): void {
    if (!this.take(...words)) throw new NotUnderstood();
  }

  private name(): string {
    const token = this.tokens[this.at++];
    if (token?.kind !== 'name') throw new NotUnderstood();
    return token.text;
  }

  /** The whole script: one call with values that are written out. */
  call(): { name: string; values: Value[] } {
    const name = this.name();
    this.expect('(');
    const values = this.values(')');
    while (this.take(';'));
    if (!this.isAtEnd) throw new NotUnderstood();
    return { name, values };
  }

  /** The whole script. Its last formula counts. */
  formula(): Formula {
    let result: Formula | undefined;
    while (!this.isAtEnd) {
      if (this.take(';')) continue;
      if (this.take('event', '.', 'value', '=')) result = this.sum();
      else if (this.take('AFSimple_Calculate', '(')) result = this.simple();
      else {
        this.expect('var');
        const name = this.name();
        this.expect('=');
        const before = this.size;
        const part = this.named();
        this.names.set(name, { part, size: this.size - before });
      }
    }
    if (result === undefined) throw new NotUnderstood();
    return result;
  }

  private simple(): Formula {
    const kind = this.value();
    this.expect(',');
    const call = typeof kind === 'string' && Object.hasOwn(SIMPLE, kind) ? SIMPLE[kind] : undefined;
    if (!call) throw new NotUnderstood();
    let of: Value[];
    if (this.take('new', 'Array', '(') || this.take('Array', '(')) of = this.values(')');
    else if (this.take('[')) of = this.values(']');
    else of = String(this.value()).split(/, ?/);
    this.expect(')');
    return { call, of: of.map((name) => ({ field: String(name) })) };
  }

  /** What is written out. */
  private value(): Value {
    const sign = this.take('-') ? -1 : 1;
    const token = this.tokens[this.at++];
    if (token?.kind === 'number') return sign * token.value;
    if (sign < 0) throw new NotUnderstood();
    if (token?.kind === 'text') return token.value;
    if (token?.text !== 'true' && token?.text !== 'false') throw new NotUnderstood();
    return token.text === 'true';
  }

  private values(end: ')' | ']'): Value[] {
    const values: Value[] = [];
    if (this.take(end)) return values;
    do values.push(this.value());
    while (this.take(','));
    this.expect(end);
    return values;
  }

  private sum(): Formula {
    return this.chain(['+', '-'], () => this.chain(['*', '/', '%'], () => this.signed()));
  }

  private chain(calls: readonly FormulaCall[], next: () => Formula): Formula {
    let left = next();
    for (;;) {
      const call = calls.find((sign) => this.take(sign));
      if (!call) return left;
      left = { call, of: [left, next()] };
    }
  }

  private signed(): Formula {
    if (++this.depth > DEEPEST) throw new NotUnderstood();
    const part: Formula = this.take('-') ? { call: '-', of: [0, this.signed()] } : this.take('+') ? { call: 'number', of: [this.signed()] } : this.operand();
    this.depth--;
    return part;
  }

  private operand(): Formula {
    let part = this.single();
    if (part instanceof Reference) {
      if (!this.take('.', 'valueAsString')) this.expect('.', 'value');
      part = { field: part.name };
    }
    while (this.take('.', 'toFixed', '(')) {
      part = { call: 'fixed', of: [part, this.sum()] };
      this.expect(')');
    }
    return part;
  }

  /** What gets a name of its own: a field, or a formula. */
  private named(): Formula | Reference {
    const from = this.at;
    const part = this.single();
    if (part instanceof Reference && !this.isNext('.')) return part;
    this.at = from;
    return this.sum();
  }

  private count(parts: number): void {
    if ((this.size += parts) > MOST_PARTS) throw new NotUnderstood();
  }

  private single(): Formula | Reference {
    this.count(1);
    if (this.take('(')) {
      const inner = this.sum();
      this.expect(')');
      return inner;
    }
    if (this.take('this', '.', 'getField', '(') || this.take('getField', '(')) {
      const name = String(this.value());
      this.expect(')');
      return new Reference(name);
    }
    const token = this.tokens[this.at++];
    if (token?.kind === 'number' || token?.kind === 'text') return token.value;
    if (token?.kind !== 'name') throw new NotUnderstood();
    const known = this.names.get(token.text);
    if (known) {
      this.count(known.size);
      return known.part;
    }
    const name = this.take('.') ? `${token.text}.${this.name()}` : token.text;
    const [call, least, most] = (Object.hasOwn(FUNCTIONS, name) ? FUNCTIONS[name] : undefined) ?? [];
    this.expect('(');
    const of = [this.sum()];
    while (this.take(',')) of.push(this.sum());
    this.expect(')');
    if (!call || of.length < least! || of.length > most!) throw new NotUnderstood();
    return { call, of };
  }
}

function understand<T>(script: string, read: (reader: Reader) => T): T | undefined {
  try {
    return read(new Reader(script));
  } catch (error) {
    if (error instanceof NotUnderstood) return undefined;
    throw error;
  }
}

/** How a script works out the answer to its field. Undefined if it does anything else. */
export const readFormula = (script: string): Formula | undefined => understand(script, (reader) => reader.formula());

const GROUPS: readonly [group: string, point: NumberFormat['point']][] = [[',', '.'], ['', '.'], ['.', ','], ['', ','], ["'", '.']];
const DATES = ['m/d', 'm/d/yy', 'mm/dd/yy', 'mm/yy', 'd-mmm', 'd-mmm-yy', 'dd-mmm-yy', 'yy-mm-dd', 'mmm-yy', 'mmmm-yy', 'mmm d, yyyy', 'mmmm d, yyyy', 'm/d/yy h:MM tt', 'm/d/yy HH:MM'];
const TIMES = ['HH:MM', 'h:MM tt', 'HH:MM:ss', 'h:MM:ss tt'];
const DIGITS = [['99999'], ['99999-9999'], ['(999) 999-9999', '999-9999'], ['999-99-9999']];
const MOST_DECIMALS = 20;

/** How a script writes the answer to its field. Undefined if it does anything else. */
export function readFormat(script: string): AnswerFormat | undefined {
  const { name, values = [] } = understand(script, (reader) => reader.call()) ?? {};
  const [first, second, third, , currency, isCurrencyFirst] = values;
  const date = (pattern: unknown): AnswerFormat | undefined => (typeof pattern === 'string' ? { kind: 'date', pattern } : undefined);
  switch (name) {
    case 'AFNumber_Format':
    case 'AFPercent_Format': {
      const [group, point] = GROUPS[Number(second)] ?? [];
      if (group === undefined || !point || typeof first !== 'number' || !Number.isInteger(first) || first < 0 || first > MOST_DECIMALS) return undefined;
      const numbers = { kind: 'number', decimals: first, group, point } as const;
      if (name === 'AFPercent_Format') return { ...numbers, currency: '', isCurrencyFirst: false, isPercent: true };
      if (typeof currency !== 'string' || isCurrencyFirst === undefined) return undefined;
      return { ...numbers, currency, isCurrencyFirst: Boolean(isCurrencyFirst), ...((third === 1 || third === 3) && { isRed: true }), ...((third === 2 || third === 3) && { hasParentheses: true }), ...(third === 1 && { hidesMinus: true }) };
    }
    case 'AFDate_Format':
      return date(DATES[Number(first)]);
    case 'AFTime_Format':
      return date(TIMES[Number(first)]);
    case 'AFDate_FormatEx':
    case 'AFTime_FormatEx':
      return date(first);
    case 'AFSpecial_Format': {
      const masks = DIGITS[Number(first)];
      return masks && { kind: 'digits', masks };
    }
    default:
      return undefined;
  }
}
