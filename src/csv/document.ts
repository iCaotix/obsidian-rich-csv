/**
 * The shape a parsed CSV file has in memory.
 *
 * The unusual part is `raw`. A field carries both its decoded `value` and the
 * exact source text it came from, because `a` and `"a"` decode to the same
 * string and re-emitting the wrong one rewrites a line nobody edited. Every
 * field the user has not touched is written back out of `raw` verbatim; only a
 * field that was actually changed gets re-quoted, and then by the rules in
 * `serialize.ts`.
 *
 * `eol` is per row rather than per file for the same reason: a file with mixed
 * line endings is a file somebody's tooling produced, and normalising it is a
 * whole-file diff we were not asked for.
 */

export interface Field {
	/** The decoded contents of the cell — quotes removed, `""` collapsed to `"`. */
	value: string;
	/** The exact source text of the field, delimiters excluded. */
	raw: string;
}

export interface Row {
	fields: Field[];
	/** The line terminator that followed this row. Empty only on a final row with no trailing newline. */
	eol: string;
}

export interface CsvWarning {
	/** Zero-based row index in the file. */
	row: number;
	/** Zero-based field index, or null when the problem is the row as a whole. */
	field: number | null;
	message: string;
}

export interface CsvDocument {
	rows: Row[];
	/** The single-character field separator this file uses. Never changed by an edit. */
	delimiter: string;
	/** The line terminator to give rows that did not come from the file. */
	eol: string;
	/** Whether the file started with a UTF-8 byte order mark. */
	bom: boolean;
	/** Whether the file ended with a line terminator. */
	trailingNewline: boolean;
	/** How the file quotes fields, and therefore how a new field is written. */
	quoteStyle: QuoteStyle;
	warnings: CsvWarning[];
}

/**
 * `minimal` quotes only where the format demands it; `all` quotes every field.
 * Detected from the file, not configured, so a file that quotes everything keeps
 * doing so when a cell in it changes.
 */
export type QuoteStyle = 'minimal' | 'all';

export function field(value: string, raw?: string): Field {
	return { value, raw: raw ?? value };
}

/** The number of columns the widest row has. Ragged files are allowed; this is the table width. */
export function columnCount(doc: CsvDocument): number {
	let width = 0;
	for (const row of doc.rows) width = Math.max(width, row.fields.length);
	return width;
}

/**
 * Reading a cell that is past the end of a short row. Returns `''` rather than
 * materialising the field, because materialising it would add delimiters to a
 * line the user never touched.
 */
export function cellValue(doc: CsvDocument, rowIndex: number, columnIndex: number): string {
	return doc.rows[rowIndex]?.fields[columnIndex]?.value ?? '';
}

export function headerValues(doc: CsvDocument): string[] {
	const width = columnCount(doc);
	const header = doc.rows[0];
	const values: string[] = [];
	for (let i = 0; i < width; i++) values.push(header?.fields[i]?.value ?? '');
	return values;
}

/**
 * A stable name for a column's per-file settings — its filter, its type
 * override, its width. The header text when there is one and it is unique,
 * the position otherwise, so moving a named column takes its settings with it
 * and an unnamed one at least keeps them while it stays put.
 */
export function columnKey(headers: string[], index: number): string {
	const name = (headers[index] ?? '').trim();
	if (!name) return `#${index}`;
	const duplicate = headers.some((other, i) => i !== index && other.trim() === name);
	return duplicate ? `#${index}` : name;
}
