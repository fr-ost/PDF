/** Scripts of forms: the calls that every viewer knows and simple formulas are understood, everything else is left alone. Nothing is ever run. */
import { describe, expect, it } from 'vitest';
import { readFormat, readFormula } from '@/pdf/forms/scripts';

const field = (name: string): { field: string } => ({ field: name });

describe('a formula', () => {
  it('is one of the functions that forms have for it', () => {
    expect(readFormula('AFSimple_Calculate("SUM", new Array ("value1", "value2"));')).toEqual({ call: 'sum', of: [field('value1'), field('value2')] });
    expect(readFormula("AFSimple_Calculate('PRD', ['Text 1', 'b.c'])")).toEqual({ call: 'product', of: [field('Text 1'), field('b.c')] });
    expect(readFormula(' AFSimple_Calculate ("AVG", "a, b,c") ; ')).toEqual({ call: 'average', of: [field('a'), field('b'), field('c')] });
    expect(readFormula('AFSimple_Calculate("MIN", new Array("a"))')).toEqual({ call: 'min', of: [field('a')] });
    expect(readFormula('AFSimple_Calculate("MAX", new Array("a"))')).toEqual({ call: 'max', of: [field('a')] });
    expect(readFormula('AFSimple_Calculate("SUM", new Array())')).toEqual({ call: 'sum', of: [] });
    expect(readFormula('AFSimple_Calculate("STD", new Array("a"))')).toBeUndefined();
  });

  it('is written with the names of fields', () => {
    expect(readFormula('/** BVCALC N\\.CASS-N\\.NON EVCALC **/event.value=AFMakeNumber(getField("N.CASS").value)-AFMakeNumber(getField("N.NON").value)'))
      .toEqual({ call: '-', of: [{ call: 'number', of: [field('N.CASS')] }, { call: 'number', of: [field('N.NON')] }] });
    expect(readFormula('event.value = this.getField("Source").value;')).toEqual(field('Source'));
  });

  it('knows what comes first', () => {
    expect(readFormula('event.value = 1 + 2 * 3 - 4')).toEqual({ call: '-', of: [{ call: '+', of: [1, { call: '*', of: [2, 3] }] }, 4] });
    expect(readFormula('event.value = (1 + .5) / -2')).toEqual({ call: '/', of: [{ call: '+', of: [1, 0.5] }, { call: '-', of: [0, 2] }] });
    expect(readFormula('event.value = 8 / 4 / 2')).toEqual({ call: '/', of: [{ call: '/', of: [8, 4] }, 2] });
  });

  it('can have names for its parts', () => {
    expect(readFormula(`
      // Amount of a line
      var q = this.getField("qty");
      var price = this.getField('price').value
      var amount = q.value * price;
      event.value = Math.round(amount * 100) / 100;
    `)).toEqual({ call: '/', of: [{ call: 'round', of: [{ call: '*', of: [{ call: '*', of: [field('qty'), field('price')] }, 100] }] }, 100] });
  });

  it('can put texts together', () => {
    expect(readFormula('event.value = getField("first").value + " \\"\\u00e9\\x41\\n\\\\" + getField(\'last\').value')).toEqual({ call: '+', of: [{ call: '+', of: [field('first'), ' "éA\n\\'] }, field('last')] });
    expect(readFormula('event.value = (2.5).toFixed(1)')).toEqual({ call: 'fixed', of: [2.5, 1] });
  });

  it.each([
    'event.value = parseInt(this.getField("a").value) > 3 ? 1 : 2',
    'if (event.value) event.value = 1',
    'this.resetForm(["a"]); var f = this.getField("a"); f.value = 123; this.calculateNow();',
    'var f = this.getField("a"); f.value = 1; event.value = 2;',
    'console.println("a"); event.value = 1',
    'event.value = event.value + 1',
    'event.value = unknown',
    'event.value = this.getField("a")',
    'event.value = this.getField(event.target.name).value',
    'event.value = constructor("alert(1)")()',
    'event.value = "a".constructor',
    'event.value = toString(1)',
    'event.value = Math.constructor(1)',
    'event.value = 1 +',
    'event.value = (1',
    'event.value = "open',
    'event.value',
    'throw new Error("no")',
    '',
  ])('is not made of anything else: %s', (script) => {
    expect(readFormula(script)).toBeUndefined();
  });
});

