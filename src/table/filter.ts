/**
 * What a filter box means.
 *
 * A box holding `done` means what it has always meant: show the rows whose cell
 * contains that text, ignoring case. Everything below is what happens when the
 * box holds something that could not be meant that way — `> 80`, `10..20`,
 * `is empty` — and the rule that keeps the two apart is the only one worth
 * memorising:
 *
 * **A filter is an expression only when it opens like one.** A comparison sign,
 * a `!`, a number-or-date range, `is empty`, or a `/regex/` at the very start of
 * the box. Anything else is text to look for, so `Smith, John` and `black and
 * white` and `Wait...` go on meaning themselves — the words `and`, `or` and `,`
 * are connectives *inside* an expression and nowhere else, and a value with one
 * in it can always be quoted.
 *
 * Two more choices worth stating.
 *
 * **A comparison is decided by what is typed into the box**, not by the column's
 * type. `> 80` is a question about numbers and `< 2026-01-01` one about dates,
 * whatever the column was inferred to be — so both work on a column of
 * mostly-numbers that came out as text, and `> m` works on a column of words.
 *
 * **An empty cell has no value to compare**, so it never matches `>`, `<`, `=`
 * or a range — not even `!= done`. `is empty` is the way to ask for those rows,
 * and `is empty or != done` is the way to ask for both.
 *
 * An expression that cannot be read yet — `> ` with nothing after it, an
 * unclosed quote — filters nothing at all, rather than emptying the table
 * halfway through being typed. One that cannot be read *at all* does the same
 * and says why, which is the `problem` below.
 */

import { compareTextLoosely, parseBoolean, parseDate, parseNumber } from '../csv/types.ts';

/** A test against one cell's text. */
export type CellTest = (value: string) => boolean;

export interface CompiledFilter {
	/** The test to run, or null when this box should not narrow the table at all. */
	test: CellTest | null;
	/** Set when the box reads as an expression that cannot be understood. */
	problem: string | null;
}

/** Longest first, so `<=` is never read as `<` followed by `=`. */
const COMPARISONS = ['>=', '<=', '!=', '<>', '==', '=', '>', '<'] as const;
type Comparison = (typeof COMPARISONS)[number];

const OPENS_EXPRESSION = /^(>=|<=|!=|<>|==|=|>|<|!)/;
const IS_EMPTY = /^is\s+(not\s+)?empty$/i;
const CONNECTIVE = /^(and|or)(?=\s|$)/i;

const NOTHING: CompiledFilter = { test: null, problem: null };

export function compileFilter(source: string): CompiledFilter {
	const text = source.trim();
	if (text === '') return NOTHING;
	if (!looksLikeExpression(text)) return { test: contains(text), problem: null };

	const outcome = compileExpression(text);
	if (outcome.kind === 'test') return { test: outcome.run, problem: null };
	return { test: null, problem: outcome.kind === 'broken' ? outcome.message : null };
}

/** True when the box opens with something that cannot be read as text to look for. */
function looksLikeExpression(text: string): boolean {
	return (
		OPENS_EXPRESSION.test(text) || IS_EMPTY.test(text) || asRegex(text) !== null || rangeEnds(text) !== null
	);
}

/**
 * A term's outcome. `unfinished` is a box still being typed into and says
 * nothing; `broken` is one that will not become readable by typing more.
 */
type Outcome = { kind: 'test'; run: CellTest } | { kind: 'unfinished' } | { kind: 'broken'; message: string };

/**
 * `and` binds tighter than `or`, as everywhere else that has both: the terms are
 * gathered into groups at each `or`, and a row matches when any one group does.
 */
function compileExpression(text: string): Outcome {
	const parts = splitTerms(text);
	if (!parts) return { kind: 'unfinished' };

	const groups: CellTest[][] = [[]];
	for (const part of parts) {
		const outcome = compileTerm(part.text);
		if (outcome.kind !== 'test') return outcome;
		if (part.join === 'or') groups.push([]);
		groups[groups.length - 1]?.push(outcome.run);
	}

	return {
		kind: 'test',
		run: (value) => groups.some((group) => group.length > 0 && group.every((test) => test(value))),
	};
}

interface Term {
	text: string;
	/** The connective in front of this term. The first term's is not used. */
	join: 'and' | 'or';
}

