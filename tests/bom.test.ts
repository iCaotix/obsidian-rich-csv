import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { BomKeeper, startsWithBom, stripBom } from '../src/bom.ts';

const BOM = '\uFEFF';

/**
 * The part of Obsidian's `TextFileView` that decides whether to write, with a
 * file to write to. The rules are the ones 1.8.7 and 1.16.2 share: reading drops
 * the mark, saving writes when the view's text differs from the last text read
 * or written, and an outside change on top of an unsaved edit is merged first.
 */
class FakeView {
	disk: string;
	writes = 0;
	text = '';
	private last = '';
	private dirty = false;
	private readonly bom = new BomKeeper();

	constructor(disk: string) {
		this.disk = disk;
		this.look();
		this.last = stripBom(disk);
		this.set(this.last, true);
	}

	private look(): void {
		this.bom.found(startsWithBom(new TextEncoder().encode(this.disk).buffer));
	}

	private set(data: string, fresh: boolean): void {
		this.text = stripBom(data);
		this.bom.loaded(this.text, fresh);
	}

	edit(text: string): void {
		this.text = text;
		this.bom.changed();
		this.dirty = true;
	}

	save(): void {
		this.bom.saving(this.text);
		this.dirty = false;
		const data = this.bom.dress(this.text);
		if (data === this.last) return;
		this.last = data;
		this.disk = data;
		this.writes++;
	}

	outside(disk: string, merged?: string): void {
		this.disk = disk;
		this.look();
		const read = stripBom(disk);
		const before = this.last;
		this.last = read;
		if (before === read) return;
		if (this.dirty && this.bom.dress(this.text) === read) return;
		this.set(this.dirty && merged !== undefined ? merged : read, false);
	}
}

describe('startsWithBom', () => {
	test('reads the three bytes, and copes with fewer', () => {
		assert.equal(startsWithBom(new Uint8Array([0xef, 0xbb, 0xbf, 0x61]).buffer), true);
		assert.equal(startsWithBom(new Uint8Array([0xef, 0xbb, 0xbf]).buffer), true);
		assert.equal(startsWithBom(new Uint8Array([0xef, 0xbb]).buffer), false);
		assert.equal(startsWithBom(new Uint8Array([0x61, 0x2c, 0x62]).buffer), false);
		assert.equal(startsWithBom(new ArrayBuffer(0)), false);
	});
});

describe('a byte order mark Obsidian does not show us', () => {
	test('looking at a file writes nothing', () => {
		const view = new FakeView(`${BOM}a,b\n`);
		view.save();
		assert.equal(view.writes, 0);
	});

	test('asking for a save without a change writes nothing', () => {
		const view = new FakeView(`${BOM}a,b\n`);
		view.edit('a,b\n');
		view.save();
		assert.equal(view.writes, 0);
	});

	test('an edit keeps the mark, and so do the edits after it', () => {
		const view = new FakeView(`${BOM}a,b\n`);
		view.edit('a,c\n');
		view.save();
		assert.equal(view.disk, `${BOM}a,c\n`);
		view.edit('a,d\n');
		view.save();
		assert.equal(view.disk, `${BOM}a,d\n`);
		view.save();
		assert.equal(view.writes, 2);
	});

	test('undoing back to the original after a save keeps it too', () => {
		const view = new FakeView(`${BOM}a,b\n`);
		view.edit('a,c\n');
		view.save();
		view.edit('a,b\n');
		view.save();
		assert.equal(view.disk, `${BOM}a,b\n`);
	});

	test('a reload between two edits keeps it', () => {
		const view = new FakeView(`${BOM}a,b\n`);
		view.edit('a,c\n');
		view.save();
		view.outside(`${BOM}a,x\n`);
		view.save();
		assert.equal(view.writes, 1);
		view.edit('a,y\n');
		view.save();
		assert.equal(view.disk, `${BOM}a,y\n`);
	});

	test('a change from outside, merged into an unsaved edit, keeps it', () => {
		const view = new FakeView(`${BOM}a,b\n1,2\n`);
		view.edit('a,c\n1,2\n');
		view.outside(`${BOM}a,b\n1,3\n`, 'a,c\n1,3\n');
		view.save();
		assert.equal(view.disk, `${BOM}a,c\n1,3\n`);
	});

	test('the mark follows the file when another program adds or drops it', () => {
		const view = new FakeView(`${BOM}a,b\n`);
		view.outside('a,b\n');
		view.edit('a,c\n');
		view.save();
		assert.equal(view.disk, 'a,c\n');
		view.outside(`${BOM}a,c\n`);
		view.edit('a,d\n');
		view.save();
		assert.equal(view.disk, `${BOM}a,d\n`);
	});

	test('a file without one never gets one', () => {
		const view = new FakeView('a,b\n');
		view.save();
		assert.equal(view.writes, 0);
		view.edit('a,c\n');
		view.save();
		assert.equal(view.disk, 'a,c\n');
	});
});
