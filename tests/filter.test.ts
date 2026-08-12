import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { compileFilter } from '../src/table/filter.ts';

/** The rows of `values` that the filter box `source` leaves. */
function keep(source: string, values: string[]): string[] {
	const test = compileFilter(source).test;
	return test ? values.filter((value) => test(value)) : values;
}

/** True when the box narrows the table at all. */
function filters(source: string): boolean {
	return compileFilter(source).test !== null;
}

describe('plain text', () => {
	test('is a substring, ignoring case, as it always was', () => {
		assert.deepEqual(keep('done', ['3 - Done', '1 - Pending', '']), ['3 - Done']);
	});

	test('an empty box does not filter', () => {
		assert.equal(filters(''), false);
		assert.equal(filters('   '), false);
	});

	// The whole point of the "opens like one" rule: text that happens to contain
	// the punctuation of the expression language is still text.
	test('a comma, an "and", and a run of dots are text', () => {
		assert.deepEqual(keep('Smith, John', ['Smith, John', 'Smith', 'John']), ['Smith, John']);
		assert.deepEqual(keep('black and white', ['black and white', 'black']), ['black and white']);
		assert.deepEqual(keep('Wait...', ['Wait...', 'Wait', '5']), ['Wait...']);
		assert.deepEqual(keep('/usr/bin', ['/usr/bin', 'usr']), ['/usr/bin']);
	});
});

describe('comparisons', () => {
	test('compare as numbers when both sides are numbers', () => {
		assert.deepEqual(keep('> 80', ['79', '80', '81', '100']), ['81', '100']);
		assert.deepEqual(keep('>= 80', ['79', '80', '81']), ['80', '81']);
		assert.deepEqual(keep('< 80', ['79', '80', '81']), ['79']);
		assert.deepEqual(keep('<= 80', ['79', '80', '81']), ['79', '80']);
	});

	test('the kind of comparison comes from the values, not from the column', () => {
		// A column of mostly-words holding some numbers still compares numerically
		// where both sides are numbers, and by text where they are not.
		assert.deepEqual(keep('> 9', ['10', '80', 'ask us']), ['10', '80']);
		assert.deepEqual(keep('> m', ['alpha', 'zulu']), ['zulu']);
		assert.deepEqual(keep('< 2026-06-01', ['2026-01-04', '2026-11-30']), ['2026-01-04']);
	});

	test('equality is by value, so 80.0 is 80 and Done is done', () => {
		assert.deepEqual(keep('= 80', ['80', '80.0', '800']), ['80', '80.0']);
		assert.deepEqual(keep('= done', ['done', 'Done', 'not done']), ['done', 'Done']);
		assert.deepEqual(keep('= yes', ['yes', 'true', 'no']), ['yes', 'true']);
		assert.deepEqual(keep('!= done', ['done', 'Done', 'pending']), ['pending']);
		assert.deepEqual(keep('<> done', ['done', 'pending']), ['pending']);
	});

	test('an empty cell has no value to compare, so it matches none of them', () => {
		assert.deepEqual(keep('> 0', ['1', '', '  ']), ['1']);
		assert.deepEqual(keep('!= done', ['pending', '']), ['pending']);
	});

	test('an operand can be quoted, for the values with a connective in them', () => {
		assert.deepEqual(keep('= "black and white"', ['black and white', 'black']), ['black and white']);
	});

	test('an apostrophe inside a word is a letter, not an opening quote', () => {
		assert.deepEqual(keep("= it's", ["it's", 'its']), ["it's"]);
	});
});

describe('ranges', () => {
	test('are inclusive at both ends', () => {
		assert.deepEqual(keep('10..20', ['9', '10', '15', '20', '21']), ['10', '15', '20']);
	});

	test('are open at an end that is left out', () => {
		assert.deepEqual(keep('80..', ['79', '80', '81']), ['80', '81']);
		assert.deepEqual(keep('..80', ['79', '80', '81']), ['79', '80']);
	});

	test('work on dates, dotted ones included', () => {
		const dates = ['2025-12-31', '2026-01-01', '2026-03-04', '2026-07-01'];
		assert.deepEqual(keep('2026-01-01..2026-06-30', dates), ['2026-01-01', '2026-03-04']);
		assert.deepEqual(keep('01.01.2026..30.06.2026', dates), ['2026-01-01', '2026-03-04']);
	});

	test('a cell that is not of the range kind never matches', () => {
		assert.deepEqual(keep('10..20', ['15', 'fifteen', '']), ['15']);
	});

	test('both ends have to be the same kind, or it is text after all', () => {
		assert.equal(filters('2026..2026-05-01'), true);
		assert.deepEqual(keep('2026..2026-05-01', ['2026..2026-05-01', '2026']), ['2026..2026-05-01']);
	});
});

describe('the other terms', () => {
	test('is empty and is not empty', () => {
		assert.deepEqual(keep('is empty', ['', '   ', 'done']), ['', '   ']);
		assert.deepEqual(keep('is not empty', ['', 'done']), ['done']);
	});

	test('a regex, case-insensitively, anchored only where it says', () => {
		assert.deepEqual(keep('/^a/', ['alpha', 'Alpha', 'beta']), ['alpha', 'Alpha']);
		assert.deepEqual(keep('/\\d{3}/', ['ab123', '12', '']), ['ab123']);
	});

	test('! negates whatever follows it', () => {
		assert.deepEqual(keep('!done', ['done', 'pending', '']), ['pending', '']);
		assert.deepEqual(keep('!/^a/', ['alpha', 'beta']), ['beta']);
		assert.deepEqual(keep('!is empty', ['', 'done']), ['done']);
	});
});

describe('joining terms', () => {
	test('and narrows', () => {
		assert.deepEqual(keep('> 10 and < 20', ['5', '15', '25']), ['15']);
	});

	test('or widens, and a comma is an or', () => {
		assert.deepEqual(keep('= done or = pending', ['done', 'pending', 'lost']), ['done', 'pending']);
		assert.deepEqual(keep('= done, pending', ['done', 'pending', 'lost']), ['done', 'pending']);
	});

	test('and binds tighter than or', () => {
		// (> 100) or (> 10 and < 20)
		assert.deepEqual(keep('> 100 or > 10 and < 20', ['5', '15', '50', '500']), ['15', '500']);
	});

	test('a connective inside a quoted value is part of the value', () => {
		assert.deepEqual(keep('= "a, b" or = c', ['a, b', 'c', 'a']), ['a, b', 'c']);
	});
});

describe('boxes that cannot be read', () => {
	test('an unfinished one filters nothing and says nothing', () => {
		for (const source of ['>', '> ', '>= 10 and', '= "unclosed', '/']) {
			assert.equal(compileFilter(source).test, null, source);
			assert.equal(compileFilter(source).problem, null, source);
		}
	});

	test('a broken pattern filters nothing and says why', () => {
		const broken = compileFilter('/[/');
		assert.equal(broken.test, null);
		assert.match(broken.problem ?? '', /pattern/);
	});
});