/**
 * The terms, split on the connectives that are not inside something.
 *
 * Quoted text and a `/regex/` are copied through whole, so `= "black and white"`
 * and `/a or b/` are each one term. Null means an unterminated quote: a box
 * halfway through being typed rather than a mistake.
 */
function splitTerms(text: string): Term[] | null {
	const terms: Term[] = [];
	let buffer = '';
	let join: 'and' | 'or' = 'and';
	let at = 0;

	const push = (next: 'and' | 'or') => {
		terms.push({ text: buffer, join });
		buffer = '';
		join = next;
	};

	while (at < text.length) {
		const char = text[at] ?? '';
		const previous = text[at - 1] ?? '';

		// A quote only opens a quoted run where a value could start. Otherwise
		// `= it's` would be a box waiting forever for a second apostrophe.
		if ((char === '"' || char === "'") && /^$|[\s><=!,]/.test(previous)) {
			const end = closingQuote(text, at, char);
			if (end === null) return null;
			buffer += text.slice(at, end);
			at = end;
			continue;
		}

		// Only at the start of a term: elsewhere a slash is a slash.
		if (buffer.trim() === '' && char === '/') {
			const end = text.indexOf('/', at + 1);
			if (end >= 0) {
				buffer += text.slice(at, end + 1);
				at = end + 1;
				continue;
			}
		}

		if (char === ',') {
			push('or');
			at++;
			continue;
		}

		const word = CONNECTIVE.exec(text.slice(at));
		// A connective is a word standing on its own, so `>= 2 and 3` splits and the
		// `and` in `= "hand made"` — or in `= hand made` — does not.
		if (word?.[1] && /\s/.test(text[at - 1] ?? '')) {
			push(word[1].toLowerCase() === 'or' ? 'or' : 'and');
			at += word[1].length;
			continue;
		}

		buffer += char;
		at++;
	}

	push('and');
	return terms;
}

/** Where a quoted run ends, past the closing quote. A doubled quote is one quote, as in CSV. */
function closingQuote(text: string, start: number, quote: string): number | null {
	let at = start + 1;
	while (at < text.length) {
		if (text[at] !== quote) {
			at++;
			continue;
		}
		if (text[at + 1] === quote) {
			at += 2;
			continue;
		}
		return at + 1;
	}
	return null;
}

function compileTerm(source: string): Outcome {
	const text = source.trim();
	if (text === '') return { kind: 'unfinished' };

	// `!` negates whatever follows it, whole terms included: `!/^a/`, `!is empty`.
	// `!=` is not that — it is a comparison, and is left to the table below.
	if (text.startsWith('!') && !text.startsWith('!=')) {
		const inner = compileTerm(text.slice(1));
		if (inner.kind !== 'test') return inner;
		return { kind: 'test', run: (value) => !inner.run(value) };
	}

	const empty = IS_EMPTY.exec(text);
	if (empty) {
		const wanted = empty[1] === undefined;
		return { kind: 'test', run: (value) => (value.trim() === '') === wanted };
	}

	const pattern = asRegex(text);
	if (pattern !== null) {
		if (pattern === 'unterminated') return { kind: 'unfinished' };
		try {
			// Case-insensitive like every other match here. A pattern that has to tell
			// `A` from `a` is a job for a derived column, not for a filter box.
			const regex = new RegExp(pattern.body, 'i');
			return { kind: 'test', run: (value) => regex.test(value) };
		} catch {
			return { kind: 'broken', message: `“${pattern.body}” is not a pattern I can read.` };
		}
	}

	const operator = COMPARISONS.find((candidate) => text.startsWith(candidate));
	if (operator) {
		const operand = unquote(text.slice(operator.length).trim());
		if (operand === '') return { kind: 'unfinished' };
		return { kind: 'test', run: comparisonTest(operator, operand) };
	}

	const range = rangeEnds(text);
	if (range) return { kind: 'test', run: rangeTest(range) };

	return { kind: 'test', run: contains(unquote(text)) };
}

/**
 * The body of a `/regex/`, or null when this is not one. An opening slash on its
 * own is one being typed.
 *
 * The closing slash has to be the last character, so `/usr/bin` in a filter box
 * is still a path to look for rather than a pattern.
 */
