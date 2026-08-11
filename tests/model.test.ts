import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { columnCount } from '../src/csv/document.ts';
import {
	deleteColumn,
	deleteRows,
	duplicateRow,
	fromMatrix,
	insertColumn,
	insertRow,
	moveColumn,
	renameColumn,
	setCell,
	toMatrix,
} from '../src/csv/model.ts';
import { parseCsv } from '../src/csv/parse.ts';
import { serializeCsv } from '../src/csv/serialize.ts';

describe('setCell', () => {
	test('writes a value and reports the change', () => {
		const doc = parseCsv('a,b\n');
		assert.equal(setCell(doc, 0, 1, 'B'), true);
		assert.equal(doc.rows[0]?.fields[1]?.value, 'B');
	});

	test('writing the same value again is not a change', () => {
		const doc = parseCsv('a,b\n');
		assert.equal(setCell(doc, 0, 0, 'a'), false);
	});

	test('pads a short row up to the cell being written, and no further', () => {
		const doc = parseCsv('a,b,c\nd\n');
		setCell(doc, 1, 2, 'z');
		assert.equal(serializeCsv(doc), 'a,b,c\nd,,z\n');
	});

	test('clearing a cell a short row never had is not a change', () => {
		const doc = parseCsv('a,b,c\nd\n');
		assert.equal(setCell(doc, 1, 2, ''), false);
		assert.equal(serializeCsv(doc), 'a,b,c\nd\n');
	});

	test('a row that does not exist is not created', () => {
		const doc = parseCsv('a,b\n');
		assert.equal(setCell(doc, 5, 0, 'x'), false);
		assert.equal(doc.rows.length, 1);
	});
});

describe('rows', () => {
	test('insertRow puts an empty row of full width in place', () => {
		const doc = parseCsv('a,b,c\n1,2,3\n');
		assert.equal(insertRow(doc, 1), 1);
		assert.equal(serializeCsv(doc), 'a,b,c\n,,\n1,2,3\n');
	});

	test('insertRow past the end appends', () => {
		const doc = parseCsv('a,b\n');
		assert.equal(insertRow(doc, 99), 1);
		assert.equal(doc.rows.length, 2);
	});

	test('duplicateRow copies the source text, not just the values', () => {
		const doc = parseCsv('a,b\n"x,y",z\n');
		assert.equal(duplicateRow(doc, 1), 2);
		assert.equal(serializeCsv(doc), 'a,b\n"x,y",z\n"x,y",z\n');
	});

	test('deleteRows takes several at once, highest index first', () => {
		const doc = parseCsv('h\n1\n2\n3\n4\n');
		assert.equal(deleteRows(doc, [1, 3]), true);
		assert.equal(serializeCsv(doc), 'h\n2\n4\n');
	});

	test('deleteRows ignores indexes that are not there', () => {
		const doc = parseCsv('h\n1\n');
		assert.equal(deleteRows(doc, [7]), false);
		assert.equal(doc.rows.length, 2);
	});
});

describe('columns', () => {
	test('insertColumn names the header and empties the rest', () => {
		const doc = parseCsv('a,b\n1,2\n');
		assert.equal(insertColumn(doc, 1, 'mid'), 1);
		assert.equal(serializeCsv(doc), 'a,mid,b\n1,,2\n');
	});

	test('insertColumn at the end names the header and leaves the body alone', () => {
		// `1,2` under a three-column header already means "third cell empty", so
		// writing the delimiter would be a diff on every row that says nothing.
		const doc = parseCsv('a,b\n1,2\n');
		insertColumn(doc, 2, 'end');
		assert.equal(serializeCsv(doc), 'a,b,end\n1,2\n');
		assert.equal(columnCount(doc), 3);
	});

	test('and typing into that column is what materialises it', () => {
		const doc = parseCsv('a,b\n1,2\n');
		insertColumn(doc, 2, 'end');
		setCell(doc, 1, 2, '3');
		assert.equal(serializeCsv(doc), 'a,b,end\n1,2,3\n');
	});

	test('deleteColumn removes it everywhere it exists', () => {
		const doc = parseCsv('a,b,c\n1,2,3\n');
		assert.equal(deleteColumn(doc, 0), true);
		assert.equal(serializeCsv(doc), 'b,c\n2,3\n');
	});

	test('deleteColumn out of range does nothing', () => {
		const doc = parseCsv('a,b\n');
		assert.equal(deleteColumn(doc, 9), false);
	});

	test('moveColumn takes the whole column with it', () => {
		const doc = parseCsv('a,b,c\n1,2,3\n');
		assert.equal(moveColumn(doc, 0, 2), true);
		assert.equal(serializeCsv(doc), 'b,c,a\n2,3,1\n');
	});

	test('moveColumn leaves a short row as short as it was', () => {
		const doc = parseCsv('a,b,c\n1\n');
		moveColumn(doc, 0, 2);
		assert.equal(serializeCsv(doc), 'b,c,a\n1\n');
	});

	test('moveColumn to where it already is does nothing', () => {
		const doc = parseCsv('a,b\n');
		assert.equal(moveColumn(doc, 1, 1), false);
	});

	test('renameColumn writes the header cell', () => {
		const doc = parseCsv('a,b\n1,2\n');
		assert.equal(renameColumn(doc, 1, 'renamed'), true);
		assert.equal(serializeCsv(doc), 'a,renamed\n1,2\n');
	});
});

describe('matrices', () => {
	test('toMatrix squares off a ragged file without changing it', () => {
		const doc = parseCsv('a,b,c\nd\n');
		assert.deepEqual(toMatrix(doc), [
			['a', 'b', 'c'],
			['d', '', ''],
		]);
		assert.equal(serializeCsv(doc), 'a,b,c\nd\n');
	});

	test('fromMatrix quotes what needs it', () => {
		const doc = fromMatrix([
			['a', 'b'],
			['x,y', 'z'],
		]);
		assert.equal(serializeCsv(doc), 'a,b\n"x,y",z\n');
		assert.equal(columnCount(doc), 2);
	});

	test('fromMatrix can borrow another file’s dialect', () => {
		const doc = fromMatrix([['a', 'b']], { delimiter: ';', eol: '\r\n' });
		assert.equal(serializeCsv(doc), 'a;b\r\n');
	});
});
