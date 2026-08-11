import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { comparator, inferColumnType, parseBoolean, parseDate, parseNumber } from '../src/csv/types.ts';

function sorted(values: string[], type: Parameters<typeof comparator>[0], descending = false): string[] {
	return [...values].sort(comparator(type, descending));
}

describe('parseNumber', () => {
	test('accepts what is unambiguously a number', () => {
		assert.equal(parseNumber('42'), 42);
		assert.equal(parseNumber('-1.5'), -1.5);
		assert.equal(parseNumber('  7 '), 7);
		assert.equal(parseNumber('.5'), 0.5);
		assert.equal(parseNumber('1e3'), 1000);
	});

	test('rejects what only looks like one', () => {
		// Thousands separators are locale-dependent and the file does not say which.
		assert.equal(parseNumber('1,234'), null);
		assert.equal(parseNumber('1.234,56'), null);
		assert.equal(parseNumber('€12'), null);
		assert.equal(parseNumber('12%'), null);
		assert.equal(parseNumber('1 - Pending'), null);
		assert.equal(parseNumber(''), null);
		assert.equal(parseNumber('NaN'), null);
	});
});

describe('parseDate', () => {
	test('accepts ISO 8601, with or without a time', () => {
		assert.equal(parseDate('2026-08-11'), Date.UTC(2026, 7, 11));
		assert.equal(parseDate('2026-08-11T14:30'), Date.UTC(2026, 7, 11, 14, 30));
		assert.equal(parseDate('2018-10-12T21:16:00'), Date.UTC(2018, 9, 12, 21, 16, 0));
	});

	test('accepts the dotted European form', () => {
		assert.equal(parseDate('11.08.2026'), Date.UTC(2026, 7, 11));
		assert.equal(parseDate('1.8.2026'), Date.UTC(2026, 7, 1));
	});

	test('refuses slash dates, because the file does not say which end is the month', () => {
		assert.equal(parseDate('01/02/2026'), null);
		assert.equal(parseDate('12/31/2026'), null);
	});

	test('refuses impossible dates', () => {
		assert.equal(parseDate('2026-13-01'), null);
		assert.equal(parseDate('2026-00-10'), null);
	});
});

describe('parseBoolean', () => {
	test('reads the usual spellings, either case', () => {
		assert.equal(parseBoolean('true'), true);
		assert.equal(parseBoolean('YES'), true);
		assert.equal(parseBoolean('n'), false);
		assert.equal(parseBoolean('False'), false);
	});

	test('and nothing else', () => {
		assert.equal(parseBoolean('1'), null);
		assert.equal(parseBoolean('x'), null);
		assert.equal(parseBoolean(''), null);
	});
});

describe('inferColumnType', () => {
	test('a column of numbers is a number column', () => {
		assert.equal(inferColumnType(['1', '2', '30']), 'number');
	});

	test('empty cells do not count against it', () => {
		assert.equal(inferColumnType(['1', '', '  ', '2']), 'number');
	});

	test('one stray value in ten does not', () => {
		assert.equal(inferColumnType(['1', '2', '3', '4', '5', '6', '7', '8', '9', 'n/a']), 'number');
	});

	test('but a column that is half numbers is text', () => {
		assert.equal(inferColumnType(['1', 'two', '3', 'four']), 'text');
	});

	test('dates win over numbers, years do not', () => {
		assert.equal(inferColumnType(['2026-08-11', '2018-10-12']), 'date');
		assert.equal(inferColumnType(['1954', '2011', '1999']), 'number');
	});

	test('an empty column is text', () => {
		assert.equal(inferColumnType([]), 'text');
		assert.equal(inferColumnType(['', '']), 'text');
	});

	test('the vault case: a hand-numbered status column is text', () => {
		assert.equal(inferColumnType(['1 - Pending search', '2 - Not found', '3 - Done']), 'text');
	});
});

describe('comparator', () => {
	test('numbers sort as numbers, not as strings', () => {
		assert.deepEqual(sorted(['10', '9', '100'], 'number'), ['9', '10', '100']);
		assert.deepEqual(sorted(['10', '9', '100'], 'number', true), ['100', '10', '9']);
	});

	test('dates sort chronologically', () => {
		assert.deepEqual(sorted(['2026-01-05', '2025-12-31'], 'date'), ['2025-12-31', '2026-01-05']);
	});

	test('text sorts naturally, so Note 9 comes before Note 10', () => {
		assert.deepEqual(sorted(['Note 10', 'Note 9'], 'text'), ['Note 9', 'Note 10']);
	});

	test('text sorts case-insensitively', () => {
		assert.deepEqual(sorted(['banana', 'Apple'], 'text'), ['Apple', 'banana']);
	});

	test('empty cells sink to the bottom in both directions', () => {
		assert.deepEqual(sorted(['2', '', '1'], 'number'), ['1', '2', '']);
		assert.deepEqual(sorted(['2', '', '1'], 'number', true), ['2', '1', '']);
	});

	test('a value that does not fit the type sorts after the ones that do', () => {
		assert.deepEqual(sorted(['3', 'later', '1'], 'number'), ['1', '3', 'later']);
	});

	test('booleans sort false before true', () => {
		assert.deepEqual(sorted(['yes', 'no'], 'boolean'), ['no', 'yes']);
	});
});
