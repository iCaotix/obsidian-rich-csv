import type { ColumnType } from './csv/types.ts';
import { COLUMN_TYPES } from './csv/types.ts';
import { isSummary } from './table/summary.ts';
import type { ViewState } from './table/viewModel.ts';
import { emptyViewState } from './table/viewModel.ts';

/**
 * What the plugin remembers about a file, and where it keeps it.
 *
 * Nowhere near the CSV, is the answer. A sort order, a filter and a column
 * width are things about *looking* at the data; putting them in the file would
 * mean every glance at a table produces a diff, which is the failure this whole
 * plugin is arranged to avoid. They live in the plugin's own `data.json`,
 * keyed by vault path.
 *
 * The search box is deliberately **not** in here. A filter is a lens you set up
 * and keep; a search is a question you are asking right now, and finding it
 * still in the box a week later is a surprise, not a convenience.
 */

export interface RichCsvSettings {
	showRowNumbers: boolean;
	rememberViewState: boolean;
	confirmDestructive: boolean;
	defaultColumnWidth: number;
	preserveQuoteStyle: boolean;
}

export const DEFAULT_SETTINGS: RichCsvSettings = {
	showRowNumbers: true,
	rememberViewState: true,
	confirmDestructive: true,
	defaultColumnWidth: 160,
	preserveQuoteStyle: true,
};

/** A `ViewState` without the parts that should not outlive the tab. */
export type StoredViewState = Omit<ViewState, 'search'>;

export interface StoredData {
	settings: RichCsvSettings;
	files: Record<string, StoredViewState>;
}

/** How many files' settings to keep before the oldest are dropped. */
export const FILE_STATE_LIMIT = 200;

export function defaultData(): StoredData {
	return { settings: { ...DEFAULT_SETTINGS }, files: {} };
}

/**
 * Anything read back from `data.json` has been on disk, possibly through a sync
 * conflict, possibly written by an older version. It is parsed rather than
 * trusted: a bad value becomes the default instead of a crash in a view.
 */
export function parseData(raw: unknown): StoredData {
	const data = defaultData();
	if (!isRecord(raw)) return data;

	const settings = raw.settings;
	if (isRecord(settings)) {
		data.settings = {
			showRowNumbers: bool(settings.showRowNumbers, DEFAULT_SETTINGS.showRowNumbers),
			rememberViewState: bool(settings.rememberViewState, DEFAULT_SETTINGS.rememberViewState),
			confirmDestructive: bool(settings.confirmDestructive, DEFAULT_SETTINGS.confirmDestructive),
			defaultColumnWidth: clampWidth(settings.defaultColumnWidth),
			preserveQuoteStyle: bool(settings.preserveQuoteStyle, DEFAULT_SETTINGS.preserveQuoteStyle),
		};
	}

	const files = raw.files;
	if (isRecord(files)) {
		for (const [path, state] of Object.entries(files)) {
			data.files[path] = parseViewState(state);
		}
	}

	return data;
}

