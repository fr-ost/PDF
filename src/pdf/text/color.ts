/**
 * Colour spaces, reduced to what the editor needs: the colour a user sees for
 * some text. Files keep their original colour operators; this is only for
 * showing the text while it is edited and for the colour button.
 */
import { PDFArray, PDFDict, PDFHexString, PDFStream, PDFString, type PDFObject } from '@cantoo/pdf-lib';
import { asName, asNumber, getArray, getNumber, getNumbers, lookup, streamBytes } from './pdfObjects';

export type Rgb = readonly [number, number, number];

export interface ColorSpace {
  readonly components: number;
  /** Colour in effect right after the space is selected. */
  readonly initial: readonly number[];
  readonly isPattern?: boolean;
  /** Red, green and blue from 0 to 255. */
  rgb(components: readonly number[]): Rgb;
}

const unit = (value: number | undefined): number => Math.min(1, Math.max(0, value ?? 0));

const GRAY: ColorSpace = {
  components: 1,
  initial: [0],
  rgb: ([g]) => [unit(g) * 255, unit(g) * 255, unit(g) * 255],
};

const RGB: ColorSpace = {
  components: 3,
  initial: [0, 0, 0],
  rgb: ([r, g, b]) => [unit(r) * 255, unit(g) * 255, unit(b) * 255],
};

/** The same approximation PDF.js draws with, so that text does not change colour while it is edited. */
const CMYK: ColorSpace = {
  components: 4,
  initial: [0, 0, 0, 1],
  rgb: (values) => {
    const [c, m, y, k] = [unit(values[0]), unit(values[1]), unit(values[2]), unit(values[3])];
    return [
      255 +
        c * (-4.387332384609988 * c + 54.48615194189176 * m + 18.82290502165302 * y + 212.25662451639585 * k - 285.2331026137004) +
        m * (1.7149763477362134 * m - 5.6096736904047315 * y - 17.873870861415444 * k - 5.497006427196366) +
        y * (-2.5217340131683033 * y - 21.248923337353073 * k + 17.5119270841813) +
        k * (-21.86122147463605 * k - 189.48180835922747),
      255 +
        c * (8.841041422036149 * c + 60.118027045597366 * m + 6.871425592049007 * y + 31.159100130055922 * k - 79.2970844816548) +
        m * (-15.310361306967817 * m + 17.575251261109482 * y + 131.35250912493976 * k - 190.9453302588951) +
        y * (4.444339102852739 * y + 9.8632861493405 * k - 24.86741582555878) +
        k * (-20.737325471181034 * k - 187.80453709719578),
      255 +
        c * (0.8842522430003296 * c + 8.078677503112928 * m + 30.89978309703729 * y - 0.23883238689178934 * k - 14.183576799673286) +
        m * (10.49593273432072 * m + 63.02378494754052 * y + 50.606957656360734 * k - 112.23884253719248) +
        y * (0.03296041114873217 * y + 115.60384449646641 * k - 193.58209356861505) +
        k * (-22.33816807309886 * k - 180.12613974708367),
    ];
  },
};

const PATTERN: ColorSpace = { components: 0, initial: [], isPattern: true, rgb: () => [0, 0, 0] };

const byComponents = (n: number | undefined): ColorSpace => (n === 1 ? GRAY : n === 4 ? CMYK : RGB);

const DEVICE: Record<string, ColorSpace> = {
  DeviceGray: GRAY, G: GRAY, CalGray: GRAY,
  DeviceRGB: RGB, RGB, CalRGB: RGB,
  DeviceCMYK: CMYK, CMYK, CalCMYK: CMYK,
  Pattern: PATTERN,
};

