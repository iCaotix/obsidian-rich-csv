/**
 * Undo, as snapshots of the serialised file.
 *
 * Inverse operations would be smaller in memory and much easier to get subtly
 * wrong — undoing a column delete has to restore the exact source text of every
 * field it removed, including the quoting. A snapshot is that text. CSV files
 * are small next to the notes in the same vault, and the depth is capped.
 *
 * The stack is per open view and dies with it. Undo goes back to how the file
 * looked when the tab opened it, not further: history before that belongs to
 * whatever wrote the file, which was probably git.
 */
export class History {
	private readonly limit: number;
	private readonly past: string[] = [];
	private readonly future: string[] = [];
	/** The state the stack is currently at, so `push` knows what to record. */
	private present: string;

	constructor(initial: string, limit = 100) {
		this.present = initial;
		this.limit = limit;
	}

	/** Records a change. `next` is the document *after* it. */
	push(next: string): void {
		if (next === this.present) return;
		this.past.push(this.present);
		if (this.past.length > this.limit) this.past.shift();
		this.present = next;
		// A new edit after an undo abandons what was undone, the same as every
		// other editor.
		this.future.length = 0;
	}

	/** Resets the stack to a state that came from outside — a reload, or another app. */
	reset(state: string): void {
		this.past.length = 0;
		this.future.length = 0;
		this.present = state;
	}

	get canUndo(): boolean {
		return this.past.length > 0;
	}

	get canRedo(): boolean {
		return this.future.length > 0;
	}

	undo(): string | null {
		const previous = this.past.pop();
		if (previous === undefined) return null;
		this.future.push(this.present);
		this.present = previous;
		return previous;
	}

	redo(): string | null {
		const next = this.future.pop();
		if (next === undefined) return null;
		this.past.push(this.present);
		this.present = next;
		return next;
	}
}
