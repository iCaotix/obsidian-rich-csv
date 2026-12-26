import type { TFile, WorkspaceLeaf } from 'obsidian';
import { Notice, Scope, TextFileView, setIcon, setTooltip } from 'obsidian';

import { BomKeeper, startsWithBom, stripBom } from './bom.ts';
import type { Companion } from './companion.ts';
import { companionOf } from './companion.ts';
import type { CsvDocument } from './csv/document.ts';
import { parseCsv } from './csv/parse.ts';
import { serializeCsv, verifyRoundTrip } from './csv/serialize.ts';
import { toMatrix } from './csv/model.ts';
import { History } from './history.ts';
import { toMarkdownTable } from './markdownTable.ts';
import type { RichCsvSettings } from './state.ts';
import { TableGrid } from './table/grid.ts';
import type { GridHost } from './table/grid.ts';
import type { ViewState } from './table/viewModel.ts';
import { emptyViewState } from './table/viewModel.ts';

export const RICH_CSV_VIEW = 'rich-csv-view';

/**
 * Where the plugin meets the file.
 *
 * `TextFileView` is a small enough surface to state in full: Obsidian hands us
 * the text in `setViewData`, asks for it back in `getViewData`, and does the
 * watching, the tab, the dirty state and the write itself. All the difficulty
 * is on our side of those two methods.
 *
 * The one rule the rest of the plugin depends on: **`getViewData()` must return
 * exactly what came in until the user changes something.** Obsidian calls it on
 * a debounce after any `requestSave()`, and a serialiser that reformats would
 * turn a glance at a file into a whole-file diff. `verifyRoundTrip` checks that
 * on open, and a file that fails it is shown but never written.
 */
export interface ViewHost {
	readonly settings: RichCsvSettings;
	/** The view state saved for a path, or a fresh one. */
	viewStateFor(path: string): ViewState;
	/** The formulas and summaries kept in the file beside this one. */
	companionFor(path: string): Promise<Companion>;
	/** Persist the view state for a path. Never touches the CSV. */
	saveViewState(path: string, state: ViewState): void;
}

export class RichCsvView extends TextFileView implements GridHost {
	private readonly host: ViewHost;
	private grid: TableGrid | null = null;
	private doc: CsvDocument | null = null;
	private state: ViewState = emptyViewState();
	/**
	 * The companion file's contents for the open path, once it has been read.
	 * Kept so that a reload of the same file — an edit arriving from sync, our own
	 * save coming back around — does not have to go to disk again, and does not
	 * blank the formulas for the frame it would take.
	 */
	private companion: { path: string; value: Companion } | null = null;
	private history = new History('');
	/** Obsidian hides a byte order mark from us. This is what puts it back. */
	private readonly bom = new BomKeeper();

	/** True when the file could not be round-tripped: shown, never written. */
	private unsafe = false;
	/** The plain text, shown instead of the table. */
	private source = false;
	private sourceEl: HTMLTextAreaElement | null = null;

	private tableRoot!: HTMLElement;
	private sourceRoot!: HTMLElement;
	private sourceToggle: HTMLElement | null = null;

	constructor(leaf: WorkspaceLeaf, host: ViewHost) {
		super(leaf);
		this.host = host;
	}

	// ------------------------------------------------------------ Obsidian's

	override getViewType(): string {
		return RICH_CSV_VIEW;
	}

	override getIcon(): string {
		return 'lucide-table';
	}

	override getDisplayText(): string {
		return this.file?.basename ?? 'CSV';
	}

	override async onLoadFile(file: TFile): Promise<void> {
		// Whatever the last file had says nothing about this one.
		this.bom.found(false);
		await this.lookForBom(file);
		await super.onLoadFile(file);
	}

	/** What gets written: the text, and the mark the file had in front of it. */
	override getViewData(): string {
		return this.bom.dress(this.text());
	}

	override async save(clear?: boolean): Promise<void> {
		// Nothing has been loaded yet, or the load failed: there is no text to weigh.
		if (this.doc) this.bom.saving(this.text());
		await super.save(clear);
	}

	override setViewData(data: string, clear: boolean): void {
		const text = stripBom(data);
		this.bom.loaded(text, clear);
		this.show(text, clear);
	}

