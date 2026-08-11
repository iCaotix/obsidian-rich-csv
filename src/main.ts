import { Plugin, TFile } from 'obsidian';

import { hasTableAtCursor, tableToCsvFile } from './commands.ts';
import { RichCsvSettingTab } from './settings.ts';
import type { RichCsvSettings, StoredViewState } from './state.ts';
import { DEFAULT_SETTINGS, fromStored, isDefaultState, parseData, pruneFiles, renamePath, toStored } from './state.ts';
import type { ViewState } from './table/viewModel.ts';
import { RICH_CSV_VIEW, RichCsvView } from './view.ts';
import type { ViewHost } from './view.ts';

export default class RichCsvPlugin extends Plugin implements ViewHost {
	override settings: RichCsvSettings = { ...DEFAULT_SETTINGS };
	/** Sort, filters, pinning, widths and column types, per file path. */
	private files: Record<string, StoredViewState> = {};

	override async onload(): Promise<void> {
		const data = parseData(await this.loadData());
		this.settings = data.settings;
		this.files = data.files;

		this.registerView(RICH_CSV_VIEW, (leaf) => new RichCsvView(leaf, this));
		// One plugin per extension: whichever registers `csv` wins, and CSV Lite,
		// CSV Editor and csvzall all want the same one.
		this.registerExtensions(['csv'], RICH_CSV_VIEW);

		this.addSettingTab(new RichCsvSettingTab(this.app, this));
		this.addCommands();
		this.followFiles();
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
	 * deletion has to take it away. Neither touches the file itself.
	 */
	private followFiles(): void {
		this.registerEvent(
			this.app.vault.on('rename', (file, oldPath) => {
				if (!(file instanceof TFile) || file.extension !== 'csv') return;
				if (renamePath(this.files, oldPath, file.path)) void this.persist();
			}),
		);
		this.registerEvent(
			this.app.vault.on('delete', (file) => {
				if (!(file instanceof TFile) || !(file.path in this.files)) return;
				delete this.files[file.path];
				void this.persist();
			}),
		);
	}

	private persist(): Promise<void> {
		return this.saveData({ settings: this.settings, files: this.files });
	}

	// -------------------------------------------------------------- ViewHost

	viewStateFor(path: string): ViewState {
		if (!this.settings.rememberViewState) return fromStored(undefined);
		return fromStored(this.files[path]);
	}

	saveViewState(path: string, state: ViewState): void {
		if (!this.settings.rememberViewState || !path) return;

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