/** Reads a colour space given by name or by array. Damaged ones read as gray. */
export function colorSpace(object: PDFObject | undefined, resources: PDFDict | undefined, depth = 0): ColorSpace {
  if (depth > 6) return GRAY;
  const known = asName(object);
  if (known !== undefined) {
    const named = lookup(resources, 'ColorSpace');
    const custom = named instanceof PDFDict && !(known in DEVICE) ? lookup(named, known) : undefined;
    return DEVICE[known] ?? (custom ? colorSpace(custom, resources, depth + 1) : GRAY);
  }
  if (!(object instanceof PDFArray) || object.size() === 0) return GRAY;
  const family = asName(object.lookup(0)) ?? '';
  const item = (i: number): PDFObject | undefined => (i < object.size() ? object.lookup(i) : undefined);
  const nested = (i: number): ColorSpace => colorSpace(item(i), resources, depth + 1);

  if (family === 'ICCBased') {
    const profile = item(1);
    return byComponents(profile instanceof PDFStream ? getNumber(profile.dict, 'N') : undefined);
  }
  if (family === 'Separation' || family === 'DeviceN') {
    const names = item(1);
    const count = names instanceof PDFArray ? names.size() : 1;
    const base = nested(2);
    const tint = pdfFunction(item(3));
    return {
      components: count,
      initial: new Array<number>(count).fill(1),
      rgb: (values) => {
        const converted = tint?.(values);
        if (converted) return base.rgb(converted);
        const ink = 255 * (1 - unit(values[0])); // unknown ink: show it as gray
        return [ink, ink, ink];
      },
    };
  }
  if (family === 'Indexed' || family === 'I') {
    const base = nested(1);
    const table = item(3);
    const bytes = table instanceof PDFStream ? streamBytes(table) : table instanceof PDFString || table instanceof PDFHexString ? table.asBytes() : undefined;
    return {
      components: 1,
      initial: [0],
      rgb: ([index]) => {
        const at = Math.max(0, Math.round(index ?? 0)) * base.components;
        return base.rgb(Array.from({ length: base.components }, (_, i) => (bytes?.[at + i] ?? 0) / 255));
      },
    };
  }
  if (family === 'Lab') {
    const dict = item(1);
    return lab(dict instanceof PDFDict ? (getNumbers(dict, 'WhitePoint', 3) ?? undefined) : undefined);
  }
  if (family === 'Pattern') return PATTERN;
  return DEVICE[family] ?? GRAY;
}

function lab(whitePoint: number[] | undefined): ColorSpace {
  const [xw, yw, zw] = whitePoint ?? [0.9505, 1, 1.089];
  const curve = (t: number): number => (t >= 6 / 29 ? t ** 3 : (108 / 841) * (t - 4 / 29));
  const gamma = (v: number): number => 255 * (v <= 0.0031308 ? 12.92 * Math.max(0, v) : 1.055 * Math.min(1, v) ** (1 / 2.4) - 0.055);
  return {
    components: 3,
    initial: [0, 0, 0],
    rgb: ([l = 0, a = 0, b = 0]) => {
      const m = (Math.min(100, Math.max(0, l)) + 16) / 116;
      const x = xw! * curve(m + a / 500);
      const y = yw! * curve(m);
      const z = zw! * curve(m - b / 200);
      return [
        gamma(3.2406 * x - 1.5372 * y - 0.4986 * z),
        gamma(-0.9689 * x + 1.8758 * y + 0.0415 * z),
        gamma(0.0557 * x - 0.204 * y + 1.057 * z),
      ];
    },
  };
}

export const DEVICE_SPACES = { gray: GRAY, rgb: RGB, cmyk: CMYK } as const;

export function toHex(rgb: Rgb): string {
  return `#${rgb.map((v) => Math.min(255, Math.max(0, Math.round(v))).toString(16).padStart(2, '0')).join('')}`;
}

// --- Functions ---------------------------------------------------------------------

type PdfFunction = (inputs: readonly number[]) => number[];

const clampTo = (value: number, low: number, high: number): number => Math.min(Math.max(value, low), high);
const interpolate = (x: number, x0: number, x1: number, y0: number, y1: number): number => (x1 === x0 ? y0 : y0 + ((x - x0) * (y1 - y0)) / (x1 - x0));

function numbers(dict: PDFDict, key: string): number[] | undefined {
  const array = getArray(dict, key);
  return array && Array.from({ length: array.size() }, (_, i) => asNumber(array.lookup(i)) ?? 0);
}

