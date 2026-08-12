import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import {
	DEFAULT_SETTINGS,
	MAX_COLUMN_WIDTH,
	MIN_COLUMN_WIDTH,
	fromStored,
	isDefaultState,
	parseData,
	parseViewState,
	pruneFiles,
	renamePath,
	toStored,
} from '../src/state.ts';
import type { StoredViewState } from '../src/state.ts';
import { emptyViewState } from '../src/table/viewModel.ts';

describe('parseData', () => {
	test('anything unrecognisable becomes the defaults', () => {
		assert.deepEqual(parseData(null).settings, DEFAULT_SETTINGS);
		assert.deepEqual(parseData('nonsense').settings, DEFAULT_SETTINGS);
		assert.deepEqual(parseData([]).files, {});
	});

	test('reads the settings it knows and defaults the rest', () => {
		const data = parseData({ settings: { showRowNumbers: false, defaultColumnWidth: 'wide' } });
		assert.equal(data.settings.showRowNumbers, false);
		assert.equal(data.settings.defaultColumnWidth, DEFAULT_SETTINGS.defaultColumnWidth);
		assert.equal(data.settings.confirmDestructive, true);
	});

	test('carries the per-file states across', () => {
		const data = parseData({ files: { 'a.csv': { pinned: 2 } } });
		assert.equal(data.files['a.csv']?.pinned, 2);
	});
});

describe('parseViewState', () => {
	test('an unusable sort is no sort', () => {
		assert.deepEqual(parseViewState({ sort: { column: -1 } }).sort, []);
		assert.deepEqual(parseViewState({ sort: 'desc' }).sort, []);
		assert.deepEqual(parseViewState({ sort: [{ column: 0 }, 'nonsense'] }).sort, [{ column: 0, descending: false }]);
	});

	test('a sort written by 0.1.x is still read', () => {
		// One object, not a list. Files people had sorted stay sorted across the
		// upgrade rather than opening in file order once.
		assert.deepEqual(parseViewState({ sort: { column: 3 } }).sort, [{ column: 3, descending: false }]);
	});

	test('a chain keeps its order, and no column twice', () => {
		const raw = { sort: [{ column: 2, descending: true }, { column: 0 }, { column: 2 }] };
		assert.deepEqual(parseViewState(raw).sort, [
			{ column: 2, descending: true },
			{ column: 0, descending: false },
		]);
	});

	test('empty filters are dropped rather than stored', () => {
		assert.deepEqual(parseViewState({ filters: { a: '', b: 'x', c: 7 } }).filters, { b: 'x' });
	});

	test('only real column types survive', () => {
		assert.deepEqual(parseViewState({ types: { a: 'number', b: 'colour' } }).types, { a: 'number' });
	});

	test('a derived column needs an id, a name and a formula', () => {
		const raw = {
			derived: [
				{ id: 'a', name: 'total', formula: '[price] * 2' },
				{ id: 'b', name: 'no formula' },
				{ name: 'no id', formula: '1' },
				{ id: 'a', name: 'same id twice', formula: '1' },
			],
		};
		assert.deepEqual(parseViewState(raw).derived, [{ id: 'a', name: 'total', formula: '[price] * 2' }]);
	});

	test('a formula that no longer parses is kept, not dropped', () => {
		// It shows its error and can be repaired. Dropping it would take the column
		// and the work in it away without saying so.
		assert.deepEqual(parseViewState({ derived: [{ id: 'a', name: 'x', formula: '[price] *' }] }).derived, [
			{ id: 'a', name: 'x', formula: '[price] *' },
		]);
	});

	test('widths are clamped to something usable', () => {
		const state = parseViewState({ widths: { a: 5, b: 5000, c: 200 } });
		assert.equal(state.widths['a'], MIN_COLUMN_WIDTH);
		assert.equal(state.widths['b'], MAX_COLUMN_WIDTH);
		assert.equal(state.widths['c'], 200);
	});
});

describe('what is kept and what is not', () => {
	test('the search box is not remembered — it is a question, not a setting', () => {
		const stored = toStored({ ...emptyViewState(), search: 'urgent', pinned: 1 });
		assert.equal('search' in stored, false);
		assert.equal(fromStored(stored).search, '');
		assert.equal(fromStored(stored).pinned, 1);
	});

	test('nothing stored means the default state', () => {
		assert.deepEqual(fromStored(undefined), emptyViewState());
	});

	test('a state that says nothing is recognised as saying nothing', () => {
		assert.equal(isDefaultState(toStored(emptyViewState())), true);
		assert.equal(isDefaultState(toStored({ ...emptyViewState(), pinned: 1 })), false);
		assert.equal(
			isDefaultState(toStored({ ...emptyViewState(), derived: [{ id: 'a', name: 'x', formula: '1' }] })),
			false,
		);
		// Not stored, so it cannot make a state worth storing.
		assert.equal(isDefaultState(toStored({ ...emptyViewState(), search: 'x' })), true);
	});
});

describe('housekeeping', () => {
	function files(count: number): Record<string, StoredViewState> {
		const out: Record<string, StoredViewState> = {};
		for (let i = 0; i < count; i++) out[`file-${i}.csv`] = toStored(emptyViewState());
		return out;
	}

	test('pruneFiles drops the oldest entries first', () => {
		const stored = files(5);
		pruneFiles(stored, 3);
		assert.deepEqual(Object.keys(stored), ['file-2.csv', 'file-3.csv', 'file-4.csv']);
	});

	test('pruneFiles under the limit changes nothing', () => {
		const stored = files(2);
		pruneFiles(stored, 3);
		assert.equal(Object.keys(stored).length, 2);
	});

	test('renamePath follows a moved file', () => {
		const stored: Record<string, StoredViewState> = {
			'old.csv': toStored({ ...emptyViewState(), pinned: 2 }),
		};
		assert.equal(renamePath(stored, 'old.csv', 'new.csv'), true);
		assert.equal(stored['new.csv']?.pinned, 2);
		assert.equal('old.csv' in stored, false);
	});

	test('renaming a file nothing was stored for is not an error', () => {
		assert.equal(renamePath({}, 'a.csv', 'b.csv'), false);
	});
});
