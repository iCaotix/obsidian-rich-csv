import type { CsvDocument, CsvWarning, Field, QuoteStyle, Row } from './document.ts';

/** Delimiters worth guessing at, in the order a tie is broken. */
export const DELIMITER_CANDIDATES = [',', ';', '\t', '|'] as const;

const BOM = '﻿';

export interface ParseOptions {
	/** Skip detection and use this separator. */
	delimiter?: string;
}

/**
 * Splits CSV text into rows of fields, keeping enough of the original around to
 * put it back together unchanged — see `document.ts` for why.
 *
 * Deliberately tolerant: a stray quote inside an unquoted field, a quoted field
 * that never closes, rows of differing length. None of those are fatal, all of
 * them are recorded in `warnings` with the row and field they happened in.
 */
export function parseCsv(text: string, options: ParseOptions = {}): CsvDocument {
	const bom = text.startsWith(BOM);
	const body = bom ? text.slice(BOM.length) : text;
	const delimiter = options.delimiter ?? detectDelimiter(body);
	const warnings: CsvWarning[] = [];
	const rows: Row[] = [];

	let fields: Field[] = [];
	let index = 0;
	// A field is pending whenever the text so far implies one — which includes the
	// empty field after a trailing delimiter, where there is no input left to read.
	// An empty file implies none at all: no rows, so writing it back invents nothing.
	let pending = body.length > 0;

	while (pending) {
		const start = index;
		let value: string;

		if (body[index] === '"') {
			const quoted = readQuoted(body, index, rows.length, fields.length, warnings);
			value = quoted.value;
			index = quoted.next;
			// Anything between the closing quote and the delimiter is junk the
			// format does not describe. It stays in `raw` and out of `value`.
			while (index < body.length && body[index] !== delimiter && !isEol(body, index)) index++;
		} else {
			while (index < body.length && body[index] !== delimiter && !isEol(body, index)) index++;
			value = body.slice(start, index);
		}

		fields.push({ value, raw: body.slice(start, index) });

		if (body[index] === delimiter) {
			index++;
			continue;
		}

		const eol = eolAt(body, index);
		rows.push({ fields, eol });
		fields = [];
		index += eol.length;
		pending = index < body.length;
	}

	const lastRow = rows[rows.length - 1];
	const trailingNewline = lastRow !== undefined && lastRow.eol !== '';

	return {
		rows,
		delimiter,
		eol: dominantEol(rows),
		bom,
		trailingNewline,
		quoteStyle: detectQuoteStyle(rows),
		warnings,
	};
}

function readQuoted(
	body: string,
	start: number,
	row: number,
	field: number,
	warnings: CsvWarning[],
): { value: string; next: number } {
	let index = start + 1;
	let value = '';

	while (index < body.length) {
		const char = body[index];
		if (char !== '"') {
			value += char;
			index++;
			continue;
		}
		if (body[index + 1] === '"') {
			value += '"';
			index += 2;
			continue;
		}
		return { value, next: index + 1 };
	}

	warnings.push({
		row,
		field,
		message: 'A quoted field is never closed — everything after it is read as one cell.',
	});
	return { value, next: index };
}

function isEol(body: string, index: number): boolean {
	const char = body[index];
	return char === '\n' || char === '\r';
}

/** The terminator at `index`, or `''` when there is none (end of text). */
function eolAt(body: string, index: number): string {
	if (body[index] === '\r') return body[index + 1] === '\n' ? '\r\n' : '\r';
	if (body[index] === '\n') return '\n';
	return '';
}

function dominantEol(rows: Row[]): string {
	let crlf = 0;
	let lf = 0;
	for (const row of rows) {
		if (row.eol === '\r\n') crlf++;
		else if (row.eol === '\n') lf++;
	}
	if (crlf === 0 && lf === 0) return '\n';
	return crlf > lf ? '\r\n' : '\n';
}

/**
 * A file that quotes every field is doing it on purpose — Excel does, and so do
 * plenty of exporters. Writing a new cell unquoted into one of those is a diff
 * that looks like damage. The threshold is deliberately high: one quoted field
 * in a hundred is a field that contained a comma.
 */
function detectQuoteStyle(rows: Row[]): QuoteStyle {
	let quoted = 0;
	let total = 0;
	for (const row of rows) {
		for (const item of row.fields) {
			if (item.raw === '') continue;
			total++;
			if (item.raw.startsWith('"')) quoted++;
		}
	}
	if (total === 0) return 'minimal';
	return quoted / total >= 0.9 ? 'all' : 'minimal';
}

/**
 * Guesses the separator by parsing the head of the file with each candidate and
 * asking which one produces a table rather than a column: consistent field
 * counts across rows, and more than one field. Ties go to the earlier candidate,
 * which is why `,` leads the list.
 */
export function detectDelimiter(text: string, candidates: readonly string[] = DELIMITER_CANDIDATES): string {
	let best = candidates[0] ?? ',';
	let bestScore = 0;

	for (const candidate of candidates) {
		const counts = sampleFieldCounts(text, candidate, 20);
		if (counts.length === 0) continue;

		const first = counts[0] ?? 0;
		if (first < 2) continue;
		const consistent = counts.every((count) => count === first);
		// An inconsistent candidate still beats no candidate at all, but only just.
		const score = consistent ? first * 10 : first;
		if (score > bestScore) {
			bestScore = score;
			best = candidate;
		}
	}

	return best;
}

/** Field counts of the first `limit` rows, parsed with `delimiter`, quotes respected. */
function sampleFieldCounts(text: string, delimiter: string, limit: number): number[] {
	const counts: number[] = [];
	let fields = 1;
	let inQuotes = false;

	for (let i = 0; i < text.length && counts.length < limit; i++) {
		const char = text[i];
		if (inQuotes) {
			if (char === '"') {
				if (text[i + 1] === '"') i++;
				else inQuotes = false;
			}
			continue;
		}
		if (char === '"') {
			inQuotes = true;
		} else if (char === delimiter) {
			fields++;
		} else if (char === '\n' || char === '\r') {
			if (char === '\r' && text[i + 1] === '\n') i++;
			counts.push(fields);
			fields = 1;
		}
	}

	// The last line, when the file does not end with a newline.
	if (counts.length < limit && fields > 1) counts.push(fields);
	return counts;
}
