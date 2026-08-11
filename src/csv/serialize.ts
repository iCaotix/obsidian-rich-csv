import type { CsvDocument, QuoteStyle } from './document.ts';

const BOM = '﻿';

/**
 * Puts a parsed document back together. For a document nobody has edited this
 * returns the exact bytes it was parsed from — that is the property `verifyRoundTrip`
 * checks on every open, and the reason the view refuses to write when it fails.
 */
export function serializeCsv(doc: CsvDocument): string {
	const parts: string[] = [];
	if (doc.bom) parts.push(BOM);

	for (let i = 0; i < doc.rows.length; i++) {
		const row = doc.rows[i];
		if (!row) continue;
		const last = i === doc.rows.length - 1;

		const line: string[] = [];
		for (const item of row.fields) line.push(item.raw);
		parts.push(line.join(doc.delimiter));

		// Only the final row may end without a terminator, and whether it does is
		// a property of the file rather than of the row that happens to be last.
		if (last) parts.push(doc.trailingNewline ? row.eol || doc.eol : '');
		else parts.push(row.eol || doc.eol);
	}

	return parts.join('');
}

/**
 * The source text for a value that was not read from the file — a cell somebody
 * typed, or a padding field added to reach a column that a short row did not have.
 */
export function encodeField(value: string, doc: Pick<CsvDocument, 'delimiter' | 'quoteStyle'>): string {
	return quote(value, doc.delimiter, doc.quoteStyle);
}

export function quote(value: string, delimiter: string, style: QuoteStyle): string {
	const escaped = value.replace(/"/g, '""');
	if (style === 'all') return `"${escaped}"`;
	if (needsQuoting(value, delimiter)) return `"${escaped}"`;
	return value;
}

function needsQuoting(value: string, delimiter: string): boolean {
	return value.includes(delimiter) || value.includes('"') || value.includes('\n') || value.includes('\r');
}

/**
 * Does re-serialising what we parsed give back what we read?
 *
 * This is the whole safety story in one function. It runs once per open, it is
 * cheap next to reading the file, and a `false` here means the table never gets
 * the chance to write a file it does not understand.
 */
export function verifyRoundTrip(original: string, doc: CsvDocument): boolean {
	return serializeCsv(doc) === original;
}
