/**
 * The little expression language behind a derived column.
 *
 * Three things are deliberate.
 *
 * **Nothing here can reach the document.** A formula is given a function that
 * looks a column up by name in one row, and that is the whole of its contact
 * with the outside world. There is no `eval`, no `new Function`, and no way for
 * an expression to name a row other than its own — which is what keeps a derived
 * column something the view computes rather than something the file has to say.
 *
 * **Blank propagates, and text that should be a number does not.** A row with an
 * empty cell in it produces an empty derived cell, quietly, because a table of
 * anything real has gaps in it. A row whose `price` says `ask us` produces an
 * error in that row and nowhere else: the formula is not wrong, that cell is,
 * and a plugin that silently returned zero for it would be inventing data.
 *
 * **Every function is row-scoped.** `sum(a, b)` adds two cells of one row.
 * There is no function that sees a whole column; totals over a column are the
 * summary row's job, and mixing the two would mean a cell whose value depends
 * on which rows the filter is showing.
 */

import { parseDate, parseNumber } from '../csv/types.ts';

/** What an expression evaluates to. `null` is blank — a cell nobody filled in. */
export type FormulaValue = string | number | boolean | null;

/** Anything wrong with a formula, whether it is the text or one row's data. */
export class FormulaError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'FormulaError';
	}
}

/** Looks a column up by name in the row being computed. Throws if there is no such column. */
export type Lookup = (name: string) => FormulaValue;

export interface Formula {
	/** The text the user typed, kept so it can be shown back to them. */
	source: string;
	node: Node;
	/** Every column name the formula mentions, in the order it mentions them. */
	references: string[];
}

// ----------------------------------------------------------------- the tree

type Node =
	| { kind: 'literal'; value: FormulaValue }
	| { kind: 'ref'; name: string }
	| { kind: 'unary'; op: '-' | 'not'; operand: Node }
	| { kind: 'binary'; op: BinaryOp; left: Node; right: Node }
	| { kind: 'call'; name: string; args: Node[] };

type BinaryOp = '+' | '-' | '*' | '/' | '%' | '&' | '=' | '!=' | '<' | '<=' | '>' | '>=' | 'and' | 'or';

// ------------------------------------------------------------------ tokens

type Token =
	| { kind: 'number'; value: number }
	| { kind: 'string'; value: string }
	| { kind: 'name'; value: string }
	| { kind: 'ref'; value: string }
	| { kind: 'punct'; value: string };

/** Longest first, so `<=` is never read as `<` followed by `=`. */
const PUNCTUATION = ['<=', '>=', '!=', '<>', '==', '&&', '||', '(', ')', ',', '+', '-', '*', '/', '%', '&', '<', '>', '='];

function tokenize(source: string): Token[] {
	const tokens: Token[] = [];
	let at = 0;

	while (at < source.length) {
		const char = source[at] ?? '';

		if (/\s/.test(char)) {
			at++;
			continue;
		}

		// A column reference. Brackets rather than a bare word because headers have
		// spaces in them, and `[unit price]` should not need explaining.
		if (char === '[') {
			const end = source.indexOf(']', at + 1);
			if (end < 0) throw new FormulaError('A column reference is missing its closing “]”.');
			tokens.push({ kind: 'ref', value: source.slice(at + 1, end).trim() });
			at = end + 1;
			continue;
		}

		if (char === '"' || char === "'") {
			const { value, next } = readString(source, at, char);
			tokens.push({ kind: 'string', value });
			at = next;
			continue;
		}

		if (/[0-9]/.test(char) || (char === '.' && /[0-9]/.test(source[at + 1] ?? ''))) {
			const match = /^\d*\.?\d+([eE][+-]?\d+)?/.exec(source.slice(at));
			const text = match?.[0] ?? '';
			tokens.push({ kind: 'number', value: Number(text) });
			at += text.length;
			continue;
		}

		if (/[A-Za-z_]/.test(char)) {
			const match = /^[A-Za-z_][A-Za-z0-9_]*/.exec(source.slice(at));
			const text = match?.[0] ?? '';
			tokens.push({ kind: 'name', value: text });
			at += text.length;
			continue;
		}

		const punct = PUNCTUATION.find((candidate) => source.startsWith(candidate, at));
		if (!punct) throw new FormulaError(`I do not know what to do with “${char}”.`);
		tokens.push({ kind: 'punct', value: punct });
		at += punct.length;
	}

	return tokens;
}

