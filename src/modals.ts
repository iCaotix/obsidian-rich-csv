import type { App } from 'obsidian';
import { Modal, Setting } from 'obsidian';

import { FUNCTIONS, formulaError } from './table/formula.ts';

/**
 * The dialogs a table needs: "are you sure" before something irreversible,
 * "what should it be called" for a header, and the formula editor.
 *
 * All of them resolve rather than call back, because every caller is already in
 * an async handler and a promise keeps the operation in one place instead of
 * splitting it across a continuation.
 */

interface ConfirmOptions {
	title: string;
	message: string;
	/** The label on the button that does the thing. */
	cta: string;
	destructive?: boolean;
}

export function confirm(app: App, options: ConfirmOptions): Promise<boolean> {
	return new Promise((resolve) => {
		new ConfirmModal(app, options, resolve).open();
	});
}

class ConfirmModal extends Modal {
	private readonly options: ConfirmOptions;
	private readonly resolve: (value: boolean) => void;
	private answered = false;

	constructor(app: App, options: ConfirmOptions, resolve: (value: boolean) => void) {
		super(app);
		this.options = options;
		this.resolve = resolve;
	}

	override onOpen(): void {
		this.titleEl.setText(this.options.title);
		this.contentEl.createEl('p', { text: this.options.message });

		new Setting(this.contentEl)
			.addButton((button) =>
				button.setButtonText('Cancel').onClick(() => {
					this.close();
				}),
			)
			.addButton((button) => {
				button.setButtonText(this.options.cta).onClick(() => {
					this.answered = true;
					this.close();
				});
				// setWarning rather than setDestructive: the latter arrived in 1.13
				// and this plugin runs on 1.8.
				if (this.options.destructive) button.setWarning();
				else button.setCta();
				// Enter confirms, which is what a keyboard-driven table wants.
				button.buttonEl.focus();
			});
	}

	override onClose(): void {
		this.contentEl.empty();
		// Closing by Escape or by clicking away is a "no", and there is exactly
		// one place that decides that.
		this.resolve(this.answered);
	}
}

interface PromptOptions {
	title: string;
	label: string;
	value?: string;
	cta?: string;
}

/** Resolves with the text, or null when the dialog was dismissed. */
export function prompt(app: App, options: PromptOptions): Promise<string | null> {
	return new Promise((resolve) => {
		new PromptModal(app, options, resolve).open();
	});
}

class PromptModal extends Modal {
	private readonly options: PromptOptions;
	private readonly resolve: (value: string | null) => void;
	private value: string;
	private submitted = false;

	constructor(app: App, options: PromptOptions, resolve: (value: string | null) => void) {
		super(app);
		this.options = options;
		this.resolve = resolve;
		this.value = options.value ?? '';
	}

	override onOpen(): void {
		this.titleEl.setText(this.options.title);

		const setting = new Setting(this.contentEl).setName(this.options.label).addText((text) => {
			text.setValue(this.value).onChange((value) => {
				this.value = value;
			});
			text.inputEl.focus();
			text.inputEl.select();
			text.inputEl.addEventListener('keydown', (event) => {
				if (event.key !== 'Enter') return;
				event.preventDefault();
				this.submit();
			});
		});
		setting.controlEl.addClass('rich-csv-prompt-control');

		new Setting(this.contentEl).addButton((button) =>
			button
				.setButtonText(this.options.cta ?? 'Save')
				.setCta()
				.onClick(() => {
					this.submit();
				}),
		);
	}

	private submit(): void {
		this.submitted = true;
		this.close();
	}

	override onClose(): void {
		this.contentEl.empty();
		this.resolve(this.submitted ? this.value : null);
	}
}

interface CellOptions {
	/** The column's name, which is what the cell is about. */
	title: string;
	/** "Row 7", so it is clear which cell this is when the table is out of sight. */
	where: string;
	value: string;
}

