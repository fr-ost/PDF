/** Works out answers from others. */
import { readNumber, roundedDigits } from './formats';
import type { Calculation, FieldValue, Formula, FormField, FormulaCall } from './model';

/** What a part of a formula comes to. `number`: it has been counted, or it is an answer that can be counted with. */
interface Value {
  text: string;
  number?: number;
}

/** As many decimals as other apps keep. */
const PLAIN = new Intl.NumberFormat('en-US', { useGrouping: false, maximumFractionDigits: 6, signDisplay: 'negative' });
const counted = (number: number): Value => ({ number, text: Number.isFinite(number) ? PLAIN.format(number) : '' });

const amountOf = ({ text, number }: Value): number => number ?? readNumber(text) ?? (text.trim() ? NaN : 0);
/** What is not a number counts as nothing in the functions of forms. */
const amountOrZero = (value: Value): number => amountOf(value) || 0;
const sumOf = (numbers: readonly number[]): number => numbers.reduce((sum, number) => sum + number, 0);

const ALL: Partial<Record<FormulaCall, (numbers: number[]) => number>> = {
  sum: sumOf,
  product: (numbers) => numbers.reduce((product, number) => product * number, 1),
  average: (numbers) => sumOf(numbers) / (numbers.length || 1),
  min: (numbers) => numbers.reduce((least, number) => Math.min(least, number), numbers[0] ?? 0),
  max: (numbers) => numbers.reduce((most, number) => Math.max(most, number), numbers[0] ?? 0),
  number: ([number = 0]) => number,
};
const SOME: Partial<Record<FormulaCall, (a: number, b: number) => number>> = {
  '-': (a, b) => a - b, '*': (a, b) => a * b, '/': (a, b) => a / b, '%': (a, b) => a % b,
  abs: Math.abs, round: Math.round, floor: Math.floor, ceil: Math.ceil,
};

function evaluate(formula: Formula, answerTo: (field: string) => FieldValue): Value {
  if (typeof formula === 'number') return counted(formula);
  if (typeof formula === 'string') return { text: formula };
  if ('field' in formula) {
    const answer = answerTo(formula.field);
    const text = answer.length === 1 ? answer[0]! : '';
    return { text, number: readNumber(text) };
  }
  const { call } = formula;
  const values = formula.of.map((part) => evaluate(part, answerTo));
  const [a = { text: '' }, b = { text: '' }] = values;
  if (call === '+') {
    if (a.number !== undefined && b.number !== undefined) return counted(a.number + b.number);
    // An answer that is still missing changes nothing.
    if (!a.text && a.number === undefined) return b;
    if (!b.text && b.number === undefined) return a;
    return { text: a.text + b.text };
  }
  if (call === 'fixed') {
    const number = amountOf(a);
    const text = Number.isFinite(number) ? `${number < 0 ? '-' : ''}${roundedDigits(number, Math.min(20, Math.max(0, Math.trunc(amountOrZero(b)))))}` : '';
    return { text, number };
  }
  return counted(ALL[call]?.(values.map(amountOrZero)) ?? SOME[call]!(amountOf(a), amountOf(b)));
}

/** The answer that a formula gives. Empty if it cannot be worked out. */
export function resultOf(formula: Formula, answerTo: (field: string) => FieldValue): FieldValue {
  const { text } = evaluate(formula, answerTo);
  return text ? [text] : [];
}

/**
 * What follows from a new answer: every answer that is worked out from it,
 * directly or through others. `calculations` are in an order in which
 * everything is known when it is needed.
 */
export function consequences(calculations: readonly Calculation[], changed: string, answerTo: (field: FormField) => FieldValue): { field: FormField; value: FieldValue }[] {
  const next = new Map<string, FieldValue>();
  const isNew = (name: string): boolean => name === changed || next.has(name);
  return calculations.flatMap(({ field, formula, inputs }) => {
    if (!inputs.some(({ name }) => isNew(name))) return [];
    const known = new Map(inputs.map((input) => [input.name, next.get(input.name) ?? answerTo(input)]));
    const value = resultOf(formula, (name) => known.get(name) ?? []);
    next.set(field.name, value);
    return [{ field, value }];
  });
}
