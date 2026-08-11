import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { parseCsv } from '../src/csv/parse.ts';
import { encodeField, quote, serializeCsv, verifyRoundTrip } from '../src/csv/serialize.ts';
import { deleteColumn, deleteRows, insertColumn, insertRow, setCell } from '../src/csv/model.ts';

const BOM = '﻿';

/**
 * The promise the README makes, as an assertion: parse it, put it back, get the
 * same bytes. Every one of these was a way to break it.
 */
const ROUND_TRIP: [string, string][] = [
	['plain', 'a,b\nc,d'],
	['trailing newline', 'a,b\nc,d\n'],
	['CRLF', 'a,b\r\nc,d\r\n'],
	['mixed line endings', 'a\r\nb\nc\n'],
	['old mac CR', 'a\rb\r'],
	['everything quoted', '"a","b"\n"c","d"\n'],
	['nothing quoted but one', 'a,b\n"c,d",e\n'],
	['escaped quotes', '"say ""hi""",b\n'],
	['embedded newline', '"line 1\nline 2",b\n'],
	['semicolons', 'a;b;c\nd;e;f\n'],
	['tabs', 'a\tb\tc\nd\te\tf\n'],
	['byte order mark', `${BOM}a,b\n`],
	['ragged rows', 'a,b,c\nd\ne,f\n'],
	['empty fields', ',,\n,,\n'],
	['trailing delimiter', 'a,b,\n'],
	['padded quoted fields', '"a" , "b"\n'],
	['leading whitespace', '  a,  b\n'],
	['empty file', ''],
	['a single newline', '\n'],
	['no trailing newline, one row', 'a,b,c'],
	['unterminated quote', 'a,"b\nc,d'],
];

describe('serializeCsv round-trips', () => {
	for (const [name, text] of ROUND_TRIP) {
		test(name, () => {
			const doc = parseCsv(text);
			assert.equal(serializeCsv(doc), text);
			assert.equal(verifyRoundTrip(text, doc), true);
		});
	}
});

describe('serializeCsv after an edit', () => {
	test('rewrites only the field that changed', () => {
		const doc = parseCsv('"a","b"\nc,d\n');
		setCell(doc, 1, 0, 'C');
		// Row 0 keeps its quotes; row 1 keeps its lack of them.
		assert.equal(serializeCsv(doc), '"a","b"\nC,d\n');
	});

	test('quotes a new value only when the format needs it', () => {
		const doc = parseCsv('a,b\n');
		setCell(doc, 0, 0, 'x,y');
		assert.equal(serializeCsv(doc), '"x,y",b\n');
	});

	test('matches a file that quotes everything', () => {
		const doc = parseCsv('"a","b"\n');
		setCell(doc, 0, 0, 'x');
		assert.equal(serializeCsv(doc), '"x","b"\n');
	});

	test('a file with no trailing newline does not grow one', () => {
		const doc = parseCsv('a,b\nc,d');
		insertRow(doc, doc.rows.length);
		assert.equal(serializeCsv(doc), 'a,b\nc,d\n,');
	});

	test('a file with a trailing newline keeps exactly one', () => {
		const doc = parseCsv('a,b\nc,d\n');
		insertRow(doc, doc.rows.length);
		assert.equal(serializeCsv(doc), 'a,b\nc,d\n,\n');
	});

	test('deleting the last row leaves the file ending as it was', () => {
		const doc = parseCsv('a,b\nc,d');
		deleteRows(doc, [1]);
		assert.equal(serializeCsv(doc), 'a,b');
	});

	test('inserting a column pads the rows that reach it', () => {
		const doc = parseCsv('a,b\nc,d\n');
		insertColumn(doc, 1, 'new');
		assert.equal(serializeCsv(doc), 'a,new,b\nc,,d\n');
	});

	test('inserting a column leaves rows that stop before it alone', () => {
		const doc = parseCsv('a,b,c\nd\n');
		insertColumn(doc, 2, 'new');
		assert.equal(serializeCsv(doc), 'a,b,new,c\nd\n');
	});

	test('deleting a column takes it out of every row that has it', () => {
		const doc = parseCsv('a,b,c\nd,e\n');
		deleteColumn(doc, 1);
		assert.equal(serializeCsv(doc), 'a,c\nd\n');
	});
});

describe('quote', () => {
	test('leaves a plain value alone', () => {
		assert.equal(quote('abc', ',', 'minimal'), 'abc');
	});

	test('quotes on the delimiter, a quote, or a newline', () => {
		assert.equal(quote('a,b', ',', 'minimal'), '"a,b"');
		assert.equal(quote('a"b', ',', 'minimal'), '"a""b"');
		assert.equal(quote('a\nb', ',', 'minimal'), '"a\nb"');
		assert.equal(quote('a;b', ';', 'minimal'), '"a;b"');
		// Not the delimiter of this file, so not a reason to quote.
		assert.equal(quote('a;b', ',', 'minimal'), 'a;b');
	});

	test('quotes everything under the "all" style, including empties', () => {
		assert.equal(quote('abc', ',', 'all'), '"abc"');
		assert.equal(quote('', ',', 'all'), '""');
	});

	test('encodeField follows the document it is given', () => {
		assert.equal(encodeField('a,b', { delimiter: ',', quoteStyle: 'minimal' }), '"a,b"');
		assert.equal(encodeField('a', { delimiter: ',', quoteStyle: 'all' }), '"a"');
	});
});

describe('verifyRoundTrip', () => {
	test('fails loudly rather than quietly when the document does not match', () => {
		const doc = parseCsv('a,b\n');
		setCell(doc, 0, 0, 'changed');
		assert.equal(verifyRoundTrip('a,b\n', doc), false);
	});
});
