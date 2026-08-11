import type { CsvDocument } from '../csv/document.ts';
import { cellValue, columnCount, columnKey, headerValues } from '../csv/document.ts';
import type { ColumnType, ResolvedType } from '../csv/types.ts';
import { comparator, inferColumnType } from '../csv/types.ts';

/**
 * Which rows are visible and in what order.
 *
 * Nothing in this file writes. A sort is a permutation of row indexes that is
 * thrown away when the view closes; the document underneath keeps the order it
 * has on disk, which is usually insertion order and usually means something.
 * This is the single most important property of the plugin and it is enforced
 * here by simply never having a document to write to.
 */

export interface SortState {
	/** Column index in the document's own column order. */
	column: number;
	descending: boolean;
}

export interface ViewState {
	sort: SortState | null;
	/** Per-column substring filter, keyed by `columnKey`. */
	filters: Record<string, string>;
	/** Substring match across every column at once. */
	search: string;
	/** How many columns from the left stay put while the rest scrolls. */
	pinned: number;
	/** Per-column overrides of the inferred type, keyed by `columnKey`. */
	types: Record<string, ColumnType>;
	/** Per-column widths in pixels, keyed by `columnKey`. */
	widths: Record<string, number>;
}

export function emptyViewState(): ViewState {
	return { sort: null, filters: {}, search: '', pinned: 0, types: {}, widths: {} };
}

export interface Column {
	index: number;
	/** The header cell's text. May be empty, may repeat. */
	name: string;
	/** The stable identity used for this column's saved settings. */
	key: string;
	type: ResolvedType;
	/** True when `type` came from the user rather than from inference. */
	overridden: boolean;
}

export interface TableModel {
	columns: Column[];
	/**
	 * Document row indexes of the body rows to show, in display order. Never
	 * includes row 0 — the header is not data and does not take part in a sort.
	 */
	visible: number[];
	/** Body rows before filtering, for the "3 of 142" in the status bar. */
	total: number;
}

/** Whether the document's first row is used as the header. Always, for now — see roadmap. */
const HEADER_ROWS = 1;

export function buildColumns(doc: CsvDocument, state: ViewState): Column[] {
	const headers = headerValues(doc);
	const width = columnCount(doc);
	const columns: Column[] = [];

	for (let index = 0; index < width; index++) {
		const key = columnKey(headers, index);
		const override = state.types[key];
		const type =
			override && override !== 'auto' ? override : inferColumnType(columnSample(doc, index));
		columns.push({
			index,
			name: headers[index] ?? '',
			key,
			type,
			overridden: override !== undefined && override !== 'auto',
		});
	}

	return columns;
}

/** The body values of one column, header excluded — what inference looks at. */
function columnSample(doc: CsvDocument, index: number): string[] {
	const values: string[] = [];
	for (let row = HEADER_ROWS; row < doc.rows.length; row++) values.push(cellValue(doc, row, index));
	return values;
}

export function buildModel(doc: CsvDocument, state: ViewState): TableModel {
	const columns = buildColumns(doc, state);
	const rows: number[] = [];
	for (let row = HEADER_ROWS; row < doc.rows.length; row++) rows.push(row);

	const visible = sortRows(doc, columns, state, filterRows(doc, columns, state, rows));
	return { columns, visible, total: rows.length };
}

export function filterRows(
	doc: CsvDocument,
	columns: readonly Column[],
	state: ViewState,
	rows: readonly number[],
): number[] {
	const search = state.search.trim().toLowerCase();
	const filters: { index: number; needle: string }[] = [];
	for (const column of columns) {
		const needle = (state.filters[column.key] ?? '').trim().toLowerCase();
		if (needle) filters.push({ index: column.index, needle });
	}

	if (!search && filters.length === 0) return [...rows];

	return rows.filter((row) => {
		// Column filters are an AND: each one narrows what the previous left.
		for (const filter of filters) {
			if (!cellValue(doc, row, filter.index).toLowerCase().includes(filter.needle)) return false;
		}
		if (!search) return true;
		// The search is an OR across the row: a hit anywhere keeps it.
		for (const column of columns) {
			if (cellValue(doc, row, column.index).toLowerCase().includes(search)) return true;
		}
		return false;
	});
}

export function sortRows(
	doc: CsvDocument,
	columns: readonly Column[],
	state: ViewState,
	rows: readonly number[],
): number[] {
	const sort = state.sort;
	if (!sort) return [...rows];

	const column = columns.find((candidate) => candidate.index === sort.column);
	if (!column) return [...rows];

	const compare = comparator(column.type, sort.descending);
	// Sorting a copy of the *indexes*, so the document is untouched, and falling
	// back to file order on a tie, so equal rows keep the order they were
	// written in rather than whichever one the engine happens to prefer.
	return [...rows].sort((a, b) => {
		const result = compare(cellValue(doc, a, sort.column), cellValue(doc, b, sort.column));
		return result !== 0 ? result : a - b;
	});
}

/**
 * Every body row in the order the sort puts them, **filters ignored**.
 *
 * This is what the "write this sort into the file" button writes. Filters are
 * deliberately not applied: the button persists an ordering, and a version of it
 * that wrote only the visible rows would delete the rest.
 */
export function sortedOrder(doc: CsvDocument, state: ViewState): number[] {
	const columns = buildColumns(doc, state);
	const rows: number[] = [];
	for (let row = HEADER_ROWS; row < doc.rows.length; row++) rows.push(row);
	return sortRows(doc, columns, state, rows);
}

/** The three states a header cycles through: off → ascending → descending → off. */
export function nextSort(current: SortState | null, column: number): SortState | null {
	if (!current || current.column !== column) return { column, descending: false };
	if (!current.descending) return { column, descending: true };
	return null;
}

/**
 * Whether anything is being hidden right now. The status bar says so, and the
 * row operations warn about it: "insert below" means below in the file, which
 * is not necessarily below on screen.
 */
export function isFiltering(state: ViewState): boolean {
	if (state.search.trim() !== '') return true;
	return Object.values(state.filters).some((value) => value.trim() !== '');
}