/** Resolves with the new text, or null when the dialog was dismissed. */
export function editCell(app: App, options: CellOptions): Promise<string | null> {
	return new Promise((resolve) => {
		new CellModal(app, options, resolve).open();
	});
}

/**
 * Editing one cell, in a dialog.
 *
 * This exists for phones, and for one reason: focusing a text box *inside* the
 * table makes the software keyboard appear, and the view's box collapses to a
 * couple of hundred pixels while it is up — the table disappears and the edit
 * goes with it. A modal is the one thing on mobile Obsidian that is laid out
 * against the app rather than against our view, so the keyboard has nothing of
 * ours to squeeze. The desktop keeps the in-cell editor, where there is no
 * keyboard to make room for.
 *
 * Which is also why **the buttons are above the text box** rather than under it,
 * where every other dialog here puts them. The keyboard covers the bottom of the
 * screen; a Save button below a textarea that is itself below the keyboard's top
 * edge is a button nobody can reach. Above the box it is next to the title, in
 * the part of the dialog the keyboard cannot reach.
 */
class CellModal extends Modal {
	private readonly options: CellOptions;
	private readonly resolve: (value: string | null) => void;
	private value: string;
	private submitted = false;

	constructor(app: App, options: CellOptions, resolve: (value: string | null) => void) {
		super(app);
		this.options = options;
		this.resolve = resolve;
		this.value = options.value;
	}

	override onOpen(): void {
		this.titleEl.setText(this.options.title);
		this.contentEl.addClass('rich-csv-cell-modal');

		const bar = this.contentEl.createDiv({ cls: 'rich-csv-cell-actions' });
		const cancel = bar.createEl('button', { text: 'Cancel' });
		cancel.addEventListener('click', () => this.close());
		bar.createDiv({ cls: 'rich-csv-cell-where', text: this.options.where });
		const save = bar.createEl('button', { cls: 'mod-cta', text: 'Save' });
		save.addEventListener('click', () => this.submit());

		const area = this.contentEl.createEl('textarea', {
			cls: 'rich-csv-cell-input',
			attr: { rows: '3', spellcheck: 'false', enterkeyhint: 'done' },
		});
		area.value = this.value;
		area.addEventListener('input', () => {
			this.value = area.value;
		});
		area.addEventListener('keydown', (event) => {
			// The same rule as the table: Enter commits, Shift+Enter is a newline.
			// A phone's keyboard has no Shift+Enter, which is why the button below
			// says "Save" rather than relying on the key.
			if (event.key !== 'Enter' || event.shiftKey) return;
			event.preventDefault();
			this.submit();
		});
		area.focus();
		area.setSelectionRange(area.value.length, area.value.length);
	}

	private submit(): void {
		this.submitted = true;
		this.close();
	}

	override onClose(): void {
		this.contentEl.empty();
		this.resolve(this.submitted ? this.value : null);
	}
}

export interface FormulaDraft {
	name: string;
	formula: string;
}

interface FormulaOptions extends FormulaDraft {
	title: string;
	cta: string;
	/** The column names the formula can refer to, listed so they need not be remembered. */
	columns: string[];
}

/** Resolves with the name and formula, or null when the dialog was dismissed. */
export function formulaPrompt(app: App, options: FormulaOptions): Promise<FormulaDraft | null> {
	return new Promise((resolve) => {
		new FormulaModal(app, options, resolve).open();
	});
}

/**
 * The formula editor.
 *
 * It checks as you type and refuses to close on something that does not parse,
 * which is the one place this plugin is willing to be obstructive: a column
 * saved with a broken formula is a column of `#error` in every row, and the
 * dialog already knows what is wrong with it.
 *
 * What it cannot check is whether the column names exist — the dialog has the
 * names but a formula may be typed against a file that is about to change — so
 * those are listed instead, and a name that turns out to be wrong shows up as an
 * error in the cells rather than here.
 */
class FormulaModal extends Modal {
	private readonly options: FormulaOptions;
	private readonly resolve: (value: FormulaDraft | null) => void;
	private draft: FormulaDraft;
	private submitted = false;
	private errorEl: HTMLElement | null = null;

