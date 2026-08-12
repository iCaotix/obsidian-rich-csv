import { Plugin, TFile, debounce } from 'obsidian';

import { hasTableAtCursor, tableToCsvFile } from './commands.ts';
import type { Companion } from './companion.ts';
import {
	companionOf,
	companionPath,
	emptyCompanion,
	isEmptyCompanion,
	parseCompanion,
	serializeCompanion,
} from './companion.ts';
import { RichCsvSettingTab } from './settings.ts';
import type { RichCsvSettings, StoredViewState } from './state.ts';
import { DEFAULT_SETTINGS, fromStored, isDefaultState, parseData, pruneFiles, renamePath, toStored } from './state.ts';
import type { ViewState } from './table/viewModel.ts';
import { RICH_CSV_VIEW, RichCsvView } from './view.ts';
import type { ViewHost } from './view.ts';

/** How long a filter box has to stand still before its companion file is written. */
const COMPANION_SAVE_DELAY = 800;

export default class RichCsvPlugin extends Plugin implements ViewHost {
	override settings: RichCsvSettings = { ...DEFAULT_SETTINGS };
	/** Sort, pinning, widths and column types, per file path. */
	private files: Record<string, StoredViewState> = {};
	/** Formulas and filters from a `data.json` old enough to have held them, awaiting a home. */
	private legacy: Record<string, Companion> = {};
	/**
	 * What each companion file said last time we touched it, keyed by its own
	 * path — `null` for one we know is not there. Every view-state change asks to
	 * save; this is what makes a change that changes nothing not rewrite a file.
	 */
	private readonly written = new Map<string, string | null>();
	/**
	 * Companions with a change waiting to be written, keyed by the CSV's path.
	 *
	 * A filter lives in the companion file now, and a filter is *typed*: without
	 * this, `> 80` is eight writes to a file in the user's vault, and every one of
	 * them is a sync round trip and a line in a git diff. The last keystroke is
	 * the one that reaches disk.
	 */
	private readonly unsaved = new Map<string, Companion>();
	private readonly saveCompanions = debounce(() => this.flushCompanions(), COMPANION_SAVE_DELAY, true);
	/**
	 * Companion reads and writes run one after another. Two changes in quick
	 * succession — adding a column and renaming it — would otherwise both find no
	 * file there and both try to create one, and the loser's contents are the ones
	 * on screen.
	 */
	private pending: Promise<unknown> = Promise.resolve();

	override async onload(): Promise<void> {
		const data = parseData(await this.loadData());
		this.settings = data.settings;
		this.files = data.files;
		this.legacy = data.legacy;

		this.registerView(RICH_CSV_VIEW, (leaf) => new RichCsvView(leaf, this));
		// One plugin per extension: whichever registers `csv` wins, and CSV Lite,
		// CSV Editor and csvzall all want the same one.
		this.registerExtensions(['csv'], RICH_CSV_VIEW);

		this.addSettingTab(new RichCsvSettingTab(this.app, this));
		this.addCommands();
		this.followFiles();
	}

	/**
	 * A change made in the last second of a session is still a change. The write
	 * itself cannot be waited for here — Obsidian does not wait — but it is
	 * started, and a companion file is not what the CSV depends on.
	 */
	override onunload(): void {
		this.saveCompanions.cancel();
		this.flushCompanions();
	}

	private addCommands(): void {
		this.addCommand({
			id: 'table-to-csv-file',
			name: 'Convert Markdown table to a CSV file',
			editorCheckCallback: (checking, editor, context) => {
				if (checking) return hasTableAtCursor(editor);
				void tableToCsvFile(this.app, editor, context);
				return true;
			},
		});

		this.addCommand({
			id: 'toggle-source',
			name: 'Toggle between the table and the plain text',
			checkCallback: (checking) => {
				const view = this.app.workspace.getActiveViewOfType(RichCsvView);
				if (!view) return false;
				if (!checking) view.toggleSource();
				return true;
			},
		});
	}

	/**
	 * View state is stored under a path, so a move has to take it along and a
	 * deletion has to take it away. Neither touches the CSV itself — but the
	 * companion file is named after it, so that one really is renamed and deleted
	 * alongside, or a rename would silently drop a file's formulas and a delete
	 * would leave an orphan behind.
	 */
	private followFiles(): void {
		this.registerEvent(
			this.app.vault.on('rename', (file, oldPath) => {
				if (!(file instanceof TFile) || file.extension !== 'csv') return;
				if (renamePath(this.files, oldPath, file.path)) void this.persist();
				const carried = this.legacy[oldPath];
				if (carried) {
					delete this.legacy[oldPath];
					this.legacy[file.path] = carried;
				}
				// A write still waiting is for this file, not for its old name: left
				// where it was, it would land beside a CSV that is no longer there.
				const waiting = this.unsaved.get(oldPath);
				if (waiting) {
					this.unsaved.delete(oldPath);
					this.unsaved.set(file.path, waiting);
				}
				void this.queue(() => this.renameCompanion(oldPath, file.path));
			}),
		);
		this.registerEvent(
			this.app.vault.on('delete', (file) => {
				if (!(file instanceof TFile) || file.extension !== 'csv') return;
				if (file.path in this.files) {
					delete this.files[file.path];
					void this.persist();
				}
				delete this.legacy[file.path];
				// Or the write lands after the delete and leaves the orphan behind.
				this.unsaved.delete(file.path);
				void this.queue(() => this.trashCompanion(companionPath(file.path)));
			}),
		);
	}

	private persist(): Promise<void> {
		return this.saveData({ settings: this.settings, files: this.files, legacy: this.legacy });
	}