describe('a script that is made to do harm', () => {
  it('cannot keep the reader busy', () => {
    const lines = Array.from({ length: 60 }, (_, i) => `var v${i + 1} = v${i} + v${i};`).join('\n');
    expect(readFormula(`var v0 = 1;\n${lines}\nevent.value = v60`)).toBeUndefined();
    // As many parts as a long form has lines are fine.
    const sum = Array.from({ length: 400 }, (_, i) => `getField("line ${i}").value`).join('+');
    expect(readFormula(`event.value = ${sum}`)).toBeDefined();
  });

  it('cannot go deeper than the reader can follow', () => {
    for (const [open, close] of [['(', ')'], ['-', ''], ['Math.abs(', ')']] as const) {
      expect(readFormula(`event.value = ${open.repeat(50_000)}1${close.repeat(50_000)}`)).toBeUndefined();
      expect(readFormula(`event.value = ${open.repeat(20)}1${close.repeat(20)}`)).toBeDefined();
    }
  });
});

describe('a format', () => {
  it('is for numbers, money and shares', () => {
    expect(readFormat('AFNumber_Format(2, 0, 0, 0, "", true);')).toEqual({ kind: 'number', decimals: 2, group: ',', point: '.', currency: '', isCurrencyFirst: true });
    expect(readFormat('AFNumber_Format(0, 1, 1, 0, "$", true)')).toMatchObject({ decimals: 0, group: '', point: '.', currency: '$', isRed: true, hidesMinus: true });
    expect(readFormat('AFNumber_Format(2,2,2,0," €",false )')).toMatchObject({ group: '.', point: ',', currency: ' €', isCurrencyFirst: false, hasParentheses: true });
    expect(readFormat('AFNumber_Format(1, 3, 3, 0, "\\u20ac", false)')).toMatchObject({ group: '', point: ',', currency: '€', hasParentheses: true, isRed: true });
    expect(readFormat('AFNumber_Format(2, 4, 0, 0, "", false)')).toMatchObject({ group: "'", point: '.' });
    expect(readFormat('AFPercent_Format(1, 0);')).toMatchObject({ kind: 'number', decimals: 1, group: ',', point: '.', isPercent: true });
  });

  it('is for dates and times', () => {
    expect(readFormat('AFDate_FormatEx("dd-mmm-yy");')).toEqual({ kind: 'date', pattern: 'dd-mmm-yy' });
    expect(readFormat('AFDate_Format(1)')).toEqual({ kind: 'date', pattern: 'm/d/yy' });
    expect(readFormat('AFTime_Format(2);')).toEqual({ kind: 'date', pattern: 'HH:MM:ss' });
    expect(readFormat('AFTime_FormatEx("h:MM tt")')).toEqual({ kind: 'date', pattern: 'h:MM tt' });
  });

  it('is for numbers that are not counted with', () => {
    expect(readFormat('AFSpecial_Format(0);')).toEqual({ kind: 'digits', masks: ['99999'] });
    expect(readFormat('AFSpecial_Format(1);')).toEqual({ kind: 'digits', masks: ['99999-9999'] });
    expect(readFormat('AFSpecial_Format(2);')).toEqual({ kind: 'digits', masks: ['(999) 999-9999', '999-9999'] });
    expect(readFormat('AFSpecial_Format(3);')).toEqual({ kind: 'digits', masks: ['999-99-9999'] });
  });

  it.each(['foo();', 'AFNumber_Format(2)', 'AFNumber_Format("a", 0, 0, 0, "", true)', 'AFNumber_Format(2, 9, 0, 0, "", true)', 'AFNumber_Format(400, 0, 0, 0, "", true)', 'AFDate_Format(99)', 'AFDate_FormatEx(5)', 'AFSpecial_Format(7)', 'if (event.value.length > 0) { event.value = "formatted"; }', 'event.value = 1', ''])('is not made of anything else: %s', (script) => {
    expect(readFormat(script)).toBeUndefined();
  });
});
