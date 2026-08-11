import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { History } from '../src/history.ts';

describe('History', () => {
	test('starts with nothing to undo', () => {
		const history = new History('a');
		assert.equal(history.canUndo, false);
		assert.equal(history.undo(), null);
	});

	test('undoes back through the edits and redoes forward again', () => {
		const history = new History('one');
		history.push('two');
		history.push('three');

		assert.equal(history.undo(), 'two');
		assert.equal(history.undo(), 'one');
		assert.equal(history.canUndo, false);
		assert.equal(history.redo(), 'two');
		assert.equal(history.redo(), 'three');
		assert.equal(history.canRedo, false);
	});

	test('pushing the same state twice is not an edit', () => {
		const history = new History('a');
		history.push('a');
		assert.equal(history.canUndo, false);
	});

	test('a new edit after an undo abandons the redo stack', () => {
		const history = new History('one');
		history.push('two');
		history.undo();
		history.push('other');
		assert.equal(history.canRedo, false);
		assert.equal(history.undo(), 'one');
	});

	test('the depth is capped, oldest first', () => {
		const history = new History('0', 2);
		history.push('1');
		history.push('2');
		history.push('3');

		assert.equal(history.undo(), '2');
		assert.equal(history.undo(), '1');
		// '0' fell off the bottom.
		assert.equal(history.canUndo, false);
	});

	test('reset forgets everything — the file came from outside', () => {
		const history = new History('one');
		history.push('two');
		history.reset('from disk');
		assert.equal(history.canUndo, false);
		assert.equal(history.canRedo, false);
		history.push('edited');
		assert.equal(history.undo(), 'from disk');
	});
});
