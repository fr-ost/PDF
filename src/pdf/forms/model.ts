/**
 * Form fields as the page and the engine see them. Plain data without any PDF
 * library, so both sides can use it.
 */
export type FieldKind = 'text' | 'check' | 'radio' | 'choice';

/** The text that was written, the names of the chosen options, or the state of a box to tick. Empty for no answer. */
export type FieldValue = readonly string[];

/** New answers by the names of their fields. */
export type Answers = Readonly<Record<string, FieldValue>>;

export interface FieldOption {
  /** What the form stores. */
  value: string;
  /** What people read. */
  label: string;
}

/** How a form writes an answer. What it stores is what someone has typed. */
export type AnswerFormat = NumberFormat | { kind: 'date'; pattern: string } | { kind: 'digits'; /** 9 stands for a digit. */ masks: string[] };

export interface NumberFormat {
  kind: 'number';
  decimals: number;
  /** Between groups of three digits. */
  group: string;
  /** Before the decimals. */
  point: '.' | ',';
  currency: string;
  isCurrencyFirst: boolean;
  /** 0.25 is written as 25%. */
  isPercent?: boolean;
  /** Below zero. */
  isRed?: boolean;
  hasParentheses?: boolean;
  hidesMinus?: boolean;
}

/** How an answer is worked out from others: a number, a text, the answer to a field, or what comes of several of these. */
export type Formula = number | string | { field: string } | { call: FormulaCall; of: Formula[] };
export type FormulaCall = '+' | '-' | '*' | '/' | '%' | 'number' | 'abs' | 'round' | 'floor' | 'ceil' | 'fixed' | 'min' | 'max' | 'sum' | 'product' | 'average';

export interface FormField {
  /** The full name. Fields with the same name share their answer. */
  name: string;
  /** What the form calls it for people, or the last part of its name. */
  label: string;
  kind: FieldKind;
  value: FieldValue;
  /** All pages that show it. */
  pages: number[];
  isReadOnly: boolean;
  isRequired: boolean;
  /** The answer is worked out from others, so nobody has to give it. */
  isCalculated?: boolean;
  /** Other apps work out the answer with a script that is not understood here. */
  isScripted?: boolean;
  /** Text: how the answer is shown, which is not how it is stored. */
  format?: AnswerFormat;
  /** Text: it can have several lines. */
  isMultiline?: boolean;
  isPassword?: boolean;
  maxLength?: number;
  /** Text: every letter has a cell of its own, as many as `maxLength`. */
  isComb?: boolean;
  /** Choices. */
  options?: FieldOption[];
  /** Choices: shows them below each other instead of one in a line. */
  isList?: boolean;
  /** Choices: more than one can be chosen. */
  isMultiple?: boolean;
  /** Choices: something else can be written instead. */
  isEditable?: boolean;
  /** Boxes to tick: one of them stays chosen. */
  isSticky?: boolean;
}

/** A field whose answer is worked out from others. */
export interface Calculation {
  field: FormField;
  formula: Formula;
  /** The fields that the formula is about. */
  inputs: FormField[];
}

/** A place in a form where someone should sign. */
export interface SignaturePlace {
  page: number;
  /** On the displayed page, in points from its upper left corner. */
  area: { x: number; y: number; w: number; h: number };
  /** Who or what the signature is for, if the form says so. */
  label?: string;
}

/** What is to know about the form of a whole document, and about what else lies on top of its pages. */
export interface DocumentForm {
  /** What is worked out from other answers. */
  calculations: readonly Calculation[];
  /** Where nobody has signed yet, in the order in which people read. */
  signatures: readonly SignaturePlace[];
  hasFields: boolean;
  /** Stamps, drawings and markings of other apps. */
  hasNotes: boolean;
}

/** How answers look. */
export interface FieldLook {
  /** The bundled font that looks most like the one of the field. */
  font: string;
  /** The font of the form itself, if answers can be written with it. */
  own?: string;
  /** In points. 0: as large as fits. */
  size: number;
  color: string;
  align: 'left' | 'center' | 'right';
  /** Undefined where the page shows through. */
  background?: string;
  /** Width of the frame. The text keeps twice this distance from the edge. */
  border: number;
}

/** A place on a page where the answer to a field is shown. */
export interface FieldWidget {
  field: FormField;
  /** In the coordinates of the page: left, bottom, right, top. */
  box: [number, number, number, number];
  /** Where the text runs to, in degrees against the clock. */
  turn: 0 | 90 | 180 | 270;
  /** Boxes to tick: the answer this one stands for. */
  state?: string;
  look: FieldLook;
  /** The page itself does not show the answer, because the form has no drawing of it. */
  isUndrawn?: boolean;
}