	/**
	 * The file as text. In source mode that is the textarea, verbatim; otherwise
	 * the document, which for an untouched file is what it was read from.
	 */
	private text(): string {
		if (this.source && this.sourceEl) return this.sourceEl.value;
		return this.doc ? serializeCsv(this.doc) : stripBom(this.data);
	}

	private async lookForBom(file: TFile): Promise<void> {
		try {
			const present = startsWithBom(await this.app.vault.readBinary(file));
			if (file === this.file) this.bom.found(present);
		} catch (error) {
			// Whatever is wrong with the file, the read that follows will say so.
			console.warn('[rich-csv] could not look for a byte order mark in', file.path, error);
		}
	}

	/** Every change ends here, so that nothing asks for a save without saying why. */
	private changed(): void {
		this.bom.changed();
		this.requestSave();
	}

	private show(data: string, clear: boolean): void {
		// Our own save comes back around as a change to the file. Rebuilding then
		// would throw away the selection, the scroll position and the undo stack
		// on every autosave, so an identical document is left alone.
		if (!clear && this.doc && data === serializeCsv(this.doc)) {
			this.data = data;
			return;
		}

		this.data = data;
		if (clear) this.clear();

		this.doc = this.read(data);
		this.history.reset(data);

		if (this.unsafe) {
			// Loud, because it is the one condition under which the plugin will not
			// do the thing it exists to do.
			console.warn('[rich-csv] round-trip check failed, editing disabled for', this.file?.path);
		}

		const path = this.file?.path ?? '';
		this.state = this.host.viewStateFor(path);
		this.applyCompanion(path);
		if (this.source && this.sourceEl) this.sourceEl.value = data;
		this.grid?.setDocument(this.doc, this.state);
		this.updateSourceToggle();
	}

	/**
	 * Puts the formulas, summaries and filters into the state `viewStateFor` just
	 * handed over. Reading a file cannot be done synchronously, so on the first
	 * open of a path the table renders without them and gets them a moment later.
	 */
	private applyCompanion(path: string): void {
		const loaded = this.companion;
		if (loaded && loaded.path === path) {
			this.merge(loaded.value);
			return;
		}

		this.companion = null;
		const state = this.state;
		void this.host.companionFor(path).then((value) => {
			// A different file, or a different load of this one, got here first: that
			// one has its own read on the way and this answer is out of date.
			if (this.state !== state) return;
			this.companion = { path, value };
			this.merge(value);
			this.grid?.setDocument(this.doc, this.state);
		});
	}

	private merge(companion: Companion): void {
		this.state.derived = companion.derived.map((column) => ({ ...column }));
		this.state.summaries = { ...companion.summaries };
		// Only into empty boxes. A file opens with none, so anything in one was
		// typed while the read was still in flight — and an answer from disk
		// arriving in the middle of that would take it away as you watched.
		if (Object.keys(this.state.filters).length === 0) this.state.filters = { ...companion.filters };
	}

	/**
	 * Parse, check, and settle the one thing that is a setting rather than a
	 * property of the file: whether a file that quotes everything keeps doing so
	 * for the fields we add to it.
	 */
	private read(data: string): CsvDocument {
		const doc = parseCsv(data);
		this.unsafe = !verifyRoundTrip(data, doc);
		if (!this.host.settings.preserveQuoteStyle) doc.quoteStyle = 'minimal';
		return doc;
	}

	/**
	 * Re-renders with the current settings. Changes nothing about the file, and
	 * pointedly does not go back through `read`: that would recompute `unsafe`
	 * against text this view produced, which always round-trips, and a file that
	 * opened read-only would quietly become editable.
	 */
	refresh(): void {
		if (this.doc) {
			this.doc.quoteStyle = this.host.settings.preserveQuoteStyle
				? parseCsv(this.text()).quoteStyle
				: 'minimal';
		}
		this.grid?.setDocument(this.doc, this.state);
	}

	override clear(): void {
		this.data = '';
		this.doc = null;
		this.unsafe = false;
		this.state = emptyViewState();
		this.companion = null;
		this.history.reset('');
		this.grid?.setDocument(null, this.state);
	}

	override async onOpen(): Promise<void> {
		this.contentEl.addClass('rich-csv-view');
		this.tableRoot = this.contentEl.createDiv({ cls: 'rich-csv-mount' });
		this.sourceRoot = this.contentEl.createDiv({ cls: 'rich-csv-source' });
		this.sourceRoot.toggleClass('is-hidden', true);

		this.grid = new TableGrid(this.tableRoot, this, this.state);
		this.grid.setDocument(this.doc, this.state);

		this.addActions();
		this.registerShortcuts();

		// Another program can add or drop the mark without changing a word, which is
		// a change Obsidian does not pass on because it cannot see it.
		this.registerEvent(
			this.app.vault.on('modify', (file) => {
				if (this.file && file === this.file) void this.lookForBom(this.file);
			}),
		);
	}