export function parseViewState(raw: unknown): StoredViewState {
	const state = toStored(emptyViewState());
	if (!isRecord(raw)) return state;

	// An array now, one object before 0.2.0. The old shape is still read, because
	// the alternative is every file somebody had sorted opening unsorted once.
	const sort = raw.sort;
	for (const entry of Array.isArray(sort) ? sort : [sort]) {
		if (!isRecord(entry) || typeof entry.column !== 'number' || entry.column < 0) continue;
		const column = Math.floor(entry.column);
		if (state.sort.some((kept) => kept.column === column)) continue;
		state.sort.push({ column, descending: entry.descending === true });
	}

	if (isRecord(raw.filters)) {
		for (const [key, value] of Object.entries(raw.filters)) {
			if (typeof value === 'string' && value !== '') state.filters[key] = value;
		}
	}

	if (typeof raw.pinned === 'number' && raw.pinned > 0) state.pinned = Math.floor(raw.pinned);

	if (isRecord(raw.types)) {
		for (const [key, value] of Object.entries(raw.types)) {
			if (isColumnType(value)) state.types[key] = value;
		}
	}

	if (isRecord(raw.widths)) {
		for (const [key, value] of Object.entries(raw.widths)) {
			if (typeof value === 'number' && Number.isFinite(value)) state.widths[key] = clampWidth(value);
		}
	}

	if (isRecord(raw.summaries)) {
		for (const [key, value] of Object.entries(raw.summaries)) {
			if (isSummary(value) && value !== 'none') state.summaries[key] = value;
		}
	}

	if (Array.isArray(raw.derived)) {
		for (const entry of raw.derived) {
			if (!isRecord(entry)) continue;
			const { id, name, formula } = entry;
			if (typeof id !== 'string' || !id || typeof name !== 'string' || typeof formula !== 'string') continue;
			if (state.derived.some((kept) => kept.id === id)) continue;
			// A formula that no longer parses is kept rather than dropped: the column
			// shows its error and can be fixed, which is better than the column
			// quietly disappearing along with the work that went into it.
			state.derived.push({ id, name: name.slice(0, MAX_NAME), formula: formula.slice(0, MAX_FORMULA) });
			if (state.derived.length >= MAX_DERIVED) break;
		}
	}

	return state;
}

/** Ceilings on what comes back off disk. Nothing sane is anywhere near them. */
const MAX_DERIVED = 32;
const MAX_NAME = 200;
export const MAX_FORMULA = 2000;

export function toStored(state: ViewState): StoredViewState {
	return {
		sort: state.sort.map((entry) => ({ ...entry })),
		filters: { ...state.filters },
		pinned: state.pinned,
		types: { ...state.types },
		widths: { ...state.widths },
		derived: state.derived.map((column) => ({ ...column })),
		summaries: { ...state.summaries },
	};
}

export function fromStored(stored: StoredViewState | undefined): ViewState {
	const state = emptyViewState();
	if (!stored) return state;
	return {
		search: '',
		sort: stored.sort.map((entry) => ({ ...entry })),
		filters: { ...stored.filters },
		pinned: stored.pinned,
		types: { ...stored.types },
		widths: { ...stored.widths },
		derived: stored.derived.map((column) => ({ ...column })),
		summaries: { ...stored.summaries },
	};
}

/** True when a state says nothing — worth not storing at all. */
export function isDefaultState(state: StoredViewState): boolean {
	return (
		state.sort.length === 0 &&
		state.pinned === 0 &&
		state.derived.length === 0 &&
		Object.keys(state.summaries).length === 0 &&
		Object.keys(state.filters).length === 0 &&
		Object.keys(state.types).length === 0 &&
		Object.keys(state.widths).length === 0
	);
}

/**
 * Drops the oldest entries once there are too many. Insertion order is the age
 * order, because a file's entry is deleted and re-added every time it is
 * written — so this is a least-recently-*saved* eviction, which for view state
 * is the same thing as least recently used.
 */
export function pruneFiles(files: Record<string, StoredViewState>, limit = FILE_STATE_LIMIT): void {
	const paths = Object.keys(files);
	for (let i = 0; i < paths.length - limit; i++) {
		const path = paths[i];
		if (path !== undefined) delete files[path];
	}
}

/** Follows a file that was renamed or moved, so its settings do not silently reset. */
export function renamePath(files: Record<string, StoredViewState>, from: string, to: string): boolean {
	const state = files[from];
	if (!state) return false;
	delete files[from];
	files[to] = state;
	return true;
}

export const MIN_COLUMN_WIDTH = 60;
export const MAX_COLUMN_WIDTH = 900;

export function clampWidth(value: unknown): number {
	if (typeof value !== 'number' || !Number.isFinite(value)) return DEFAULT_SETTINGS.defaultColumnWidth;
	return Math.round(Math.max(MIN_COLUMN_WIDTH, Math.min(MAX_COLUMN_WIDTH, value)));
}

function isColumnType(value: unknown): value is ColumnType {
	return typeof value === 'string' && (COLUMN_TYPES as readonly string[]).includes(value);
}

function bool(value: unknown, fallback: boolean): boolean {
	return typeof value === 'boolean' ? value : fallback;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}
