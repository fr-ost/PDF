/** Working out answers from others: what comes of a formula, and what follows when an answer changes. */
import { describe, expect, it } from 'vitest';
import { consequences, resultOf } from '@/pdf/forms/formula';
import type { Answers, Calculation, Formula, FormField } from '@/pdf/forms/model';
import { readFormula } from '@/pdf/forms/scripts';

/** What a script comes to when these answers were given. */
const run = (script: string, answers: Answers = {}): string | undefined => resultOf(readFormula(script)!, (name) => answers[name] ?? [])[0];
const simple = (call: string, ...names: string[]): string => `AFSimple_Calculate("${call}", new Array(${names.map((name) => `"${name}"`).join()}))`;

describe('a formula', () => {
  const answers: Answers = { a: ['2'], b: ['3.5'], none: [], word: ['abc'], money: ['1,234.50'], off: [], on: ['7'], tenth: ['0.1'], fifth: ['0.2'], zero: ['0'], list: ['1', '2'], first: ['Ada'], last: ['Lovelace'] };

  it('has the functions of forms', () => {
    expect(['SUM', 'PRD', 'AVG', 'MIN', 'MAX'].map((call) => run(simple(call, 'a', 'b', 'money'), answers))).toEqual(['1240', '8641.5', '413.333333', '2', '1234.5']);
    // Empty fields count as zero, as in other apps.
    expect(['SUM', 'PRD', 'AVG', 'MIN', 'MAX'].map((call) => run(simple(call, 'a', 'none', 'word'), answers))).toEqual(['2', '0', '0.666667', '0', '2']);
    expect(['SUM', 'PRD', 'AVG', 'MIN', 'MAX'].map((call) => run(simple(call), answers))).toEqual(['0', '1', '0', '0', '0']);
    expect(run(simple('SUM', 'list', 'on'), answers)).toBe('7');
  });

  it('leaves no traces of how computers count', () => {
    expect(run(simple('SUM', 'tenth', 'fifth'), answers)).toBe('0.3');
    expect(run('event.value = getField("tenth").value * 3', answers)).toBe('0.3');
    expect(run('event.value = 0.000001', answers)).toBe('0.000001');
    expect(run('event.value = 0.0000001', answers)).toBe('0');
    expect(run('event.value = -0.0000001', answers)).toBe('0');
    expect(run('event.value = 123456789012 * 1000000', answers)).toBe('123456789012000000');
    expect(run('event.value = 123456789012 * 1000000000000', answers)).toBe('123456789012000000000000');
  });

  it('can count', () => {
    expect(run('event.value = 1 + 2 * 3 - 4 / 8', answers)).toBe('6.5');
    expect(run('event.value = -getField("a").value + 10 % 4', answers)).toBe('0');
    expect(run('event.value = AFMakeNumber(getField("money").value) * getField("a").value / 100', answers)).toBe('24.69');
    expect(run('event.value = Math.round(getField("b").value) + Math.floor(1.9) + Math.ceil(1.1) + Math.abs(-1) + Math.min(5, 4) + Math.max(1, 2, 3)', answers)).toBe('15');
    expect(run('event.value = (1.005).toFixed(2)', answers)).toBe('1.01');
    expect(run('event.value = getField("none").value + getField("a").value + getField("b").value', answers)).toBe('5.5');
  });

  it('has no answer when there is none', () => {
    expect(run('event.value = getField("a").value / getField("zero").value', answers)).toBeUndefined();
    expect(run('event.value = getField("word").value * 2', answers)).toBeUndefined();
    expect(run('event.value = getField("none").value', answers)).toBeUndefined();
  });

  it('can repeat an answer or put several together', () => {
    expect(run('event.value = getField("word").value', answers)).toBe('abc');
    expect(run('event.value = getField("money").value', answers)).toBe('1,234.50');
    expect(run('event.value = getField("first").value + " " + getField("last").value', answers)).toBe('Ada Lovelace');
    expect(run('event.value = getField("first").value + 1 + 2', answers)).toBe('Ada12');
  });
});

describe('when an answer changes', () => {
  const field = (name: string): FormField => ({ name, label: name, kind: 'text', value: [], pages: [0], isReadOnly: false, isRequired: false });
  const calculation = (name: string, script: string, ...inputs: string[]): Calculation => ({ field: field(name), formula: readFormula(script) as Formula, inputs: inputs.map(field) });
  const calculations = [
    calculation('line', 'event.value = getField("count").value * getField("price").value', 'count', 'price'),
    calculation('sum', simple('SUM', 'line', 'other'), 'line', 'other'),
    calculation('tax', 'event.value = getField("sum").value / 4', 'sum'),
    calculation('note', 'event.value = getField("name").value', 'name'),
  ];
  const after = (changed: string, answers: Answers): Answers =>
    Object.fromEntries(consequences(calculations, changed, ({ name }) => answers[name] ?? []).map(({ field: { name }, value }) => [name, value]));

  it('everything that depends on it follows', () => {
    expect(after('count', { count: ['2'], price: ['3'], other: ['4'], name: ['Ada'] })).toEqual({ line: ['6'], sum: ['10'], tax: ['2.5'] });
    expect(after('other', { count: ['2'], price: ['3'], line: ['6'], other: ['4'] })).toEqual({ sum: ['10'], tax: ['2.5'] });
  });

  it('nothing else does, even if it says something else than it should', () => {
    expect(after('name', { name: ['Ada'], sum: ['500'] })).toEqual({ note: ['Ada'] });
    expect(after('unknown', { sum: ['500'] })).toEqual({});
  });
});