function asRegex(text: string): { body: string } | 'unterminated' | null {
	if (!text.startsWith('/')) return null;
	if (text.length === 1) return 'unterminated';
	if (!text.endsWith('/')) return null;
	return { body: text.slice(1, -1) };
}

interface Range {
	kind: 'number' | 'date';
	/** Absent when the range is open at that end: `..80` and `80..` are both ranges. */
	low: number | null;
	high: number | null;
}

/**
 * `10..20`, inclusive at both ends, between two numbers or two dates.
 *
 * Both ends have to read as the same kind of thing, which is what keeps `Wait…`
 * typed as `Wait...` — and every other run of dots in ordinary text — a piece of
 * text to look for.
 */
function rangeEnds(text: string): Range | null {
	const parts = text.split('..');
	if (parts.length !== 2) return null;
	const low = (parts[0] ?? '').trim();
	const high = (parts[1] ?? '').trim();
	if (low === '' && high === '') return null;

	const numbers = { low: number(low), high: number(high) };
	if (numbers.low !== undefined && numbers.high !== undefined) {
		return { kind: 'number', low: numbers.low, high: numbers.high };
	}

	const dates = { low: date(low), high: date(high) };
	if (dates.low !== undefined && dates.high !== undefined) {
		return { kind: 'date', low: dates.low, high: dates.high };
	}

	return null;
}

/** An end of a range: a number, `null` for the open end, or `undefined` for "not one". */
function number(text: string): number | null | undefined {
	if (text === '') return null;
	return parseNumber(text) ?? undefined;
}

function date(text: string): number | null | undefined {
	if (text === '') return null;
	return parseDate(text) ?? undefined;
}

function rangeTest(range: Range): CellTest {
	return (value) => {
		if (value.trim() === '') return false;
		const parsed = range.kind === 'number' ? parseNumber(value) : parseDate(value);
		if (parsed === null) return false;
		if (range.low !== null && parsed < range.low) return false;
		return range.high === null || parsed <= range.high;
	};
}

function comparisonTest(operator: Comparison, operand: string): CellTest {
	return (value) => {
		const result = compare(value, operand);
		if (result === null) return false;
		switch (operator) {
			case '>':
				return result > 0;
			case '>=':
				return result >= 0;
			case '<':
				return result < 0;
			case '<=':
				return result <= 0;
			case '=':
			case '==':
				return result === 0;
			case '!=':
			case '<>':
				return result !== 0;
		}
	};
}

/**
 * How the cell stands to the operand, or null when there is nothing to compare.
 *
 * **The operand decides what kind of comparison this is.** `> 80` is a question
 * about numbers, so a cell reading `ask us` is not below it or above it — it is
 * not in the conversation, and it does not match. Letters sort after digits, so
 * the alternative is `> 80` quietly keeping every cell that is not a number.
 *
 * An empty cell is the same story: a value nobody filled in rather than a small
 * one. Text is what is left, ordered the way the sort orders it, so `> m` means
 * what it looks like — but loosely, so that `= done` finds `Done`.
 */
function compare(cell: string, operand: string): number | null {
	const value = cell.trim();
	if (value === '') return null;

	const target = parseNumber(operand);
	if (target !== null) {
		const number = parseNumber(value);
		return number === null ? null : number - target;
	}

	const day = parseDate(operand);
	if (day !== null) {
		const date = parseDate(value);
		return date === null ? null : date - day;
	}

	// Booleans are not exclusive the way those two are: `= yes` against a column
	// of `yes`, `no` and `maybe` should still answer for `maybe`, as text.
	const wanted = parseBoolean(operand);
	const yes = parseBoolean(value);
	if (wanted !== null && yes !== null) return Number(yes) - Number(wanted);

	return compareTextLoosely(value, operand);
}

function contains(needle: string): CellTest {
	const wanted = needle.trim().toLowerCase();
	if (wanted === '') return () => true;
	return (value) => value.toLowerCase().includes(wanted);
}

/** Strips the quotes a value wears to keep a connective or a comma inside it. */
function unquote(text: string): string {
	const quote = text[0];
	if ((quote !== '"' && quote !== "'") || text.length < 2 || !text.endsWith(quote)) return text;
	return text.slice(1, -1).split(`${quote}${quote}`).join(quote);
}
