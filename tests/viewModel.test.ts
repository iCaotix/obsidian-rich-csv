import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { parseCsv } from '../src/csv/parse.ts';
import { serializeCsv } from '../src/csv/serialize.ts';
import type { SortState, ViewState } from '../src/table/viewModel.ts';
import {
	addToSort,
	afterDelete,
	afterInsert,
	afterMove,
	buildColumns,
	buildModel,
	emptyViewState,
	isFiltering,
	nextSort,
	remapSort,
	sortRank,
	sortedOrder,
} from '../src/table/viewModel.ts';

const FILE = ['title,year,status', 'Zulu,1964,3 - Done', 'Alpha,2011,1 - Pending', 'Mike,,2 - Not found', ''].join(
	'\n',
);

function state(parts: Partial<ViewState> = {}): ViewState {
	return { ...emptyViewState(), ...parts };
}

/** `by(0)` is column 0 ascending; `by(0, 2)` is column 0 then column 2, both ascending. */
function by(...columns: number[]): SortState[] {
	return columns.map((column) => ({ column, descending: false }));
}

function desc(column: number): SortState {
	return { column, descending: true };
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
		const model = buildModel(doc, state({ sort: by(0) }));
		assert.deepEqual(model.visible, [2, 3, 1]);
		assert.equal(serializeCsv(doc), FILE);
	});

	test('a number column sorts as numbers, with the empty cell last either way', () => {
		const doc = parseCsv(FILE);
		assert.deepEqual(buildModel(doc, state({ sort: by(1) })).visible, [1, 2, 3]);
		assert.deepEqual(buildModel(doc, state({ sort: [desc(1)] })).visible, [2, 1, 3]);
	});

	test('equal values keep the order they have in the file', () => {
		const doc = parseCsv('n,v\na,1\nb,1\nc,1\n');
		assert.deepEqual(buildModel(doc, state({ sort: [desc(1)] })).visible, [1, 2, 3]);
	});

	test('a second sort column breaks the first one’s ties, and only those', () => {
		//        row 1     row 2     row 3     row 4
		const doc = parseCsv('team,score\nb,2\na,1\nb,1\na,2\n');
		assert.deepEqual(buildModel(doc, state({ sort: by(0, 1) })).visible, [2, 4, 3, 1]);
		assert.deepEqual(buildModel(doc, state({ sort: [{ column: 0, descending: false }, desc(1)] })).visible, [
			4, 2, 1, 3,
		]);
		// Reversing the pair is a different question and a different answer.
		assert.deepEqual(buildModel(doc, state({ sort: by(1, 0) })).visible, [2, 3, 4, 1]);
	});

	test('each column in the chain sorts by its own type', () => {
		// Text in the first column, numbers in the second: 9 before 10, not after.
		const doc = parseCsv('team,score\na,10\na,9\nb,10\n');
		assert.deepEqual(buildModel(doc, state({ sort: by(0, 1) })).visible, [2, 1, 3]);
	});

	test('a column that has gone is dropped from the chain, not the whole sort', () => {
		const doc = parseCsv(FILE);
		assert.deepEqual(buildModel(doc, state({ sort: [{ column: 9, descending: false }, ...by(0)] })).visible, [
			2, 3, 1,
		]);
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
		const model = buildModel(parseCsv(FILE), state({ sort: by(9) }));
		assert.deepEqual(model.visible, [1, 2, 3]);
	});

	test('a file with only a header has no rows and does not throw', () => {
		const model = buildModel(parseCsv('a,b\n'), state({ sort: [desc(0)] }));
		assert.deepEqual(model.visible, []);
	});

	test('an empty file has no columns either', () => {
		assert.deepEqual(buildModel(parseCsv(''), state()).columns, []);
	});
});

