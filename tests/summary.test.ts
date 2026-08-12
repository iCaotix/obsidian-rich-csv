import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import type { Summary } from '../src/table/summary.ts';
import { SUMMARIES, SUMMARY_NAMES, isSummary, summarize } from '../src/table/summary.ts';

const PRICES = ['2.5', '12', '', '5', 'n/a'];

function value(kind: Summary, values: readonly string[] = PRICES): string {
	return summarize(kind, values)?.value ?? '';
}

describe('counting', () => {
	test('counts rows, values, empties and uniques', () => {
		assert.equal(value('count'), '5');
		assert.equal(value('filled'), '4');
		assert.equal(value('empty'), '1');
		assert.equal(value('unique'), '4');
	});

	test('unique ignores the space around a value but not its case', () => {
		assert.equal(value('unique', ['done', ' done', 'Done']), '2');
	});

	test('percentages are of every row, filtered or not', () => {
		assert.equal(value('percentFilled'), '80%');
		assert.equal(value('percentEmpty'), '20%');
		assert.equal(value('percentFilled', ['a', '', '']), '33.3%');
	});

	test('a column with no rows at all has nothing to be a percentage of', () => {
		assert.equal(value('percentFilled', []), '—');
		assert.equal(value('count', []), '0');
	});
});

describe('numbers', () => {
	test('sum, average, median and the extremes skip what is not a number', () => {
		// 2.5 + 12 + 5, over three values rather than five.
		assert.equal(value('sum'), '19.5');
		assert.equal(value('average'), '6.5');
		assert.equal(value('median'), '5');
		assert.equal(value('min'), '2.5');
		assert.equal(value('max'), '12');
		assert.equal(value('range'), '9.5');
	});

	test('an average is not shown to fifteen digits', () => {
		// 10/3 is 3.3333333333333335, which suggests a precision the data has not got.
		assert.equal(value('average', ['1', '3', '6']), '3.3333');
	});

	test('the median of an even count is the middle pair’s average', () => {
		assert.equal(value('median', ['1', '2', '3', '10']), '2.5');
	});

	test('a column with nothing numeric in it says so rather than showing zero', () => {
		// Zero would be a fact about the data, and there is no such fact here.
		assert.equal(value('sum', ['a', 'b']), '—');
		assert.equal(value('average', ['', '']), '—');
	});
});

describe('the shape of a summary', () => {
	test('none is nothing at all', () => {
		assert.equal(summarize('none', PRICES), null);
	});

	test('every kind has a menu name and a short one', () => {
		for (const kind of SUMMARIES) {
			assert.equal(typeof SUMMARY_NAMES[kind], 'string');
			if (kind === 'none') continue;
			const result = summarize(kind, PRICES);
			assert.ok(result && result.label !== '', `${kind} has a label`);
		}
	});

	test('only the kinds that exist are read back off disk', () => {
		assert.equal(isSummary('sum'), true);
		assert.equal(isSummary('mode'), false);
		assert.equal(isSummary(7), false);
	});
});