	// ------------------------------------------------------- companion files

	private queue<T>(work: () => Promise<T>): Promise<T> {
		const next = this.pending.then(work);
		// The chain must not be poisoned by one failure, and each step already says
		// what went wrong on its way past.
		this.pending = next.then(
			() => undefined,
			() => undefined,
		);
		return next;
	}

	/**
	 * The formulas and summaries for a CSV, from the file beside it.
	 *
	 * A `data.json` written before they lived there gets one file's worth moved
	 * out here, on open, once. Only for a file actually opened: writing a
	 * companion into every folder the plugin has ever remembered a sort for, at
	 * startup, is not a migration anybody asked to watch happen.
	 */
	private async readCompanion(path: string): Promise<Companion> {
		// A change still waiting to be written is newer than the file it is waiting
		// for: a second view of the same CSV must not read around it.
		const waiting = this.unsaved.get(path);
		if (waiting) return companionOf(waiting);

		const file = companionPath(path);
		const existing = this.app.vault.getFileByPath(file);

		if (existing) {
			try {
				const text = await this.app.vault.read(existing);
				this.written.set(file, text);
				return parseCompanion(text);
			} catch (error) {
				console.warn('[rich-csv] could not read', file, error);
				return emptyCompanion();
			}
		}

		this.written.set(file, null);
		const carried = this.legacy[path];
		if (!carried) return emptyCompanion();

		delete this.legacy[path];
		await this.writeCompanion(path, carried);
		try {
			await this.persist();
		} catch (error) {
			console.warn('[rich-csv] could not record the move of', file, error);
		}
		return carried;
	}

	/** Everything waiting, in one go. Also what closing Obsidian runs. */
	private flushCompanions(): void {
		const waiting = [...this.unsaved];
		this.unsaved.clear();
		for (const [path, companion] of waiting) void this.queue(() => this.writeCompanion(path, companion));
	}

	private async trashCompanion(file: string): Promise<void> {
		try {
			await this.deleteCompanion(file);
		} catch (error) {
			this.written.delete(file);
			console.warn('[rich-csv] could not delete', file, error);
		}
	}

	/** Writes the file, or deletes it when there is nothing left to put in it. */
	private async writeCompanion(path: string, companion: Companion): Promise<void> {
		const file = companionPath(path);
		const text = isEmptyCompanion(companion) ? null : serializeCompanion(companion);
		if (this.written.get(file) === text) return;
		this.written.set(file, text);

		try {
			if (text === null) {
				await this.deleteCompanion(file);
				return;
			}
			const existing = this.app.vault.getFileByPath(file);
			if (existing) await this.app.vault.modify(existing, text);
			else await this.app.vault.create(file, text);
		} catch (error) {
			// The cache now claims something that is not on disk, so forget it and
			// let the next save try again from scratch.
			this.written.delete(file);
			console.warn('[rich-csv] could not write', file, error);
		}
	}

	private async deleteCompanion(file: string): Promise<void> {
		const existing = this.app.vault.getFileByPath(file);
		this.written.set(file, null);
		// To the trash rather than gone: it is a file in the user's vault, whatever
		// wrote it, and their own setting decides what deleting one means.
		if (existing) await this.app.fileManager.trashFile(existing);
	}

	private async renameCompanion(from: string, to: string): Promise<void> {
		const source = companionPath(from);
		const target = companionPath(to);
		const existing = this.app.vault.getFileByPath(source);
		if (!existing) return;

		const text = this.written.get(source);
		this.written.delete(source);
		if (text !== undefined) this.written.set(target, text);
		// A file already sitting at the target is left alone: overwriting it would
		// be this plugin destroying something on the strength of a naming rule.
		if (this.app.vault.getFileByPath(target)) return;
		try {
			await this.app.fileManager.renameFile(existing, target);
		} catch (error) {
			this.written.delete(target);
			console.warn('[rich-csv] could not rename', source, error);
		}
	}

	// -------------------------------------------------------------- ViewHost

	viewStateFor(path: string): ViewState {
		if (!this.settings.rememberViewState) return fromStored(undefined);
		return fromStored(this.files[path]);
	}

	/**
	 * Not gated on "remember sorting and filters". That setting is about this
	 * plugin quietly keeping notes on how you left a pane; a companion file is a
	 * thing you made, sitting where you can see it, and turning the setting off
	 * should not hide it or start overwriting it with nothing.
	 */
	companionFor(path: string): Promise<Companion> {
		if (!path) return Promise.resolve(emptyCompanion());
		return this.queue(() => this.readCompanion(path));
	}

	saveViewState(path: string, state: ViewState): void {
		if (!path) return;
		// Taken now, written in a moment: `state` goes on being edited, and what
		// belongs in the file is what it said at this call.
		this.unsaved.set(path, companionOf(state));
		this.saveCompanions();
		if (!this.settings.rememberViewState) return;

		const stored = toStored(state);
		// Re-inserted rather than updated in place, so insertion order is recency
		// order and `pruneFiles` can evict what has not been looked at in longest.
		delete this.files[path];
		if (!isDefaultState(stored)) this.files[path] = stored;
		pruneFiles(this.files);

		void this.persist();
	}

	async saveSettings(): Promise<void> {
		await this.persist();
		// Row numbers, widths and quoting style change what every open table does.
		for (const leaf of this.app.workspace.getLeavesOfType(RICH_CSV_VIEW)) {
			if (leaf.view instanceof RichCsvView) leaf.view.refresh();
		}
	}

	async forgetAllViewState(): Promise<void> {
		this.files = {};
		await this.saveSettings();
	}
}