/** A quote is closed by the same quote; a doubled one is a quote in the text, as in CSV itself. */
function readString(source: string, start: number, quote: string): { value: string; next: number } {
	let at = start + 1;
	let value = '';
	while (at < source.length) {
		const char = source[at];
		if (char === quote) {
			if (source[at + 1] === quote) {
				value += quote;
				at += 2;
				continue;
			}
			return { value, next: at + 1 };
		}
		value += char;
		at++;
	}
	throw new FormulaError('A piece of text is missing its closing quote.');
}

// ------------------------------------------------------------------ parser

/**
 * Precedence, loosest first: `or`, `and`, `not`, comparison, `&`, `+ -`, `* / %`,
 * unary minus, then a value. The same order a spreadsheet uses, which is the
 * order anybody typing this has in their head.
 */
class Parser {
	private readonly tokens: Token[];
	private at = 0;
	readonly references: string[] = [];

	constructor(tokens: Token[]) {
		this.tokens = tokens;
	}

	parse(): Node {
		const node = this.or();
		const leftover = this.peek();
		if (leftover) throw new FormulaError(`There is something left over after the end of the formula: “${show(leftover)}”.`);
		return node;
	}

	private or(): Node {
		let left = this.and();
		while (this.takeWord('or') || this.takePunct('||')) left = { kind: 'binary', op: 'or', left, right: this.and() };
		return left;
	}

	private and(): Node {
		let left = this.not();
		while (this.takeWord('and') || this.takePunct('&&')) left = { kind: 'binary', op: 'and', left, right: this.not() };
		return left;
	}

	private not(): Node {
		if (this.takeWord('not')) return { kind: 'unary', op: 'not', operand: this.not() };
		return this.comparison();
	}

	private comparison(): Node {
		const left = this.concat();
		const operators: Record<string, BinaryOp> = {
			'=': '=',
			'==': '=',
			'!=': '!=',
			'<>': '!=',
			'<': '<',
			'<=': '<=',
			'>': '>',
			'>=': '>=',
		};
		for (const [punct, op] of Object.entries(operators)) {
			if (this.takePunct(punct)) return { kind: 'binary', op, left, right: this.concat() };
		}
		return left;
	}

	private concat(): Node {
		let left = this.sum();
		while (this.takePunct('&')) left = { kind: 'binary', op: '&', left, right: this.sum() };
		return left;
	}

	private sum(): Node {
		let left = this.product();
		for (;;) {
			if (this.takePunct('+')) left = { kind: 'binary', op: '+', left, right: this.product() };
			else if (this.takePunct('-')) left = { kind: 'binary', op: '-', left, right: this.product() };
			else return left;
		}
	}

	private product(): Node {
		let left = this.unary();
		for (;;) {
			if (this.takePunct('*')) left = { kind: 'binary', op: '*', left, right: this.unary() };
			else if (this.takePunct('/')) left = { kind: 'binary', op: '/', left, right: this.unary() };
			else if (this.takePunct('%')) left = { kind: 'binary', op: '%', left, right: this.unary() };
			else return left;
		}
	}

	private unary(): Node {
		if (this.takePunct('-')) return { kind: 'unary', op: '-', operand: this.unary() };
		if (this.takePunct('+')) return this.unary();
		return this.value();
	}

