import type { CsvDocument } from '../csv/document.ts';
import { cellValue, columnCount, columnKey, headerValues } from '../csv/document.ts';
import type { ColumnType, Comparator, ResolvedType } from '../csv/types.ts';
import { comparator, inferColumnType } from '../csv/types.ts';
import type { CellTest } from './filter.ts';
import { compileFilter } from './filter.ts';
import type { Formula, FormulaValue } from './formula.ts';
import { FormulaError, evaluate, formatValue, parseFormula } from './formula.ts';
import type { Summary } from './summary.ts';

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
	/**
	 * Columns computed from the others, shown after them and never written.
	 *
	 * They are view state like everything else here: the formula lives in the
	 * plugin's own data, the CSV keeps exactly the columns it had, and another
	 * tool reading the same file sees no trace of them. That is the whole reason
	 * they are allowed to exist — see docs/decisions.md.
	 */
	derived: DerivedColumn[];
	/** Per-column summary shown in the footer, keyed by `columnKey`. */
	summaries: Record<string, Summary>;
}

export interface DerivedColumn {
	/** Generated, and the column's identity: a rename keeps its width and filter. */
	id: string;
	name: string;
	formula: string;
}

export function emptyViewState(): ViewState {
	return { sort: [], filters: {}, search: '', pinned: 0, types: {}, widths: {}, derived: [], summaries: {} };
}

export interface Column {
	/**
	 * Position in the table. For a file column this is its index in the document;
	 * a derived column takes the next index after the last of them, which is what
	 * lets everything that already worked in terms of an index — the sort, the
	 * pinning, the `data-col` in the DOM — go on doing so.
	 */
	index: number;
	/** The header cell's text. May be empty, may repeat. */
	name: string;
	/** The stable identity used for this column's saved settings. */
	key: string;
	type: ResolvedType;
	/** True when `type` came from the user rather than from inference. */
	overridden: boolean;
	/** Set when the column is computed. Absent for every column the file has. */
	computed?: ComputedColumn;
}

export interface ComputedColumn {
	id: string;
	source: string;
	/** The parsed formula, or null when it does not parse — `error` then says why. */
	formula: Formula | null;
	error: string | null;
}

/** The settings key of a derived column. A file column's key is its header text. */
export function derivedKey(id: string): string {
	return `=${id}`;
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
	/** Every cell's text, including the ones a formula produces. */
	values: TableValues;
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

	// The derived ones come after every column the file has, and their type is
	// inferred from what they compute — so a formula producing numbers gets a
	// numeric sort and right-aligned cells without being told to.
	state.derived.forEach((derived, position) => {
		const key = derivedKey(derived.id);
		const override = state.types[key];
		let formula: Formula | null = null;
		let error: string | null = null;
		try {
			formula = parseFormula(derived.formula);
		} catch (thrown) {
			error = thrown instanceof FormulaError ? thrown.message : 'That formula cannot be read.';
		}

		const column: Column = {
			index: width + position,
			name: derived.name,
			key,
			type: 'text',
			overridden: override !== undefined && override !== 'auto',
			computed: { id: derived.id, source: derived.formula, formula, error },
		};
		column.type =
			override && override !== 'auto' ? override : inferColumnType(derivedSample(doc, columns, column));
		columns.push(column);
	});

	return columns;
}

/** The body values of one column, header excluded — what inference looks at. */
function columnSample(doc: CsvDocument, index: number): string[] {
	const values: string[] = [];
	for (let row = HEADER_ROWS; row < doc.rows.length; row++) values.push(cellValue(doc, row, index));
	return values;
}

/** The same, for a column that has to be computed to be sampled. */
function derivedSample(doc: CsvDocument, before: readonly Column[], column: Column): string[] {
	const values = new TableValues(doc, [...before, column]);
	const sample: string[] = [];
	const last = Math.min(doc.rows.length, HEADER_ROWS + INFERENCE_SAMPLE);
	for (let row = HEADER_ROWS; row < last; row++) sample.push(values.text(row, column));
	return sample;
}

/** How many rows a derived column is computed over before its type is decided. */
const INFERENCE_SAMPLE = 200;

export function buildModel(doc: CsvDocument, state: ViewState): TableModel {
	const columns = buildColumns(doc, state);
	const values = new TableValues(doc, columns);
	const rows: number[] = [];
	for (let row = HEADER_ROWS; row < doc.rows.length; row++) rows.push(row);

	const visible = sortRows(doc, columns, state, filterRows(doc, columns, state, rows, values), values);
	return { columns, visible, total: rows.length, values };
}

/** The model of a view with no file in it yet. */
export function emptyModel(): TableModel {
	const doc: CsvDocument = {
		rows: [],
		delimiter: ',',
		eol: '\n',
		bom: false,
		trailingNewline: true,
		quoteStyle: 'minimal',
		warnings: [],
	};
	return { columns: [], visible: [], total: 0, values: new TableValues(doc, []) };
}

/** What a cell shows when its formula could not be worked out for that row. */
export const CELL_ERROR = '#error';

/**
 * Every cell's text, whether the file holds it or a formula produces it.
 *
 * Cached, because a filter and a sort each read every cell of every row and a
 * formula is not free. The cache is per model build, so it cannot go stale: the
 * model is rebuilt whenever the document or the view state changes, which is
 * exactly when a computed value could have changed.
 */
