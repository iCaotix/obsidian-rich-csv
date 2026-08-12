/**
 * The row along the bottom: sum, average, how many are filled in.
 *
 * Two rules decide everything here.
 *
 * **It counts what you can see.** The summaries run over the filtered rows, so
 * filtering to this year and reading the sum is one action rather than three,
 * and the number always describes the table in front of you. What it does *not*
 * describe is the file, which is why the row says so when a filter is on.
 *
 * **It never writes.** A total is not data; it is a thing to know about data.
 * Nothing here can reach the document, for the same reason the sort cannot, and
 * a CSV whose last line is a totals row is a CSV every other tool reads as one
 * more row of data.
 */

import { parseNumber } from '../csv/types.ts';
import { formatNumber } from './formula.ts';

export const SUMMARIES = [
	'none',
	'count',
	'filled',
	'empty',
	'unique',
	'percentFilled',
	'percentEmpty',
	'sum',
	'average',
	'median',
	'min',
	'max',
	'range',
] as const;

export type Summary = (typeof SUMMARIES)[number];

export function isSummary(value: unknown): value is Summary {
	return typeof value === 'string' && (SUMMARIES as readonly string[]).includes(value);
}

/** What the menu calls it. */
export const SUMMARY_NAMES: Record<Summary, string> = {
	none: 'None',
	count: 'Count all',
	filled: 'Count values',
	empty: 'Count empty',
	unique: 'Count unique',
	percentFilled: 'Percent filled',
	percentEmpty: 'Percent empty',
	sum: 'Sum',
	average: 'Average',
	median: 'Median',
	min: 'Minimum',
	max: 'Maximum',
	range: 'Range',
};

/**
 * What the cell calls it, which is shorter because it sits in front of the
 * number in a column that may be 60 pixels wide.
 */
const SHORT_NAMES: Record<Summary, string> = {
	none: '',
	count: 'All',
	filled: 'Values',
	empty: 'Empty',
	unique: 'Unique',
	percentFilled: 'Filled',
	percentEmpty: 'Empty',
	sum: 'Sum',
	average: 'Avg',
	median: 'Median',
	min: 'Min',
	max: 'Max',
	range: 'Range',
};

/** The ones that need numbers, gathered so the menu can group them. */
export const NUMERIC_SUMMARIES: readonly Summary[] = ['sum', 'average', 'median', 'min', 'max', 'range'];

export interface SummaryResult {
	kind: Summary;
	label: string;
	value: string;
}

/** What a summary cell shows for `values`, or null when there is nothing to show. */
export function summarize(kind: Summary, values: readonly string[]): SummaryResult | null {
	if (kind === 'none') return null;
	const label = SHORT_NAMES[kind];
	const value = compute(kind, values);
	return value === null ? { kind, label, value: '—' } : { kind, label, value };
}

function compute(kind: Summary, values: readonly string[]): string | null {
	const filled = values.filter((value) => value.trim() !== '');

	switch (kind) {
		case 'count':
			return String(values.length);
		case 'filled':
			return String(filled.length);
		case 'empty':
			return String(values.length - filled.length);
		case 'unique':
			// Trimmed, because ` done` and `done` are the same answer typed twice, and
			// case-sensitive, because `Done` and `done` may well not be.
			return String(new Set(filled.map((value) => value.trim())).size);
		case 'percentFilled':
			return percent(filled.length, values.length);
		case 'percentEmpty':
			return percent(values.length - filled.length, values.length);
		default:
			return numeric(kind, filled);
	}
}

/**
 * The numeric summaries, over the cells that *are* numbers.
 *
 * A column of numbers with one `n/a` in it still has a sum. Counting the `n/a`
 * as zero would change the average, and refusing to answer at all would be
 * unhelpful about a file that is 99% numbers — which is what most files are.
 */
function numeric(kind: Summary, filled: readonly string[]): string | null {
	const numbers: number[] = [];
	for (const value of filled) {
		const parsed = parseNumber(value);
		if (parsed !== null) numbers.push(parsed);
	}
	if (numbers.length === 0) return null;

	switch (kind) {
		case 'sum':
			return formatNumber(numbers.reduce((total, value) => total + value, 0));
		case 'average':
			return round(numbers.reduce((total, value) => total + value, 0) / numbers.length);
		case 'median':
			return round(median(numbers));
		case 'min':
			return formatNumber(Math.min(...numbers));
		case 'max':
			return formatNumber(Math.max(...numbers));
		default:
			return formatNumber(Math.max(...numbers) - Math.min(...numbers));
	}
}

function median(numbers: readonly number[]): number {
	const sorted = [...numbers].sort((a, b) => a - b);
	const middle = Math.floor(sorted.length / 2);
	const above = sorted[middle] ?? 0;
	if (sorted.length % 2 === 1) return above;
	return ((sorted[middle - 1] ?? 0) + above) / 2;
}

/**
 * An average is a number nobody typed, so it is not shown to fifteen digits
 * that suggest a precision the data does not have. Four decimal places, and
 * nothing added to a value that was already shorter than that.
 */
function round(value: number): string {
	return formatNumber(Math.round(value * 10_000) / 10_000);
}

function percent(part: number, whole: number): string | null {
	if (whole === 0) return null;
	return `${formatNumber(Math.round((part / whole) * 1000) / 10)}%`;
}
