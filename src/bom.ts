/**
 * Keeping a byte order mark that Obsidian does not show us.
 *
 * `vault.read()` drops a leading BOM before a view ever sees the text, so the
 * parser finds none and the writer has none to put back: one edit and an Excel
 * export has lost the mark Excel needs to read its umlauts. The view therefore
 * looks at the bytes itself, and this decides when the mark goes back on.
 *
 * It cannot simply always be there. `TextFileView` writes on close whenever
 * `getViewData()` differs from the text it last read or wrote, and what it read
 * has no mark — so a view that always answered with one would rewrite every such
 * file that was merely looked at. The text is handed over the way Obsidian last
 * saw it: bare after a read, and marked from the first write on.
 */

const BOM = '\uFEFF';

/** Whether a file's bytes start with the UTF-8 encoding of the mark. */
export function startsWithBom(bytes: ArrayBuffer): boolean {
	const [a, b, c] = new Uint8Array(bytes, 0, Math.min(3, bytes.byteLength));
	return a === 0xef && b === 0xbb && c === 0xbf;
}

export function stripBom(text: string): string {
	return text.startsWith(BOM) ? text.slice(BOM.length) : text;
}

export class BomKeeper {
	/** The file on disk has a mark. */
	private present = false;
	/** Obsidian's idea of the saved text has one too, because we wrote it. */
	private written = false;
	/** Something has changed since the last save. */
	private edited = false;
	/**
	 * The text as Obsidian last read it, or null when that is not known: a change
	 * from outside that arrives on top of an unsaved edit is merged before we get
	 * it, and the result is in neither file nor view.
	 */
	private read: string | null = null;

	/** What the bytes on disk say. */
	found(present: boolean): void {
		this.present = present;
	}

	/** Obsidian has handed over text it read. `fresh` for a newly opened file. */
	loaded(text: string, fresh: boolean): void {
		if (fresh) this.edited = false;
		this.read = this.edited ? null : text;
		this.written = false;
	}

	/** The user changed something, and a save has been asked for. */
	changed(): void {
		this.edited = true;
	}

	/** A save is about to compare `text` with what it read, and write if they differ. */
	saving(text: string): void {
		if (this.present && text !== this.read) this.written = true;
		this.edited = false;
	}

	/** The text in the form Obsidian should compare, and write. */
	dress(text: string): string {
		return this.present && this.written ? BOM + text : text;
	}
}
