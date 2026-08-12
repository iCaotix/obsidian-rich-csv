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

	test('formulas, summaries and filters in an old data.json are set aside for their file', () => {
		// They used to live here. They are lifted out so the next open of that CSV
		// writes them beside it, and are not stored under `files` any more.
		const data = parseData({
			files: {
				'a.csv': {
					pinned: 1,
					derived: [{ id: 'x', name: 'total', formula: '[price] * 2' }],
					summaries: { price: 'sum' },
					filters: { status: 'done' },
				},
				'b.csv': { pinned: 2 },
			},
		});
		assert.deepEqual(data.legacy['a.csv'], {
			derived: [{ id: 'x', name: 'total', formula: '[price] * 2' }],
			summaries: { price: 'sum' },
			filters: { status: 'done' },
		});
		assert.equal('b.csv' in data.legacy, false);
		assert.equal('derived' in (data.files['a.csv'] ?? {}), false);
		assert.equal('filters' in (data.files['a.csv'] ?? {}), false);
	});

	test('a file with nothing but a filter is still carried out of data.json', () => {
		// The commonest shape by far in a data.json written before filters moved:
		// no formula, no summary, one filter box with a word in it.
		const data = parseData({ files: { 'a.csv': { filters: { status: 'done' } } } });
		assert.deepEqual(data.legacy['a.csv']?.filters, { status: 'done' });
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

	test('the filters are not stored here any more, whatever a file says', () => {
		assert.equal('filters' in parseViewState({ filters: { a: 'x' } }), false);
	});

	test('only real column types survive', () => {
		assert.deepEqual(parseViewState({ types: { a: 'number', b: 'colour' } }).types, { a: 'number' });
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

	test('formulas and summaries are not stored here — they have their own file', () => {
		const stored = toStored({
			...emptyViewState(),
			derived: [{ id: 'a', name: 'x', formula: '1' }],
			summaries: { price: 'sum' },
		});
		assert.equal('derived' in stored, false);
		assert.equal('summaries' in stored, false);
		assert.deepEqual(fromStored(stored).derived, []);
	});

	test('a state that says nothing is recognised as saying nothing', () => {
		assert.equal(isDefaultState(toStored(emptyViewState())), true);
		assert.equal(isDefaultState(toStored({ ...emptyViewState(), pinned: 1 })), false);
		// Neither of these is stored here, so neither can make a state worth storing.
		assert.equal(isDefaultState(toStored({ ...emptyViewState(), search: 'x' })), true);
		assert.equal(
			isDefaultState(toStored({ ...emptyViewState(), derived: [{ id: 'a', name: 'x', formula: '1' }] })),
			true,
		);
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
