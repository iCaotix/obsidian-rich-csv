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
	reorderRows,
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

	// Shift+Enter in the grid puts a newline in a cell. The file has one way to
	// say that, and it has to survive being read back as a single cell rather
	// than as two rows.
	test('a value containing a newline is written as one quoted field', () => {
		const doc = parseCsv('a,b\n1,2\n');
		assert.equal(setCell(doc, 1, 0, 'First Line\nSecond Line'), true);
		assert.equal(serializeCsv(doc), 'a,b\n"First Line\nSecond Line",2\n');
	});

	test('and comes back as one cell in one row', () => {
		const doc = parseCsv('a,b\n1,2\n');
		setCell(doc, 1, 0, 'First Line\nSecond Line');

		const reread = parseCsv(serializeCsv(doc));
		assert.equal(reread.rows.length, 2);
		assert.equal(reread.rows[1]?.fields.length, 2);
		assert.equal(reread.rows[1]?.fields[0]?.value, 'First Line\nSecond Line');
		assert.equal(serializeCsv(reread), serializeCsv(doc));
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

describe('reorderRows', () => {
	test('rearranges the body and leaves the header where it is', () => {
		const doc = parseCsv('h\nc\na\nb\n');
		assert.equal(reorderRows(doc, [2, 3, 1]), true);
		assert.equal(serializeCsv(doc), 'h\na\nb\nc\n');
	});

	test('an order that changes nothing reports no change', () => {
		const doc = parseCsv('h\na\nb\n');
		assert.equal(reorderRows(doc, [1, 2]), false);
		assert.equal(serializeCsv(doc), 'h\na\nb\n');
	});

	// The guards below are what stop a partial order from being a silent delete.
	test('refuses an order that leaves a row out', () => {
		const doc = parseCsv('h\na\nb\nc\n');
		assert.equal(reorderRows(doc, [3, 1]), false);
		assert.equal(serializeCsv(doc), 'h\na\nb\nc\n');
	});

	test('refuses an order that names a row twice', () => {
		const doc = parseCsv('h\na\nb\n');
		assert.equal(reorderRows(doc, [2, 2]), false);
		assert.equal(serializeCsv(doc), 'h\na\nb\n');
	});

	test('refuses to move the header into the body', () => {
		const doc = parseCsv('h\na\nb\n');
		assert.equal(reorderRows(doc, [0, 1]), false);
	});

	test('refuses an index that is not there', () => {
		const doc = parseCsv('h\na\nb\n');
		assert.equal(reorderRows(doc, [1, 9]), false);
	});

	test('a file with only a header has nothing to reorder', () => {
		const doc = parseCsv('h\n');
		assert.equal(reorderRows(doc, []), false);
	});

	test('the trailing newline is a property of the file, not of the row that was last', () => {
		// 'b' has no terminator and ends up in the middle; 'a' becomes last.
		const doc = parseCsv('h\na\nb');
		assert.equal(reorderRows(doc, [2, 1]), true);
		assert.equal(serializeCsv(doc), 'h\nb\na');
	});

	test('and a file that ended with one still does', () => {
		const doc = parseCsv('h\na\nb\n');
		reorderRows(doc, [2, 1]);
		assert.equal(serializeCsv(doc), 'h\nb\na\n');
	});

	test('rows keep their own quoting when they move', () => {
		const doc = parseCsv('h\n"b"\na\n');
		assert.equal(reorderRows(doc, [2, 1]), true);
		assert.equal(serializeCsv(doc), 'h\na\n"b"\n');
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
