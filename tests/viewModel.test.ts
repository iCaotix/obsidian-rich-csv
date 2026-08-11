import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { parseCsv } from '../src/csv/parse.ts';
import { serializeCsv } from '../src/csv/serialize.ts';
import type { ViewState } from '../src/table/viewModel.ts';
import {
	buildColumns,
	buildModel,
	emptyViewState,
	isFiltering,
	nextSort,
	sortedOrder,
} from '../src/table/viewModel.ts';

const FILE = ['title,year,status', 'Zulu,1964,3 - Done', 'Alpha,2011,1 - Pending', 'Mike,,2 - Not found', ''].join(
	'\n',
);

function state(parts: Partial<ViewState> = {}): ViewState {
	return { ...emptyViewState(), ...parts };
}

describe('buildColumns', () => {
	test('names and types every column', () => {
		const columns = buildColumns(parseCsv(FILE), state());
		assert.deepEqual(
			columns.map((column) => column.name),
			['title', 'year', 'status'],
		);
		assert.deepEqual(
			columns.map((column) => column.type),
			['text', 'number', 'text'],
		);
	});

	test('the header row is not part of the data it infers from', () => {
		// Were the header included, `year` would be a column with a word in it.
		assert.equal(buildColumns(parseCsv('year\n1\n2\n'), state()).at(0)?.type, 'number');
	});

	test('an override beats inference and says so', () => {
		const columns = buildColumns(parseCsv(FILE), state({ types: { year: 'text' } }));
		assert.equal(columns[1]?.type, 'text');
		assert.equal(columns[1]?.overridden, true);
	});

	test('an explicit "auto" is not an override', () => {
		const columns = buildColumns(parseCsv(FILE), state({ types: { year: 'auto' } }));
		assert.equal(columns[1]?.type, 'number');
		assert.equal(columns[1]?.overridden, false);
	});
});

describe('buildModel', () => {
	test('the header is never one of the rows', () => {
		const model = buildModel(parseCsv(FILE), state());
		assert.deepEqual(model.visible, [1, 2, 3]);
		assert.equal(model.total, 3);
	});

	test('sorting reorders the indexes and not the document', () => {
		const doc = parseCsv(FILE);
		const model = buildModel(doc, state({ sort: { column: 0, descending: false } }));
		assert.deepEqual(model.visible, [2, 3, 1]);
		assert.equal(serializeCsv(doc), FILE);
	});

	test('a number column sorts as numbers, with the empty cell last either way', () => {
		const doc = parseCsv(FILE);
		assert.deepEqual(buildModel(doc, state({ sort: { column: 1, descending: false } })).visible, [1, 2, 3]);
		assert.deepEqual(buildModel(doc, state({ sort: { column: 1, descending: true } })).visible, [2, 1, 3]);
	});

	test('equal values keep the order they have in the file', () => {
		const doc = parseCsv('n,v\na,1\nb,1\nc,1\n');
		assert.deepEqual(buildModel(doc, state({ sort: { column: 1, descending: true } })).visible, [1, 2, 3]);
	});

	test('a column filter narrows, and is case-insensitive', () => {
		const doc = parseCsv(FILE);
		assert.deepEqual(buildModel(doc, state({ filters: { status: 'done' } })).visible, [1]);
	});

	test('two column filters are an AND', () => {
		const doc = parseCsv(FILE);
		assert.deepEqual(buildModel(doc, state({ filters: { status: 'o', title: 'Zulu' } })).visible, [1]);
	});

	test('the search is an OR across the whole row', () => {
		const doc = parseCsv(FILE);
		assert.deepEqual(buildModel(doc, state({ search: '2011' })).visible, [2]);
		assert.deepEqual(buildModel(doc, state({ search: 'alpha' })).visible, [2]);
	});

	test('search and filters compose', () => {
		const doc = parseCsv(FILE);
		assert.deepEqual(buildModel(doc, state({ search: 'o', filters: { title: 'Mike' } })).visible, [3]);
	});

	test('filtering leaves the total alone, so the status bar can say "1 of 3"', () => {
		const model = buildModel(parseCsv(FILE), state({ search: 'zulu' }));
		assert.equal(model.visible.length, 1);
		assert.equal(model.total, 3);
	});

	test('sorting on a column that is no longer there is ignored', () => {
		const model = buildModel(parseCsv(FILE), state({ sort: { column: 9, descending: false } }));
		assert.deepEqual(model.visible, [1, 2, 3]);
	});

	test('a file with only a header has no rows and does not throw', () => {
		const model = buildModel(parseCsv('a,b\n'), state({ sort: { column: 0, descending: true } }));
		assert.deepEqual(model.visible, []);
	});

	test('an empty file has no columns either', () => {
		assert.deepEqual(buildModel(parseCsv(''), state()).columns, []);
	});
});

describe('sortedOrder', () => {
	test('is every body row in the sort’s order', () => {
		const doc = parseCsv(FILE);
		assert.deepEqual(sortedOrder(doc, state({ sort: { column: 0, descending: false } })), [2, 3, 1]);
	});

	test('ignores the filters, so no row is ever left out of it', () => {
		// This is what stops "write the sort" from deleting what the filter hides.
		const doc = parseCsv(FILE);
		const filtered = state({ sort: { column: 0, descending: false }, filters: { status: 'done' } });
		assert.equal(buildModel(doc, filtered).visible.length, 1);
		assert.deepEqual(sortedOrder(doc, filtered), [2, 3, 1]);
	});

	test('without a sort it is simply file order', () => {
		assert.deepEqual(sortedOrder(parseCsv(FILE), state()), [1, 2, 3]);
	});

	test('and it does not touch the document', () => {
		const doc = parseCsv(FILE);
		sortedOrder(doc, state({ sort: { column: 1, descending: true } }));
		assert.equal(serializeCsv(doc), FILE);
	});
});

describe('nextSort', () => {
	test('cycles ascending, descending, off', () => {
		assert.deepEqual(nextSort(null, 2), { column: 2, descending: false });
		assert.deepEqual(nextSort({ column: 2, descending: false }, 2), { column: 2, descending: true });
		assert.equal(nextSort({ column: 2, descending: true }, 2), null);
	});

	test('and starts over on a different column', () => {
		assert.deepEqual(nextSort({ column: 2, descending: true }, 0), { column: 0, descending: false });
	});
});

describe('isFiltering', () => {
	test('is true when something is being hidden', () => {
		assert.equal(isFiltering(state()), false);
		assert.equal(isFiltering(state({ search: 'x' })), true);
		assert.equal(isFiltering(state({ filters: { a: 'x' } })), true);
		assert.equal(isFiltering(state({ filters: { a: '  ' } })), false);
		// A sort hides nothing.
		assert.equal(isFiltering(state({ sort: { column: 0, descending: true } })), false);
	});
});
