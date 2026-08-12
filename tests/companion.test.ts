import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import {
	COMPANION_PLUGIN,
	companionOf,
	companionPath,
	emptyCompanion,
	isEmptyCompanion,
	parseCompanion,
	serializeCompanion,
} from '../src/companion.ts';
import { emptyViewState } from '../src/table/viewModel.ts';

describe('companionPath', () => {
	test('is the CSV’s own name with a suffix, so the two sort together', () => {
		assert.equal(companionPath('Books/reading.csv'), 'Books/reading.csv.formulas.json');
		// The whole name, extension included: `a.csv` and `a.tsv` are different
		// files and must not share one.
		assert.equal(companionPath('a.tsv'), 'a.tsv.formulas.json');
	});
});

describe('parseCompanion', () => {
	test('anything unreadable is no formulas rather than an error', () => {
		assert.deepEqual(parseCompanion('not json'), emptyCompanion());
		assert.deepEqual(parseCompanion(''), emptyCompanion());
		assert.deepEqual(parseCompanion('[]'), emptyCompanion());
		assert.deepEqual(parseCompanion('{"derived":"all of them"}'), emptyCompanion());
	});

	test('a derived column needs an id, a name and a formula', () => {
		const text = JSON.stringify({
			derived: [
				{ id: 'a', name: 'total', formula: '[price] * 2' },
				{ id: 'b', name: 'no formula' },
				{ name: 'no id', formula: '1' },
				{ id: 'a', name: 'same id twice', formula: '1' },
			],
		});
		assert.deepEqual(parseCompanion(text).derived, [{ id: 'a', name: 'total', formula: '[price] * 2' }]);
	});

	test('a formula that no longer parses is kept, not dropped', () => {
		// It shows its error and can be repaired. Dropping it would take the column
		// and the work in it away without saying so.
		const text = JSON.stringify({ derived: [{ id: 'a', name: 'x', formula: '[price] *' }] });
		assert.deepEqual(parseCompanion(text).derived, [{ id: 'a', name: 'x', formula: '[price] *' }]);
	});

	test('only real summaries survive, and “none” is not one worth keeping', () => {
		const text = JSON.stringify({ summaries: { a: 'sum', b: 'guess', c: 'none' } });
		assert.deepEqual(parseCompanion(text).summaries, { a: 'sum' });
	});

	test('a filter is any text, but an empty box is not a filter', () => {
		const text = JSON.stringify({ filters: { a: '> 80', b: '', c: '   ', d: 7 } });
		assert.deepEqual(parseCompanion(text).filters, { a: '> 80' });
	});

	test('a file edited by hand, without the plugin’s own keys, still reads', () => {
		assert.deepEqual(parseCompanion('{"derived":[{"id":"a","name":"x","formula":"1"}]}').derived, [
			{ id: 'a', name: 'x', formula: '1' },
		]);
	});
});

describe('serializeCompanion', () => {
	test('says whose file it is, and survives a round trip', () => {
		const companion = {
			derived: [{ id: 'a', name: 'total', formula: '[price] * [quantity]' }],
			summaries: { total: 'sum' as const },
			filters: { status: '= done or is empty' },
		};
		const text = serializeCompanion(companion);

		const body = JSON.parse(text) as { plugin: string };
		assert.equal(body.plugin, COMPANION_PLUGIN);
		assert.deepEqual(parseCompanion(text), companion);
		// A vault is usually in git: indented, and one line per formula.
		assert.equal(text.endsWith('\n'), true);
		assert.equal(text.includes('\n\t'), true);
	});
});

describe('when the file should exist at all', () => {
	test('nothing to say means no file', () => {
		assert.equal(isEmptyCompanion(emptyCompanion()), true);
		assert.equal(isEmptyCompanion({ derived: [], summaries: { a: 'sum' }, filters: {} }), false);
		assert.equal(isEmptyCompanion({ derived: [], summaries: {}, filters: { a: '> 80' } }), false);
		assert.equal(
			isEmptyCompanion({ derived: [{ id: 'a', name: 'x', formula: '1' }], summaries: {}, filters: {} }),
			false,
		);
	});

	test('companionOf takes only the three parts that belong in it', () => {
		const state = {
			...emptyViewState(),
			search: 'urgent',
			pinned: 2,
			filters: { a: 'x' },
			derived: [{ id: 'a', name: 'x', formula: '1' }],
			summaries: { a: 'sum' as const },
		};
		assert.deepEqual(companionOf(state), {
			derived: [{ id: 'a', name: 'x', formula: '1' }],
			summaries: { a: 'sum' },
			filters: { a: 'x' },
		});
	});

	test('companionOf copies, so the file’s contents cannot change under a pending write', () => {
		const state = { ...emptyViewState(), derived: [{ id: 'a', name: 'x', formula: '1' }] };
		const taken = companionOf(state);
		state.derived[0]!.formula = '2';
		assert.equal(taken.derived[0]?.formula, '1');
	});
});