	constructor(app: App, options: FormulaOptions, resolve: (value: FormulaDraft | null) => void) {
		super(app);
		this.options = options;
		this.resolve = resolve;
		this.draft = { name: options.name, formula: options.formula };
	}

	override onOpen(): void {
		this.titleEl.setText(this.options.title);
		this.contentEl.addClass('rich-csv-formula-modal');

		new Setting(this.contentEl).setName('Column name').addText((text) => {
			text.setValue(this.draft.name).onChange((value) => {
				this.draft.name = value;
			});
			text.inputEl.focus();
			text.inputEl.select();
		});

		const formula = new Setting(this.contentEl)
			.setName('Formula')
			.setDesc('Columns go in brackets. Nothing here is ever written to the CSV.')
			.addTextArea((area) => {
				area.setValue(this.draft.formula).onChange((value) => {
					this.draft.formula = value;
					this.showError();
				});
				area.inputEl.rows = 3;
				area.inputEl.spellcheck = false;
				area.inputEl.addClass('rich-csv-formula-input');
				area.inputEl.addEventListener('keydown', (event) => {
					// Enter submits, as everywhere else here; a formula long enough to
					// want a line break in it can still have one with Shift.
					if (event.key !== 'Enter' || event.shiftKey) return;
					event.preventDefault();
					this.submit();
				});
			});
		formula.controlEl.addClass('rich-csv-formula-control');

		this.errorEl = this.contentEl.createDiv({ cls: 'rich-csv-formula-error' });
		this.showError();

		this.reference();

		new Setting(this.contentEl)
			.addButton((button) =>
				button.setButtonText('Cancel').onClick(() => {
					this.close();
				}),
			)
			.addButton((button) =>
				button
					.setButtonText(this.options.cta)
					.setCta()
					.onClick(() => this.submit()),
			);
	}

	/** The two things nobody remembers: what the columns are called, and what the functions are. */
	private reference(): void {
		const details = this.contentEl.createEl('details', { cls: 'rich-csv-formula-help' });
		details.createEl('summary', { text: 'Columns and functions' });

		const columns = details.createDiv({ cls: 'rich-csv-formula-columns' });
		columns.createEl('p', {
			cls: 'setting-item-description',
			text: this.options.columns.length > 0 ? 'Click a column to insert it.' : 'This file has no named columns yet.',
		});
		for (const name of this.options.columns) {
			const chip = columns.createEl('button', { cls: 'rich-csv-formula-chip', text: `[${name}]` });
			chip.addEventListener('click', (event) => {
				event.preventDefault();
				this.insert(`[${name}]`);
			});
		}

		const list = details.createEl('ul', { cls: 'rich-csv-formula-functions' });
		for (const spec of Object.values(FUNCTIONS)) {
			const item = list.createEl('li');
			item.createEl('code', { text: spec.signature });
			item.createSpan({ text: ` ${spec.summary}` });
		}
	}

	private insert(text: string): void {
		const input = this.contentEl.querySelector<HTMLTextAreaElement>('.rich-csv-formula-input');
		if (!input) return;
		const at = input.selectionStart ?? input.value.length;
		input.value = `${input.value.slice(0, at)}${text}${input.value.slice(input.selectionEnd ?? at)}`;
		this.draft.formula = input.value;
		input.focus();
		input.setSelectionRange(at + text.length, at + text.length);
		this.showError();
	}

	private showError(): void {
		const error = this.errorEl;
		if (!error) return;
		const message = this.draft.formula.trim() === '' ? null : formulaError(this.draft.formula);
		error.setText(message ?? '');
		error.toggleClass('is-visible', message !== null);
	}

	private submit(): void {
		if (formulaError(this.draft.formula) !== null) {
			this.showError();
			return;
		}
		this.submitted = true;
		this.close();
	}

	override onClose(): void {
		this.contentEl.empty();
		this.resolve(this.submitted ? this.draft : null);
	}
}
