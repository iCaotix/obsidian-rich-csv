import type { CsvDocument } from '../csv/document.ts';
import { cellValue, columnCount, columnKey, headerValues } from '../csv/document.ts';
import type { ColumnType, Comparator, ResolvedType } from '../csv/types.ts';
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
	/**
	 * The sort, most significant first. Empty means file order.
	 *
	 * A list rather than one column because "by status, then by year" is what a
	 * table of anything real is usually being asked for, and doing it in two
	 * passes only works when the engine's sort is stable and the user knows it.
	 */
	sort: SortState[];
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
	return { sort: [], filters: {}, search: '', pinned: 0, types: {}, widths: {} };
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
	// A sort naming a column that is no longer there is skipped rather than
	// obeyed as far as it goes: the rest of the chain still means what it said.
	const keys: { index: number; compare: Comparator }[] = [];
	for (const entry of state.sort) {
		const column = columns.find((candidate) => candidate.index === entry.column);
		if (column) keys.push({ index: entry.column, compare: comparator(column.type, entry.descending) });
	}
	if (keys.length === 0) return [...rows];

	// Sorting a copy of the *indexes*, so the document is untouched, and falling
	// back to file order once every key has tied, so equal rows keep the order
	// they were written in rather than whichever one the engine happens to prefer.
	return [...rows].sort((a, b) => {
		for (const key of keys) {
			const result = key.compare(cellValue(doc, a, key.index), cellValue(doc, b, key.index));
			if (result !== 0) return result;
		}
		return a - b;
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

/**
 * What a header click does.
 *
 * A plain click means "sort by this", and cycles ascending → descending → off on
 * a column that is already the whole sort. `extend` — Shift-click — means "and
 * then by this": it appends a column, cycles one that is already in the chain,
 * and drops it on the third click, so a chain is taken apart the same way it was
 * built. Neither ever leaves a column in the list twice.
 */
export function nextSort(current: readonly SortState[], column: number, extend = false): SortState[] {
	const at = current.findIndex((entry) => entry.column === column);
	const entry = at < 0 ? undefined : current[at];

	if (!extend) {
		if (current.length === 1 && entry) return entry.descending ? [] : [{ column, descending: true }];
		return [{ column, descending: false }];
	}

	if (!entry) return [...current, { column, descending: false }];
	if (entry.descending) return current.filter((_, index) => index !== at);
	return current.map((item, index) => (index === at ? { column, descending: true } : item));
}

/**
 * Adds a column to the end of the sort, or, if it is already in it, sets its
 * direction where it stands. A column appears in the chain at most once: the
 * second appearance could never break a tie the first one did not.
 */
export function addToSort(sort: readonly SortState[], column: number, descending: boolean): SortState[] {
	const at = sort.findIndex((entry) => entry.column === column);
	if (at < 0) return [...sort, { column, descending }];
	return sort.map((entry, index) => (index === at ? { column, descending } : entry));
}

/** Where a column sits in the sort, and which way — for the arrow in its header. */
export function sortRank(sort: readonly SortState[], column: number): { position: number; descending: boolean } | null {
	const at = sort.findIndex((entry) => entry.column === column);
	const entry = at < 0 ? undefined : sort[at];
	return entry ? { position: at, descending: entry.descending } : null;
}

/**
 * Keeps a sort pointing at the column it was made on when the columns move.
 *
 * A sort names a column by its index in the document, so inserting, deleting or
 * moving a column silently re-points it at whatever now holds that index. With
 * one sort column that was a rare surprise; with a chain of them it is a
 * different table.
 */
export function remapSort(sort: readonly SortState[], move: (index: number) => number | null): SortState[] {
	const remapped: SortState[] = [];
	for (const entry of sort) {
		const column = move(entry.column);
		// A column that has gone takes its place in the chain with it, and a
		// duplicate would make the second one dead weight.
		if (column === null || remapped.some((kept) => kept.column === column)) continue;
		remapped.push({ column, descending: entry.descending });
	}
	return remapped;
}

/** The index a column ends up at once the column at `removed` is gone. */
export function afterDelete(removed: number): (index: number) => number | null {
	return (index) => (index === removed ? null : index > removed ? index - 1 : index);
}

/** The index a column ends up at once the column at `from` has moved to `to`. */
export function afterMove(from: number, to: number): (index: number) => number | null {
	return (index) => {
		if (index === from) return to;
		if (from < to) return index > from && index <= to ? index - 1 : index;
		return index >= to && index < from ? index + 1 : index;
	};
}

/** The index a column ends up at once a new column is inserted at `at`. */
export function afterInsert(at: number): (index: number) => number | null {
	return (index) => (index >= at ? index + 1 : index);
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