/** A tint function, or undefined when it cannot be read. */
export function pdfFunction(object: PDFObject | undefined, depth = 0): PdfFunction | undefined {
  if (object instanceof PDFArray) {
    const parts = Array.from({ length: object.size() }, (_, i) => pdfFunction(object.lookup(i), depth + 1));
    return parts.every((part) => part) ? (inputs) => parts.map((part) => part!(inputs)[0] ?? 0) : undefined;
  }
  const dict = object instanceof PDFStream ? object.dict : object;
  if (!(dict instanceof PDFDict) || depth > 6) return undefined;
  const domain = numbers(dict, 'Domain') ?? [0, 1];
  const range = numbers(dict, 'Range');
  const evaluate = readFunction(getNumber(dict, 'FunctionType'), dict, object, domain, range, depth);
  if (!evaluate) return undefined;
  return (inputs) => {
    const outputs = evaluate(inputs.map((x, i) => clampTo(x, domain[i * 2] ?? 0, domain[i * 2 + 1] ?? 1)));
    return range ? outputs.slice(0, range.length / 2).map((y, i) => clampTo(y, range[i * 2]!, range[i * 2 + 1]!)) : outputs;
  };
}

function readFunction(type: number | undefined, dict: PDFDict, object: PDFObject | undefined, domain: number[], range: number[] | undefined, depth: number): PdfFunction | undefined {
  if (type === 2) {
    const c0 = numbers(dict, 'C0') ?? [0];
    const c1 = numbers(dict, 'C1') ?? [1];
    const n = getNumber(dict, 'N') ?? 1;
    return ([x = 0]) => c0.map((c, i) => c + x ** n * ((c1[i] ?? 0) - c));
  }
  if (type === 3) {
    const list = getArray(dict, 'Functions');
    const parts = list ? Array.from({ length: list.size() }, (_, i) => pdfFunction(list.lookup(i), depth + 1)) : [];
    const bounds = numbers(dict, 'Bounds') ?? [];
    const encode = numbers(dict, 'Encode') ?? [];
    if (parts.length === 0 || parts.some((part) => !part)) return undefined;
    return ([x = 0]) => {
      let k = bounds.findIndex((bound) => x < bound);
      if (k < 0) k = parts.length - 1;
      const low = k === 0 ? domain[0]! : bounds[k - 1]!;
      const high = k === parts.length - 1 ? domain[1]! : bounds[k]!;
      return parts[k]!([interpolate(x, low, high, encode[k * 2] ?? 0, encode[k * 2 + 1] ?? 1)]);
    };
  }
  const bytes = object instanceof PDFStream ? streamBytes(object) : undefined;
  if (type === 4 && bytes) return calculator(new TextDecoder('latin1').decode(bytes));
  if (type === 0 && bytes && range) return sampled(dict, bytes, domain, range);
  return undefined;
}

/** Table lookup with linear interpolation between the samples of every input. */
function sampled(dict: PDFDict, bytes: Uint8Array, domain: number[], range: number[]): PdfFunction | undefined {
  const size = numbers(dict, 'Size');
  const bits = getNumber(dict, 'BitsPerSample') ?? 8;
  if (!size || size.length === 0 || size.length > 6) return undefined;
  const outputs = range.length / 2;
  const encode = numbers(dict, 'Encode') ?? size.flatMap((n) => [0, n - 1]);
  const decode = numbers(dict, 'Decode') ?? range;
  const sample = (index: number): number => {
    let value = 0;
    for (let bit = index * bits, left = bits; left > 0; left--, bit++) value = value * 2 + (((bytes[bit >> 3] ?? 0) >> (7 - (bit & 7))) & 1);
    return value / (2 ** bits - 1);
  };
  return (inputs) => {
    const positions = size.map((n, i) => clampTo(interpolate(inputs[i] ?? 0, domain[i * 2]!, domain[i * 2 + 1]!, encode[i * 2]!, encode[i * 2 + 1]!), 0, n - 1));
    const result = new Array<number>(outputs).fill(0);
    for (let corner = 0; corner < 1 << size.length; corner++) {
      let weight = 1;
      let index = 0;
      let stride = 1;
      size.forEach((n, i) => {
        const base = Math.min(Math.floor(positions[i]!), Math.max(0, n - 2));
        const fraction = positions[i]! - base;
        const upper = (corner >> i) & 1;
        weight *= upper ? fraction : 1 - fraction;
        index += Math.min(base + upper, n - 1) * stride;
        stride *= n;
      });
      if (weight > 0) for (let k = 0; k < outputs; k++) result[k]! += weight * sample(index * outputs + k);
    }
    return result.map((v, k) => interpolate(v, 0, 1, decode[k * 2]!, decode[k * 2 + 1]!));
  };
}