describe('sortedOrder', () => {
	test('is every body row in the sort’s order', () => {
		const doc = parseCsv(FILE);
		assert.deepEqual(sortedOrder(doc, state({ sort: by(0) })), [2, 3, 1]);
	});

	test('ignores the filters, so no row is ever left out of it', () => {
		// This is what stops "write the sort" from deleting what the filter hides.
		const doc = parseCsv(FILE);
		const filtered = state({ sort: by(0), filters: { status: 'done' } });
		assert.equal(buildModel(doc, filtered).visible.length, 1);
		assert.deepEqual(sortedOrder(doc, filtered), [2, 3, 1]);
	});

	test('without a sort it is simply file order', () => {
		assert.deepEqual(sortedOrder(parseCsv(FILE), state()), [1, 2, 3]);
	});

	test('and it does not touch the document', () => {
		const doc = parseCsv(FILE);
		sortedOrder(doc, state({ sort: [desc(1)] }));
		assert.equal(serializeCsv(doc), FILE);
	});

	test('writes the whole chain, not just its first column', () => {
		const doc = parseCsv('team,score\nb,2\na,1\nb,1\na,2\n');
		assert.deepEqual(sortedOrder(doc, state({ sort: by(0, 1) })), [2, 4, 3, 1]);
	});
});

describe('nextSort', () => {
	test('a plain click cycles ascending, descending, off', () => {
		assert.deepEqual(nextSort([], 2), by(2));
		assert.deepEqual(nextSort(by(2), 2), [desc(2)]);
		assert.deepEqual(nextSort([desc(2)], 2), []);
	});

	test('and starts over on a different column, replacing what was there', () => {
		assert.deepEqual(nextSort([desc(2)], 0), by(0));
		assert.deepEqual(nextSort(by(2, 3), 0), by(0));
	});

	test('a plain click on one column of a chain takes over the whole sort', () => {
		// Not a cycle: the column is in the sort, but it is not *the* sort, so the
		// first click means "sort by this" rather than "and now the other way".
		assert.deepEqual(nextSort(by(2, 3), 3), by(3));
	});

	test('shift appends, then reverses, then removes', () => {
		assert.deepEqual(nextSort(by(2), 3, true), by(2, 3));
		assert.deepEqual(nextSort(by(2, 3), 3, true), [{ column: 2, descending: false }, desc(3)]);
		assert.deepEqual(nextSort([{ column: 2, descending: false }, desc(3)], 3, true), by(2));
	});

	test('shift on nothing is the same as a click', () => {
		assert.deepEqual(nextSort([], 1, true), by(1));
	});

	test('a column is never in the chain twice', () => {
		assert.deepEqual(nextSort(by(1, 2), 1, true), [desc(1), { column: 2, descending: false }]);
		assert.deepEqual(addToSort(by(1, 2), 2, true), [{ column: 1, descending: false }, desc(2)]);
	});
});

describe('sortRank', () => {
	test('says where a column sits and which way it goes', () => {
		assert.deepEqual(sortRank(by(4, 1), 1), { position: 1, descending: false });
		assert.deepEqual(sortRank([desc(4)], 4), { position: 0, descending: true });
		assert.equal(sortRank(by(4), 1), null);
	});
});

describe('remapSort', () => {
	test('a deleted column leaves the chain and the rest keep their new indexes', () => {
		assert.deepEqual(remapSort(by(0, 2, 3), afterDelete(2)), by(0, 2));
		assert.deepEqual(remapSort([desc(3)], afterDelete(0)), [desc(2)]);
	});

	test('a moved column takes its place in the chain with it', () => {
		// 0,1,2,3 with 3 moved to the front: the sort on 3 becomes a sort on 0.
		assert.deepEqual(remapSort(by(3, 1), afterMove(3, 0)), by(0, 2));
		// And the other direction: 0 moved to the end.
		assert.deepEqual(remapSort(by(0, 1), afterMove(0, 3)), by(3, 0));
	});

	test('an inserted column pushes the ones after it along', () => {
		assert.deepEqual(remapSort(by(0, 2), afterInsert(1)), by(0, 3));
	});

	test('two entries that would land on the same column keep only the first', () => {
		// None of the three maps above can produce this — a move is a permutation,
		// an insert is injective, a delete removes exactly one entry — but "a column
		// appears in the chain once" is enforced here rather than assumed.
		assert.deepEqual(
			remapSort(by(1, 2), () => 0),
			by(0),
		);
	});
});

describe('isFiltering', () => {
	test('is true when something is being hidden', () => {
		assert.equal(isFiltering(state()), false);
		assert.equal(isFiltering(state({ search: 'x' })), true);
		assert.equal(isFiltering(state({ filters: { a: 'x' } })), true);
		assert.equal(isFiltering(state({ filters: { a: '  ' } })), false);
		// A sort hides nothing.
		assert.equal(isFiltering(state({ sort: [desc(0), desc(1)] })), false);
	});
});