	private value(): Node {
		const token = this.next();
		if (!token) throw new FormulaError('The formula stops before it says anything.');

		if (token.kind === 'number') return { kind: 'literal', value: token.value };
		if (token.kind === 'string') return { kind: 'literal', value: token.value };
		if (token.kind === 'ref') {
			if (!token.value) throw new FormulaError('An empty “[]” names no column.');
			this.references.push(token.value);
			return { kind: 'ref', name: token.value };
		}

		if (token.kind === 'name') {
			const word = token.value.toLowerCase();
			if (word === 'true') return { kind: 'literal', value: true };
			if (word === 'false') return { kind: 'literal', value: false };
			if (word === 'blank') return { kind: 'literal', value: null };
			if (this.takePunct('(')) {
				const args = this.args();
				// Checked here rather than at evaluation, so a misspelt function is
				// something the dialog refuses to save rather than a column of errors.
				checkCall(word, args.length);
				return { kind: 'call', name: word, args };
			}
			throw new FormulaError(`“${token.value}” is not a function. A column goes in brackets: [${token.value}].`);
		}

		if (token.value === '(') {
			const node = this.or();
			if (!this.takePunct(')')) throw new FormulaError('A “(” is never closed.');
			return node;
		}

		throw new FormulaError(`“${token.value}” cannot start a value.`);
	}

	private args(): Node[] {
		const args: Node[] = [];
		if (this.takePunct(')')) return args;
		for (;;) {
			args.push(this.or());
			if (this.takePunct(')')) return args;
			if (!this.takePunct(',')) throw new FormulaError('A function’s arguments need a “,” between them, and a “)” at the end.');
		}
	}

	private peek(): Token | undefined {
		return this.tokens[this.at];
	}

	private next(): Token | undefined {
		return this.tokens[this.at++];
	}

	private takePunct(value: string): boolean {
		const token = this.peek();
		if (token?.kind !== 'punct' || token.value !== value) return false;
		this.at++;
		return true;
	}

	private takeWord(value: string): boolean {
		const token = this.peek();
		if (token?.kind !== 'name' || token.value.toLowerCase() !== value) return false;
		this.at++;
		return true;
	}
}

function show(token: Token): string {
	return token.kind === 'ref' ? `[${token.value}]` : String(token.value);
}

/** Turns the text into something evaluable, or throws a `FormulaError` saying why not. */
export function parseFormula(source: string): Formula {
	if (source.trim() === '') throw new FormulaError('A derived column needs a formula.');
	const parser = new Parser(tokenize(source));
	const node = parser.parse();
	return { source, node, references: parser.references };
}

/** True when the formula parses. For a dialog that has to say so as it is typed. */
export function formulaError(source: string): string | null {
	try {
		parseFormula(source);
		return null;
	} catch (error) {
		return error instanceof FormulaError ? error.message : 'That formula cannot be read.';
	}
}

// --------------------------------------------------------------- evaluation

export function evaluate(formula: Formula, lookup: Lookup): FormulaValue {
	return run(formula.node, lookup);
}

function run(node: Node, lookup: Lookup): FormulaValue {
	switch (node.kind) {
		case 'literal':
			return node.value;
		case 'ref':
			return lookup(node.name);
		case 'unary': {
			if (node.op === 'not') return !asBoolean(run(node.operand, lookup));
			const value = asNumber(run(node.operand, lookup));
			return value === null ? null : -value;
		}
		case 'binary':
			return binary(node, lookup);
		case 'call':
			return call(node, lookup);
	}
}

function binary(node: { op: BinaryOp; left: Node; right: Node }, lookup: Lookup): FormulaValue {
	// The three that must not evaluate both sides: `and`/`or` so a guard actually
	// guards, and everything else after them.
	if (node.op === 'and') return asBoolean(run(node.left, lookup)) ? asBoolean(run(node.right, lookup)) : false;
	if (node.op === 'or') return asBoolean(run(node.left, lookup)) ? true : asBoolean(run(node.right, lookup));

	const left = run(node.left, lookup);
	const right = run(node.right, lookup);

	if (node.op === '&') return asText(left) + asText(right);

	if (node.op === '=' || node.op === '!=') {
		const equal = compare(left, right) === 0;
		return node.op === '=' ? equal : !equal;
	}
	if (node.op === '<' || node.op === '<=' || node.op === '>' || node.op === '>=') {
		// Blank is not less than everything, it is unknown, so any comparison with
		// it is blank rather than false — the same rule the sort uses when it sinks
		// empty cells to the bottom in both directions.
		if (left === null || right === null) return null;
		const result = compare(left, right);
		if (node.op === '<') return result < 0;
		if (node.op === '<=') return result <= 0;
		if (node.op === '>') return result > 0;
		return result >= 0;
	}

	const a = asNumber(left);
	const b = asNumber(right);
	if (a === null || b === null) return null;
	switch (node.op) {
		case '+':
			return a + b;
		case '-':
			return a - b;
		case '*':
			return a * b;
		case '/':
			if (b === 0) throw new FormulaError('Dividing by zero.');
			return a / b;
		default:
			if (b === 0) throw new FormulaError('Taking a remainder by zero.');
			return a % b;
	}
}