type Program = (number | string | Program)[];

/** PostScript calculator functions. */
function calculator(source: string): PdfFunction | undefined {
  const tokens = source.match(/[{}]|[^\s{}]+/g) ?? [];
  let position = 0;
  const parse = (): Program => {
    const program: Program = [];
    while (position < tokens.length) {
      const token = tokens[position++]!;
      if (token === '}') return program;
      program.push(token === '{' ? parse() : /^[-+.\d]/.test(token) ? Number.parseFloat(token) || 0 : token);
    }
    return program;
  };
  if (tokens[position++] !== '{') return undefined;
  const program = parse();
  return (inputs) => {
    const stack: number[] = [...inputs];
    let steps = 0;
    const pop = (): number => stack.pop() ?? 0;
    const run = (code: Program): void => {
      for (let i = 0; i < code.length && steps++ < 10_000; i++) {
        const item = code[i]!;
        if (typeof item === 'number') stack.push(item);
        else if (Array.isArray(item)) {
          const next = code[i + 1];
          if (next === 'if') {
            i++;
            if (pop()) run(item);
          } else if (Array.isArray(next) && code[i + 2] === 'ifelse') {
            i += 2;
            run(pop() ? item : next);
          }
        } else calculate(item, stack, pop);
      }
    };
    run(program);
    return stack;
  };
}

const RADIANS = Math.PI / 180;

const BINARY: Record<string, (a: number, b: number) => number> = {
  add: (a, b) => a + b, sub: (a, b) => a - b, mul: (a, b) => a * b, div: (a, b) => (b ? a / b : 0),
  idiv: (a, b) => (b ? Math.trunc(a / b) : 0), mod: (a, b) => (b ? a % b : 0), exp: (a, b) => a ** b,
  atan: (a, b) => ((Math.atan2(a, b) / RADIANS) + 360) % 360,
  eq: (a, b) => +(a === b), ne: (a, b) => +(a !== b), gt: (a, b) => +(a > b), ge: (a, b) => +(a >= b), lt: (a, b) => +(a < b), le: (a, b) => +(a <= b),
  and: (a, b) => a & b, or: (a, b) => a | b, xor: (a, b) => a ^ b, bitshift: (a, b) => (b > 0 ? a << b : a >> -b),
};

const UNARY: Record<string, (a: number) => number> = {
  abs: Math.abs, neg: (a) => -a, ceiling: Math.ceil, floor: Math.floor, round: Math.round, truncate: Math.trunc, cvi: Math.trunc, cvr: (a) => a,
  sqrt: (a) => Math.sqrt(Math.max(0, a)), sin: (a) => Math.sin(a * RADIANS), cos: (a) => Math.cos(a * RADIANS),
  ln: (a) => Math.log(Math.max(a, 1e-300)), log: (a) => Math.log10(Math.max(a, 1e-300)), not: (a) => +!a,
};

function calculate(op: string, stack: number[], pop: () => number): void {
  if (Object.hasOwn(BINARY, op)) {
    const b = pop();
    stack.push(BINARY[op]!(pop(), b));
  } else if (Object.hasOwn(UNARY, op)) stack.push(UNARY[op]!(pop()));
  else if (op === 'true') stack.push(1);
  else if (op === 'false') stack.push(0);
  else if (op === 'pop') pop();
  else if (op === 'exch') {
    const b = pop();
    const a = pop();
    stack.push(b, a);
  } else if (op === 'dup') stack.push(stack.at(-1) ?? 0);
  else if (op === 'copy') {
    const n = clampTo(pop(), 0, stack.length);
    if (n > 0 && n <= 100) stack.push(...stack.slice(-n));
  } else if (op === 'index') stack.push(stack.at(-1 - pop()) ?? 0);
  else if (op === 'roll') {
    const j = pop();
    const n = clampTo(pop(), 0, stack.length);
    if (n > 0) {
      const part = stack.splice(-n);
      const shift = ((j % n) + n) % n;
      stack.push(...part.slice(n - shift), ...part.slice(0, n - shift));
    }
  }
}