export class TableValues {
	private readonly doc: CsvDocument;
	private readonly columns: readonly Column[];
	private readonly cache = new Map<string, string>();
	/** Why a particular cell says `#error`, kept for its tooltip. */
	private readonly errors = new Map<string, string>();
	/** The columns being computed right now, so a formula cannot depend on itself. */
	private readonly active = new Set<string>();

	constructor(doc: CsvDocument, columns: readonly Column[]) {
		this.doc = doc;
		this.columns = columns;
	}

	text(row: number, column: Column): string {
		const computed = column.computed;
		if (!computed) return cellValue(this.doc, row, column.index);

		const id = `${row} ${column.key}`;
		const cached = this.cache.get(id);
		if (cached !== undefined) return cached;

		const text = this.compute(row, column, computed.formula, computed.error);
		this.cache.set(id, text);
		return text;
	}

	/** The message behind a `#error`, for the cell's tooltip. Null when there is none. */
	problem(row: number, column: Column): string | null {
		if (!column.computed) return null;
		if (column.computed.error) return column.computed.error;
		// Reading it is what fills in the message, if there is one to fill in.
		this.text(row, column);
		return this.errors.get(`${row} ${column.key}`) ?? null;
	}

	private compute(row: number, column: Column, formula: Formula | null, error: string | null): string {
		const id = `${row} ${column.key}`;
		if (!formula || error) return CELL_ERROR;
		if (this.active.has(column.key)) {
			this.errors.set(id, `“${column.name}” is computed from itself.`);
			return CELL_ERROR;
		}

		this.active.add(column.key);
		try {
			return formatValue(evaluate(formula, (name) => this.lookup(row, name)));
		} catch (thrown) {
			// First message wins. A cycle is noticed one level down and then reported
			// again on the way out as "the column it depends on failed", and the
			// specific explanation is the one worth showing.
			const message = thrown instanceof FormulaError ? thrown.message : 'That formula could not be worked out.';
			if (!this.errors.has(id)) this.errors.set(id, message);
			return CELL_ERROR;
		} finally {
			this.active.delete(column.key);
		}
	}

	/**
	 * A column by name, for a formula. Matched without regard to case or
	 * surrounding space, because a header that reads `Unit Price ` should not
	 * make `[unit price]` wrong — and the first match wins, since a file with two
	 * columns of the same name gives a formula no way to say which it meant.
	 */
	private lookup(row: number, name: string): FormulaValue {
		const wanted = name.trim().toLowerCase();
		const column = this.columns.find((candidate) => candidate.name.trim().toLowerCase() === wanted);
		if (!column) throw new FormulaError(`There is no column called “${name}”.`);
		const text = this.text(row, column);
		if (text === CELL_ERROR && column.computed) throw new FormulaError(`“${column.name}” could not be worked out.`);
		return text === '' ? null : text;
	}
}

export function filterRows(
	doc: CsvDocument,
	columns: readonly Column[],
	state: ViewState,
	rows: readonly number[],
	values: TableValues = new TableValues(doc, columns),
): number[] {
	const search = state.search.trim().toLowerCase();
	// Compiled once per column rather than once per cell: a filter box holds an
	// expression as often as a word now, and parsing it per row would be parsing
	// it a hundred thousand times.
	const filters: { column: Column; test: CellTest }[] = [];
	for (const column of columns) {
		const test = compileFilter(state.filters[column.key] ?? '').test;
		if (test) filters.push({ column, test });
	}

	if (!search && filters.length === 0) return [...rows];

	return rows.filter((row) => {
		// Column filters are an AND: each one narrows what the previous left.
		for (const filter of filters) {
			if (!filter.test(values.text(row, filter.column))) return false;
		}
		if (!search) return true;
		// The search is an OR across the row: a hit anywhere keeps it.
		for (const column of columns) {
			if (values.text(row, column).toLowerCase().includes(search)) return true;
		}
		return false;
	});
}

export function sortRows(
	doc: CsvDocument,
	columns: readonly Column[],
	state: ViewState,
	rows: readonly number[],
	values: TableValues = new TableValues(doc, columns),
): number[] {
	// A sort naming a column that is no longer there is skipped rather than
	// obeyed as far as it goes: the rest of the chain still means what it said.
	const keys: { column: Column; compare: Comparator }[] = [];
	for (const entry of state.sort) {
		const column = columns.find((candidate) => candidate.index === entry.column);
		if (column) keys.push({ column, compare: comparator(column.type, entry.descending) });
	}
	if (keys.length === 0) return [...rows];

	// Sorting a copy of the *indexes*, so the document is untouched, and falling
	// back to file order once every key has tied, so equal rows keep the order
	// they were written in rather than whichever one the engine happens to prefer.
	return [...rows].sort((a, b) => {
		for (const key of keys) {
			const result = key.compare(values.text(a, key.column), values.text(b, key.column));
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
	return activeFilters(state) > 0;
}

/**
 * How many column filters are hiding something. The search box is not one of
 * them — it is in front of you and says what it is doing, whereas a filter can
 * be hiding half the file from behind a collapsed filter row.
 *
 * A box holding an expression that cannot be read yet — `>` with nothing after
 * it — is not counted: nothing is being hidden, and the icon that lights up to
 * say "something is filtered" would be lying.
 */
export function activeFilters(state: ViewState): number {
	return Object.values(state.filters).filter((value) => compileFilter(value).test !== null).length;
}