/** Numbers compare as numbers, anything else as text. Blanks are equal to each other. */
function compare(left: FormulaValue, right: FormulaValue): number {
	if (left === null || right === null) return left === right ? 0 : left === null ? -1 : 1;
	if (typeof left === 'boolean' || typeof right === 'boolean') {
		return Number(asBoolean(left)) - Number(asBoolean(right));
	}
	const a = numeric(left);
	const b = numeric(right);
	if (a !== null && b !== null) return a === b ? 0 : a < b ? -1 : 1;
	const textA = asText(left);
	const textB = asText(right);
	return textA === textB ? 0 : textA < textB ? -1 : 1;
}

/** The number a value already is, or null — unlike `asNumber`, this never objects. */
function numeric(value: FormulaValue): number | null {
	if (typeof value === 'number') return value;
	if (typeof value === 'string') return parseNumber(value);
	return null;
}

export function asNumber(value: FormulaValue): number | null {
	if (value === null) return null;
	if (typeof value === 'number') return value;
	if (typeof value === 'boolean') return value ? 1 : 0;
	if (value.trim() === '') return null;
	const parsed = parseNumber(value);
	if (parsed === null) throw new FormulaError(`“${value}” is not a number.`);
	return parsed;
}

export function asText(value: FormulaValue): string {
	if (value === null) return '';
	if (typeof value === 'string') return value;
	if (typeof value === 'boolean') return value ? 'true' : 'false';
	return formatNumber(value);
}

function asBoolean(value: FormulaValue): boolean {
	if (value === null) return false;
	if (typeof value === 'boolean') return value;
	if (typeof value === 'number') return value !== 0;
	const text = value.trim().toLowerCase();
	if (text === '' || text === 'false' || text === 'no' || text === '0') return false;
	return true;
}

/**
 * A number as a person would write it. Floating point noise — the `0.30000000000000004`
 * that `0.1 + 0.2` really is — is rounded away at the twelfth digit, which is
 * far past anything a CSV of prices or counts carries and short of where the
 * representation itself starts lying.
 */
export function formatNumber(value: number): string {
	if (!Number.isFinite(value)) return '';
	if (Number.isInteger(value)) return String(value);
	return String(Number(value.toPrecision(12)));
}

/** What a computed value looks like in a cell. */
export function formatValue(value: FormulaValue): string {
	return asText(value);
}

// ---------------------------------------------------------------- functions

interface FunctionSpec {
	min: number;
	max: number;
	/** Written out for the help in the formula dialog. */
	signature: string;
	summary: string;
	apply(args: FormulaValue[]): FormulaValue;
}

function numbers(args: FormulaValue[]): number[] {
	const values: number[] = [];
	for (const arg of args) {
		const value = asNumber(arg);
		// A blank is left out rather than counted as zero: `min` of a column with
		// gaps is the smallest thing in it, not zero.
		if (value !== null) values.push(value);
	}
	return values;
}

function isBlank(value: FormulaValue): boolean {
	return value === null || (typeof value === 'string' && value.trim() === '');
}

function dateOf(value: FormulaValue, name: string): number | null {
	if (isBlank(value)) return null;
	const time = parseDate(asText(value));
	if (time === null) throw new FormulaError(`${name} needs a date, and “${asText(value)}” is not one.`);
	return time;
}

const DAY = 86_400_000;

