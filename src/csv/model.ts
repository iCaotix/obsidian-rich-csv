import type { CsvDocument, Field, Row } from './document.ts';
import { columnCount } from './document.ts';
import { encodeField } from './serialize.ts';

/**
 * Every change the table can make to a document, in one place and with no DOM
 * anywhere near it.
 *
 * All of these mutate the document in place. Undo is handled a level up by
 * keeping serialised snapshots (`history.ts`), which is both simpler than
 * inverse operations and exact by construction.
 *
 * The recurring subtlety is ragged rows. A file where row 12 has four fields
 * and row 13 has six is legal, common, and usually not worth repairing: padding
 * every short row on open would rewrite most of the file the first time
 * anything is saved. So short rows stay short until something actually needs a
 * cell they do not have, and only then are they padded — as far as that cell,
 * and no further.
 */

function makeField(doc: CsvDocument, value: string): Field {
	return { value, raw: encodeField(value, doc) };
}

/** Grows a row so that `index` exists. Returns the row for chaining. */
function pad(doc: CsvDocument, row: Row, index: number): Row {
	while (row.fields.length <= index) row.fields.push(makeField(doc, ''));
	return row;
}

export function setCell(doc: CsvDocument, rowIndex: number, columnIndex: number, value: string): boolean {
	const row = doc.rows[rowIndex];
	if (!row) return false;

	const existing = row.fields[columnIndex];
	if (existing && existing.value === value) return false;
	// Writing an empty string into a cell a short row does not have would pad the
	// row to say exactly what its absence already says.
	if (!existing && value === '') return false;

	pad(doc, row, columnIndex).fields[columnIndex] = makeField(doc, value);
	return true;
}

export function emptyRow(doc: CsvDocument, width = columnCount(doc)): Row {
	const fields: Field[] = [];
	for (let i = 0; i < width; i++) fields.push(makeField(doc, ''));
	return { fields, eol: doc.eol };
}

/** Inserts a row at `index`, which may be `doc.rows.length` to append. */
export function insertRow(doc: CsvDocument, index: number, row: Row = emptyRow(doc)): number {
	const at = clamp(index, 0, doc.rows.length);
	doc.rows.splice(at, 0, row);
	return at;
}

export function duplicateRow(doc: CsvDocument, index: number): number | null {
	const row = doc.rows[index];
	if (!row) return null;
	const copy: Row = {
		fields: row.fields.map((item) => ({ value: item.value, raw: item.raw })),
		eol: row.eol || doc.eol,
	};
	return insertRow(doc, index + 1, copy);
}

export function deleteRows(doc: CsvDocument, indexes: readonly number[]): boolean {
	const doomed = [...new Set(indexes)].sort((a, b) => b - a);
	let removed = false;
	for (const index of doomed) {
		if (index < 0 || index >= doc.rows.length) continue;
		doc.rows.splice(index, 1);
		removed = true;
	}
	return removed;
}

/**
 * Inserts a column into every row.
 *
 * Short rows are padded up to the insertion point first — otherwise the new
 * column would land in a different place on each of them, which is the one way
 * a ragged file can actually become wrong rather than merely uneven.
 */
export function insertColumn(doc: CsvDocument, index: number, header = ''): number {
	const at = clamp(index, 0, columnCount(doc));
	for (let i = 0; i < doc.rows.length; i++) {
		const row = doc.rows[i];
		if (!row) continue;
		const value = i === 0 ? header : '';
		// A row that stops at or before the insertion point has nothing after the
		// new column, so writing an empty cell into it would only add a delimiter.
		if (row.fields.length < at || (row.fields.length === at && value === '')) continue;
		row.fields.splice(at, 0, makeField(doc, value));
	}
	return at;
}

export function deleteColumn(doc: CsvDocument, index: number): boolean {
	if (index < 0 || index >= columnCount(doc)) return false;
	for (const row of doc.rows) {
		if (index < row.fields.length) row.fields.splice(index, 1);
	}
	return true;
}

/**
 * Rearranges the body rows into `order`, which is a permutation of their current
 * indexes. The header stays where it is.
 *
 * This is the one operation that writes a row order, and it exists only behind
 * an explicit button — a sort by itself never gets here. `order` must name every
 * body row exactly once: a partial order would mean deleting the rows left out,
 * and this function will not do that by accident.
 *
 * Returns false when the order changes nothing, so that pressing the button
 * twice is not two entries in the undo stack and two writes to disk.
 */
export function reorderRows(doc: CsvDocument, order: readonly number[], headerRows = 1): boolean {
	const body = doc.rows.length - headerRows;
	if (order.length !== body || body <= 0) return false;

	const rows: Row[] = [];
	const seen = new Set<number>();
	let moved = false;

	for (const [position, index] of order.entries()) {
		if (index < headerRows || index >= doc.rows.length || seen.has(index)) return false;
		const row = doc.rows[index];
		if (!row) return false;
		seen.add(index);
		rows.push(row);
		if (index !== headerRows + position) moved = true;
	}

	if (!moved) return false;
	// A row carries the line terminator that followed it, and the row that ends
	// up last may not be the one that did before. `serializeCsv` settles that
	// from the document's own trailing-newline flag.
	doc.rows = [...doc.rows.slice(0, headerRows), ...rows];
	return true;
}

/** Moves a column to `to`, measured in the column order *before* the move. */
export function moveColumn(doc: CsvDocument, from: number, to: number): boolean {
	const width = columnCount(doc);
	if (from < 0 || from >= width || to < 0 || to >= width || from === to) return false;

	for (const row of doc.rows) {
		if (from >= row.fields.length) continue;
		const [moved] = row.fields.splice(from, 1);
		if (!moved) continue;
		// A short row takes the column as far as it reaches, which is the end of it.
		row.fields.splice(Math.min(to, row.fields.length), 0, moved);
	}
	return true;
}

export function renameColumn(doc: CsvDocument, index: number, name: string): boolean {
	if (!doc.rows[0]) return false;
	return setCell(doc, 0, index, name);
}

/** Rows in the order they will be written, as plain values. For copy and export. */
export function toMatrix(doc: CsvDocument): string[][] {
	const width = columnCount(doc);
	return doc.rows.map((row) => {
		const values: string[] = [];
		for (let i = 0; i < width; i++) values.push(row.fields[i]?.value ?? '');
		return values;
	});
}

/** Builds a document from plain values — the way an import gets in. */
export function fromMatrix(matrix: readonly (readonly string[])[], template: Partial<CsvDocument> = {}): CsvDocument {
	const doc: CsvDocument = {
		rows: [],
		delimiter: template.delimiter ?? ',',
		eol: template.eol ?? '\n',
		bom: template.bom ?? false,
		trailingNewline: template.trailingNewline ?? true,
		quoteStyle: template.quoteStyle ?? 'minimal',
		warnings: [],
	};
	doc.rows = matrix.map((values) => ({
		fields: values.map((value) => makeField(doc, value)),
		eol: doc.eol,
	}));
	return doc;
}

function clamp(value: number, min: number, max: number): number {
	return Math.max(min, Math.min(max, value));
}