	/** Obsidian's own hook for "this pane is a different size now". */
	override onResize(): void {
		this.grid?.onResize();
	}

	override async onClose(): Promise<void> {
		this.grid?.destroy();
		this.grid = null;
		this.contentEl.empty();
	}

	// -------------------------------------------------------------- GridHost

	get component(): this {
		return this;
	}

	get settings(): RichCsvSettings {
		return this.host.settings;
	}

	get readOnly(): boolean {
		return this.unsafe;
	}

	onDocumentChange(): void {
		if (this.unsafe) return;
		this.history.push(this.text());
		this.changed();
	}

	onViewStateChange(): void {
		const path = this.file?.path;
		if (!path) return;
		// Kept in step here rather than re-read: the change may well have been to a
		// formula, and this is now what the companion file is about to say.
		this.companion = { path, value: companionOf(this.state) };
		this.host.saveViewState(path, this.state);
	}

	// --------------------------------------------------------------- actions

	private addActions(): void {
		this.sourceToggle = this.addAction('lucide-file-code-2', 'Edit as text', () => {
			this.toggleSource();
		});
		this.addAction('lucide-clipboard-copy', 'Copy as a Markdown table', () => {
			void this.copyAsMarkdown();
		});
		this.updateSourceToggle();
	}

	private registerShortcuts(): void {
		// A scope of this view's own: Obsidian's undo belongs to the editor, and
		// there is no editor here to give it to. In source mode there is, and the
		// textarea's own undo is better than ours — hence the pass-through.
		const scope = new Scope(this.app.scope);
		this.scope = scope;

		scope.register(['Mod'], 'z', (event) => {
			if (this.source) return true;
			event.preventDefault();
			this.applyHistory(this.history.undo());
			return false;
		});
		scope.register(['Mod', 'Shift'], 'z', (event) => {
			if (this.source) return true;
			event.preventDefault();
			this.applyHistory(this.history.redo());
			return false;
		});
	}

	private applyHistory(text: string | null): void {
		if (text === null) {
			new Notice('Nothing left to undo in this file.');
			return;
		}
		this.data = text;
		this.doc = this.read(text);
		this.grid?.setDocument(this.doc, this.state);
		this.grid?.focus();
		this.changed();
	}

	/**
	 * The escape hatch. A file the table cannot parse cleanly is still a text
	 * file, and repairing it should not mean finding another editor — least of
	 * all on a phone, where there may not be one.
	 */
	toggleSource(): void {
		this.source = !this.source;

		if (this.source) {
			// Whatever the table has done so far is what the textarea starts from.
			const text = this.text();
			this.sourceRoot.empty();
			const area = this.sourceRoot.createEl('textarea', {
				cls: 'rich-csv-source-area',
				attr: { spellcheck: 'false' },
			});
			area.value = text;
			this.sourceEl = area;
			this.registerDomEvent(area, 'input', () => this.changed());
			area.focus();
		} else {
			// Coming back the other way, the text is the source of truth.
			const text = this.sourceEl?.value ?? stripBom(this.data);
			this.sourceEl = null;
			this.sourceRoot.empty();
			this.show(text, false);
			this.changed();
		}

		this.tableRoot.toggleClass('is-hidden', this.source);
		this.sourceRoot.toggleClass('is-hidden', !this.source);
		this.updateSourceToggle();
	}

	private updateSourceToggle(): void {
		const button = this.sourceToggle;
		if (!button) return;
		setIcon(button, this.source ? 'lucide-table' : 'lucide-file-code-2');
		setTooltip(button, this.source ? 'Back to the table' : 'Edit as text');
		button.toggleClass('is-active', this.source);
	}

	private async copyAsMarkdown(): Promise<void> {
		if (!this.doc || this.doc.rows.length === 0) {
			new Notice('Nothing to copy.');
			return;
		}
		await navigator.clipboard.writeText(toMarkdownTable(toMatrix(this.doc)));
		new Notice('Copied as a Markdown table.');
	}
}