export const FUNCTIONS: Record<string, FunctionSpec> = {
	if: {
		min: 2,
		max: 3,
		signature: 'if(test, then, else)',
		summary: 'The second value when the test holds, the third when it does not.',
		// Never called: `if` short-circuits in `call` below. Here for the help text
		// and so the arity check is in the same place as everything else's.
		apply: (args) => args[1] ?? null,
	},
	not: {
		min: 1,
		max: 1,
		signature: 'not(test)',
		summary: 'The opposite of the test.',
		apply: (args) => !asBoolean(args[0] ?? null),
	},
	isblank: {
		min: 1,
		max: 1,
		signature: 'isblank(value)',
		summary: 'True when the cell is empty.',
		apply: (args) => isBlank(args[0] ?? null),
	},
	coalesce: {
		min: 1,
		max: Infinity,
		signature: 'coalesce(a, b, …)',
		summary: 'The first value that is not blank.',
		apply: (args) => args.find((value) => !isBlank(value)) ?? null,
	},
	number: {
		min: 1,
		max: 1,
		signature: 'number(value)',
		summary: 'The value as a number, or blank when it is not one.',
		apply: (args) => numeric(args[0] ?? null),
	},
	text: {
		min: 1,
		max: 1,
		signature: 'text(value)',
		summary: 'The value as text.',
		apply: (args) => asText(args[0] ?? null),
	},
	round: {
		min: 1,
		max: 2,
		signature: 'round(number, digits)',
		summary: 'Rounded to that many decimal places, none by default.',
		apply: (args) => {
			const value = asNumber(args[0] ?? null);
			if (value === null) return null;
			const digits = Math.trunc(asNumber(args[1] ?? 0) ?? 0);
			const scale = Math.pow(10, Math.max(0, Math.min(12, digits)));
			return Math.round(value * scale) / scale;
		},
	},
	floor: {
		min: 1,
		max: 1,
		signature: 'floor(number)',
		summary: 'Rounded down to a whole number.',
		apply: (args) => apply1(args, Math.floor),
	},
	ceil: {
		min: 1,
		max: 1,
		signature: 'ceil(number)',
		summary: 'Rounded up to a whole number.',
		apply: (args) => apply1(args, Math.ceil),
	},
	abs: {
		min: 1,
		max: 1,
		signature: 'abs(number)',
		summary: 'Without its sign.',
		apply: (args) => apply1(args, Math.abs),
	},
	sum: {
		min: 1,
		max: Infinity,
		signature: 'sum(a, b, …)',
		summary: 'The cells of this row added up. Blanks are skipped.',
		apply: (args) => numbers(args).reduce((total, value) => total + value, 0),
	},
	min: {
		min: 1,
		max: Infinity,
		signature: 'min(a, b, …)',
		summary: 'The smallest of them, ignoring blanks.',
		apply: (args) => {
			const values = numbers(args);
			return values.length === 0 ? null : Math.min(...values);
		},
	},
	max: {
		min: 1,
		max: Infinity,
		signature: 'max(a, b, …)',
		summary: 'The largest of them, ignoring blanks.',
		apply: (args) => {
			const values = numbers(args);
			return values.length === 0 ? null : Math.max(...values);
		},
	},
	len: {
		min: 1,
		max: 1,
		signature: 'len(text)',
		summary: 'How many characters it has.',
		apply: (args) => asText(args[0] ?? null).length,
	},
	lower: {
		min: 1,
		max: 1,
		signature: 'lower(text)',
		summary: 'In lower case.',
		apply: (args) => asText(args[0] ?? null).toLowerCase(),
	},
	upper: {
		min: 1,
		max: 1,
		signature: 'upper(text)',
		summary: 'In upper case.',
		apply: (args) => asText(args[0] ?? null).toUpperCase(),
	},
	trim: {
		min: 1,
		max: 1,
		signature: 'trim(text)',
		summary: 'Without the space at either end.',
		apply: (args) => asText(args[0] ?? null).trim(),
	},
	concat: {
		min: 1,
		max: Infinity,
		signature: 'concat(a, b, …)',
		summary: 'The texts run together. The same as “&”.',
		apply: (args) => args.map((value) => asText(value)).join(''),
	},
	contains: {
		min: 2,
		max: 2,
		signature: 'contains(text, part)',
		summary: 'True when the part appears in the text, whatever the case.',
		apply: (args) => asText(args[0] ?? null).toLowerCase().includes(asText(args[1] ?? null).toLowerCase()),
	},
	startswith: {
		min: 2,
		max: 2,
		signature: 'startswith(text, part)',
		summary: 'True when the text begins with it.',
		apply: (args) => asText(args[0] ?? null).toLowerCase().startsWith(asText(args[1] ?? null).toLowerCase()),
	},
	endswith: {
		min: 2,
		max: 2,
		signature: 'endswith(text, part)',
		summary: 'True when the text ends with it.',
		apply: (args) => asText(args[0] ?? null).toLowerCase().endsWith(asText(args[1] ?? null).toLowerCase()),
	},
	replace: {
		min: 3,
		max: 3,
		signature: 'replace(text, find, with)',
		summary: 'Every occurrence swapped. Plain text, not a pattern.',
		apply: (args) => asText(args[0] ?? null).split(asText(args[1] ?? null)).join(asText(args[2] ?? null)),
	},
	left: {
		min: 2,
		max: 2,
		signature: 'left(text, count)',
		summary: 'The first few characters.',
		apply: (args) => asText(args[0] ?? null).slice(0, Math.max(0, Math.trunc(asNumber(args[1] ?? null) ?? 0))),
	},
	right: {
		min: 2,
		max: 2,
		signature: 'right(text, count)',
		summary: 'The last few characters.',
		apply: (args) => {
			const count = Math.max(0, Math.trunc(asNumber(args[1] ?? null) ?? 0));
			const text = asText(args[0] ?? null);
			return count === 0 ? '' : text.slice(-count);
		},
	},
	year: {
		min: 1,
		max: 1,
		signature: 'year(date)',
		summary: 'The year of a date.',
		apply: (args) => datePart(args[0] ?? null, 'year', (date) => date.getUTCFullYear()),
	},
	month: {
		min: 1,
		max: 1,
		signature: 'month(date)',
		summary: 'The month of a date, 1 to 12.',
		apply: (args) => datePart(args[0] ?? null, 'month', (date) => date.getUTCMonth() + 1),
	},
	day: {
		min: 1,
		max: 1,
		signature: 'day(date)',
		summary: 'The day of the month.',
		apply: (args) => datePart(args[0] ?? null, 'day', (date) => date.getUTCDate()),
	},
	days: {
		min: 2,
		max: 2,
		signature: 'days(from, to)',
		summary: 'Whole days from one date to the other. Negative when they are the wrong way round.',
		apply: (args) => {
			const from = dateOf(args[0] ?? null, 'days');
			const to = dateOf(args[1] ?? null, 'days');
			if (from === null || to === null) return null;
			return Math.round((to - from) / DAY);
		},
	},
};

