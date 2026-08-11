import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { columnCount, headerValues, columnKey } from '../src/csv/document.ts';
import { detectDelimiter, parseCsv } from '../src/csv/parse.ts';

const BOM = '﻿';

/** The decoded values, which is what the table shows. */
function values(text: string, delimiter?: string): string[][] {
	return parseCsv(text, delimiter ? { delimiter } : {}).rows.map((row) =>
		row.fields.map((field) => field.value),
	);
}

describe('parseCsv', () => {
	test('splits plain rows and fields', () => {
		assert.deepEqual(values('a,b\nc,d'), [
			['a', 'b'],
			['c', 'd'],
		]);
	});

	test('an empty file is no rows at all', () => {
		const doc = parseCsv('');
		assert.equal(doc.rows.length, 0);
		assert.equal(doc.trailingNewline, false);
	});

	test('a trailing newline does not add an empty row', () => {
		const doc = parseCsv('a,b\n');
		assert.equal(doc.rows.length, 1);
		assert.equal(doc.trailingNewline, true);
	});

	test('a trailing delimiter does add an empty field', () => {
		assert.deepEqual(values('a,b,'), [['a', 'b', '']]);
	});

	test('quotes are removed from the value and kept in the raw', () => {
		const doc = parseCsv('"a","b"');
		assert.deepEqual(
			doc.rows[0]?.fields.map((f) => f.value),
			['a', 'b'],
		);
		assert.deepEqual(
			doc.rows[0]?.fields.map((f) => f.raw),
			['"a"', '"b"'],
		);
	});

	test('a doubled quote inside a quoted field is one quote', () => {
		assert.deepEqual(values('"say ""hi""",b'), [['say "hi"', 'b']]);
	});

	test('a delimiter inside quotes does not split', () => {
		assert.deepEqual(values('"a,b",c'), [['a,b', 'c']]);
	});

	test('a newline inside quotes does not end the row', () => {
		const doc = parseCsv('"line 1\nline 2",b\nc,d');
		assert.equal(doc.rows.length, 2);
		assert.equal(doc.rows[0]?.fields[0]?.value, 'line 1\nline 2');
	});

	test('a quote in the middle of an unquoted field is literal', () => {
		assert.deepEqual(values('a"b,c'), [['a"b', 'c']]);
	});

	test('junk after a closing quote stays out of the value and inside the raw', () => {
		const doc = parseCsv('"a" ,b');
		assert.equal(doc.rows[0]?.fields[0]?.value, 'a');
		assert.equal(doc.rows[0]?.fields[0]?.raw, '"a" ');
	});

	test('an unterminated quote is a warning, not an exception', () => {
		const doc = parseCsv('a,"b\nc,d');
		assert.equal(doc.warnings.length, 1);
		assert.equal(doc.warnings[0]?.row, 0);
		assert.equal(doc.warnings[0]?.field, 1);
		assert.equal(doc.rows.length, 1);
	});

	test('ragged rows are kept ragged', () => {
		const doc = parseCsv('a,b,c\nd\ne,f');
		assert.deepEqual(
			doc.rows.map((row) => row.fields.length),
			[3, 1, 2],
		);
		assert.equal(columnCount(doc), 3);
	});

	test('line endings are recorded per row', () => {
		const doc = parseCsv('a\r\nb\nc');
		assert.deepEqual(
			doc.rows.map((row) => row.eol),
			['\r\n', '\n', ''],
		);
		// Two candidates, one each: the tie goes to LF, which is what a new row gets.
		assert.equal(doc.eol, '\n');
	});

	test('CRLF throughout means CRLF for new rows', () => {
		assert.equal(parseCsv('a\r\nb\r\nc').eol, '\r\n');
	});

	test('a byte order mark is recorded and stripped from the first value', () => {
		const doc = parseCsv(`${BOM}a,b`);
		assert.equal(doc.bom, true);
		assert.equal(doc.rows[0]?.fields[0]?.value, 'a');
	});

	test('a file that quotes everything is recognised as doing it on purpose', () => {
		assert.equal(parseCsv('"a","b"\n"c","d"').quoteStyle, 'all');
		assert.equal(parseCsv('a,b\nc,"d,e"').quoteStyle, 'minimal');
	});

	test('an explicit delimiter overrides detection', () => {
		assert.deepEqual(values('a;b,c', ';'), [['a', 'b,c']]);
	});
});

describe('detectDelimiter', () => {
	test('finds the separator that makes the rows agree', () => {
		assert.equal(detectDelimiter('a,b,c\nd,e,f'), ',');
		assert.equal(detectDelimiter('a;b;c\nd;e;f'), ';');
		assert.equal(detectDelimiter('a\tb\tc\nd\te\tf'), '\t');
		assert.equal(detectDelimiter('a|b|c\nd|e|f'), '|');
	});

	test('prefers the consistent candidate over the frequent one', () => {
		// Semicolons split every row into three; commas appear only inside one cell.
		assert.equal(detectDelimiter('a;b;c\nd;e,f,g;h'), ';');
	});

	test('ignores separators inside quotes', () => {
		assert.equal(detectDelimiter('"a;b";c\n"d;e";f'), ';');
	});

	test('falls back to a comma when there is nothing to go on', () => {
		assert.equal(detectDelimiter('single column\nno separators'), ',');
		assert.equal(detectDelimiter(''), ',');
	});
});

describe('column identity', () => {
	test('a column is known by its header when that is unique', () => {
		const headers = headerValues(parseCsv('title,status,title'));
		assert.equal(columnKey(headers, 1), 'status');
	});

	test('and by its position when the header repeats or is empty', () => {
		const headers = headerValues(parseCsv('title,,title'));
		assert.equal(columnKey(headers, 0), '#0');
		assert.equal(columnKey(headers, 1), '#1');
		assert.equal(columnKey(headers, 2), '#2');
	});
});
