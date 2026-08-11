import type { App } from 'obsidian';
import { Modal, Setting } from 'obsidian';

/**
 * The two dialogs a table needs: "are you sure" before something irreversible,
 * and "what should it be called" for a header.
 *
 * Both resolve rather than call back, because every caller is already in an
 * async handler and a promise keeps the operation in one place instead of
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