function apply1(args: FormulaValue[], fn: (value: number) => number): FormulaValue {
	const value = asNumber(args[0] ?? null);
	return value === null ? null : fn(value);
}

function datePart(value: FormulaValue, name: string, part: (date: Date) => number): FormulaValue {
	const time = dateOf(value, name);
	return time === null ? null : part(new Date(time));
}

/** That the function exists and takes that many arguments. Throws if not. */
function checkCall(name: string, count: number): FunctionSpec {
	const spec = FUNCTIONS[name];
	if (!spec) throw new FormulaError(`There is no function called “${name}”.`);
	if (count < spec.min || count > spec.max) {
		throw new FormulaError(`${spec.signature} does not take ${count} argument${count === 1 ? '' : 's'}.`);
	}
	return spec;
}

function call(node: { name: string; args: Node[] }, lookup: Lookup): FormulaValue {
	const spec = checkCall(node.name, node.args.length);

	// The one function whose arguments must not all be evaluated: the branch not
	// taken is allowed to be an error, which is what makes `if` a usable guard
	// against the blank or the zero in the other branch.
	if (node.name === 'if') {
		const [test, then, otherwise] = node.args;
		if (!test || !then) throw new FormulaError('if(test, then, else) needs a test and a value.');
		const branch = asBoolean(run(test, lookup)) ? then : otherwise;
		return branch ? run(branch, lookup) : null;
	}

	return spec.apply(node.args.map((arg) => run(arg, lookup)));
}
