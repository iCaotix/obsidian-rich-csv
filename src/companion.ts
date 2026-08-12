import type { Summary } from './table/summary.ts';
import { isSummary } from './table/summary.ts';
import type { DerivedColumn } from './table/viewModel.ts';

/**
 * The companion file: `books.csv` → `books.csv.formulas.json`, beside it.
 *
 * Everything else the plugin remembers about a file — the sort, the filters, the
 * widths — is a lens you happen to be looking through, and lives in the plugin's
 * own `data.json`. A formula is not that. It is work: something written, worth
 * keeping, and worth taking with the file when the file is copied, synced to
 * another vault or committed to git. Held in `data.json` it was invisible,
 * unbackupable and lost the moment the plugin was reinstalled.
 *
 * So it travels with the CSV instead, in a file named after it, which is also
 * why the file names the plugin it belongs to: something else finding a
 * `.formulas.json` in a vault should be able to tell what put it there.
 *
 * The summaries ride along because they are the same kind of thing — a decision
 * about how to read this file's columns, not about how this pane is arranged —
 * and because a file that had both would otherwise keep half of itself in each
 * place.
 *
 * It exists only when there is something in it. The first formula creates it and
 * removing the last one deletes it, so a CSV that never had a formula never
 * grows a second file next to it.
 */

export const COMPANION_SUFFIX = '.formulas.json';

/** Written into the file so anything that finds one knows whose it is. */
export const COMPANION_PLUGIN = 'rich-csv';

/** Bumped only for a change the reader below could not otherwise survive. */
export const COMPANION_FORMAT = 1;

export interface Companion {
	derived: DerivedColumn[];
	summaries: Record<string, Summary>;
}

export function emptyCompanion(): Companion {
	return { derived: [], summaries: {} };
}

export function companionPath(csvPath: string): string {
	return `${csvPath}${COMPANION_SUFFIX}`;
}

/** True when there is nothing worth a file on disk — which is when it is deleted. */
export function isEmptyCompanion(companion: Companion): boolean {
	return companion.derived.length === 0 && Object.keys(companion.summaries).length === 0;
}

export function companionOf(state: Companion): Companion {
	return { derived: state.derived.map((column) => ({ ...column })), summaries: { ...state.summaries } };
}

/**
 * The file is in the vault, so it can be edited by hand, merged badly by a sync
 * or written by a version that knew more than this one. It is parsed rather than
 * trusted: anything unusable is dropped and the rest still opens.
 */
export function parseCompanion(text: string): Companion {
	try {
		return readCompanion(JSON.parse(text));
	} catch {
		return emptyCompanion();
	}
}

/**
 * The same reader, over an object rather than text. Old `data.json` entries used
 * these two keys under this spelling, which is what makes migrating one a matter
 * of handing its entry to this function.
 */
export function readCompanion(raw: unknown): Companion {
	const companion = emptyCompanion();
	if (!isRecord(raw)) return companion;

	if (Array.isArray(raw.derived)) {
		for (const entry of raw.derived) {
			if (!isRecord(entry)) continue;
			const { id, name, formula } = entry;
			if (typeof id !== 'string' || !id || typeof name !== 'string' || typeof formula !== 'string') continue;
			if (companion.derived.some((kept) => kept.id === id)) continue;
			// A formula that no longer parses is kept rather than dropped: the column
			// shows its error and can be fixed, which is better than the column
			// quietly disappearing along with the work that went into it.
			companion.derived.push({ id, name: name.slice(0, MAX_NAME), formula: formula.slice(0, MAX_FORMULA) });
			if (companion.derived.length >= MAX_DERIVED) break;
		}
	}

	if (isRecord(raw.summaries)) {
		for (const [key, value] of Object.entries(raw.summaries)) {
			if (isSummary(value) && value !== 'none') companion.summaries[key] = value;
		}
	}

	return companion;
}

/** Ceilings on what comes back off disk. Nothing sane is anywhere near them. */
const MAX_DERIVED = 32;
const MAX_NAME = 200;
export const MAX_FORMULA = 2000;

/**
 * Indented, with a trailing newline: this file sits in a vault that is probably
 * in git, and a one-line JSON blob makes every formula change a diff of the
 * whole file.
 */
export function serializeCompanion(companion: Companion): string {
	const body = {
		plugin: COMPANION_PLUGIN,
		format: COMPANION_FORMAT,
		derived: companion.derived,
		summaries: companion.summaries,
	};
	return `${JSON.stringify(body, null, '\t')}\n`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}
