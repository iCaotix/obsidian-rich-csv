import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { findTableAt, findTables, splitRow, toMarkdownTable } from '../src/markdownTable.ts';

const NOTE = [
	'# Tests',
	'',
	'| Name | Include | Person |',
	'| --- | --- | --- |',
	'| One | yes | Marcel |',
	'| Two | no | Jenny |',
	'',
	'Some prose with a | pipe in it.',
	'',
].join('\n');

const lines = NOTE.split('\n');

describe('splitRow', () => {
	test('drops the fencing pipes and trims the cells', () => {
		assert.deepEqual(splitRow('| a | b | c |'), ['a', 'b', 'c']);
	});

	test('keeps an escaped pipe as a pipe', () => {
		assert.deepEqual(splitRow('| a \\| b | c |'), ['a | b', 'c']);
	});

	test('copes with a row that is not fenced', () => {
		assert.deepEqual(splitRow('a | b'), ['a', 'b']);
	});

	test('keeps genuinely empty cells in the middle', () => {
		assert.deepEqual(splitRow('| a |  | c |'), ['a', '', 'c']);
	});
});

describe('findTableAt', () => {
	test('finds the table the cursor is in, wherever in it the cursor is', () => {
		for (const line of [2, 3, 4, 5]) {
			const table = findTableAt(lines, line);
			assert.equal(table?.start, 2);
			assert.equal(table?.end, 5);
		}
	});

	test('drops the separator row and keeps the header', () => {
		assert.deepEqual(findTableAt(lines, 4)?.rows, [
			['Name', 'Include', 'Person'],
			['One', 'yes', 'Marcel'],
			['Two', 'no', 'Jenny'],
		]);
	});

	test('a paragraph with a pipe in it is not a table', () => {
		assert.equal(findTableAt(lines, 7), null);
	});

	test('nor is a line with no pipe at all', () => {
		assert.equal(findTableAt(lines, 0), null);
	});

	test('a separator anywhere but the second line is not a table either', () => {
		const odd = ['| a | b |', '| 1 | 2 |', '| --- | --- |'];
		assert.equal(findTableAt(odd, 0), null);
	});

	test('reads the alignment forms of the separator', () => {
		const aligned = ['| a | b | c |', '|:--- | :---: | ---:|', '| 1 | 2 | 3 |'];
		assert.equal(findTableAt(aligned, 0)?.rows.length, 2);
	});

	test('finds every table in a note', () => {
		const two = [...lines, '| x | y |', '| --- | --- |', '| 1 | 2 |'];
		assert.deepEqual(
			findTables(two).map((table) => table.start),
			[2, 9],
		);
	});
});

describe('toMarkdownTable', () => {
	test('pads the columns so the source is readable', () => {
		assert.equal(
			toMarkdownTable([
				['Name', 'Include'],
				['One', 'yes'],
			]),
			['| Name | Include |', '| ---- | ------- |', '| One  | yes     |'].join('\n'),
		);
	});

	test('squares off a ragged table', () => {
		assert.equal(toMarkdownTable([['a', 'b'], ['c']]), ['| a   | b   |', '| --- | --- |', '| c   |     |'].join('\n'));
	});

	test('escapes a pipe and turns a newline into a break', () => {
		assert.equal(
			toMarkdownTable([['a|b'], ['x\ny']]),
			['| a\\|b   |', '| ------ |', '| x<br>y |'].join('\n'),
		);
	});

	test('an empty table is an empty string, not a stray separator', () => {
		assert.equal(toMarkdownTable([]), '');
	});

	test('survives the round trip back through the parser', () => {
		const rows = [
			['Name', 'Include'],
			['a|b', 'yes'],
			['', 'no'],
		];
		const table = toMarkdownTable(rows).split('\n');
		assert.deepEqual(findTableAt(table, 0)?.rows, rows);
	});
});
