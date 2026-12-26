import type {
	App,
	SettingDefinitionBase,
	SettingDefinitionEmpty,
	SettingDefinitionItem,
	SettingSliderControl,
	SettingToggleControl,
} from 'obsidian';
import { PluginSettingTab, Setting } from 'obsidian';

import { DEFAULT_SETTINGS, MAX_COLUMN_WIDTH, MIN_COLUMN_WIDTH } from './state.ts';
import type { RichCsvSettings } from './state.ts';
import type RichCsvPlugin from './main.ts';

type SettingKey = keyof RichCsvSettings;

interface ControlRow extends SettingDefinitionBase {
	control: SettingToggleControl<SettingKey> | SettingSliderControl<SettingKey>;
	render?: never;
}

interface CustomRow extends SettingDefinitionBase {
	control?: never;
	render: (setting: Setting) => void;
}

type Row = ControlRow | CustomRow | SettingDefinitionEmpty;

/**
 * The settings are described once, in `rows()`, and shown in one of two ways.
 * Obsidian 1.13 and later asks for the descriptions, renders them itself and
 * finds them in the settings search. Anything older has never heard of
 * `getSettingDefinitions()` and calls `display()`, which renders the same rows
 * by hand. Obsidian never calls both.
 */
export class RichCsvSettingTab extends PluginSettingTab {
	private readonly plugin: RichCsvPlugin;

	constructor(app: App, plugin: RichCsvPlugin) {
		super(app, plugin);
		this.plugin = plugin;
	}

	override getSettingDefinitions(): SettingDefinitionItem[] {
		return this.rows();
	}

	override getControlValue(key: string): unknown {
		return this.plugin.settings[key as SettingKey];
	}

	/**
	 * Not optional. The inherited version saves `plugin.settings` as the whole of
	 * `data.json`, which here also holds the view state of every file and the
	 * formulas still waiting to move beside theirs.
	 */
	override async setControlValue(key: string, value: unknown): Promise<void> {
		Object.assign(this.plugin.settings, { [key]: value });
		await this.plugin.saveSettings();
	}

	override display(): void {
		const { containerEl } = this;
		containerEl.empty();

		for (const row of this.rows()) {
			const setting = new Setting(containerEl).setName(row.name).setDesc(row.desc ?? '');
			if (row.control) this.addControl(setting, row.control);
			else row.render?.(setting);
		}
	}

	private addControl(setting: Setting, control: ControlRow['control']): void {
		const onChange = (value: unknown): Promise<void> => this.setControlValue(control.key, value);
		if (control.type === 'toggle') {
			setting.addToggle((toggle) =>
				toggle.setValue(this.getControlValue(control.key) as boolean).onChange(onChange),
			);
		} else {
			setting.addSlider((slider) =>
				slider
					.setLimits(control.min, control.max, control.step)
					.setValue(this.getControlValue(control.key) as number)
					.onChange(onChange),
			);
		}
	}

	private rows(): Row[] {
		return [
			{
				name: 'Show row numbers',
				desc: 'The narrow column on the left, holding each row’s place in the file. With a sort active it is the only way to see where a row really lives.',
				control: { type: 'toggle', key: 'showRowNumbers' },
			},
			{
				name: 'Remember sorting and layout',
				desc: 'The sort, the pinned columns, the column widths and the type overrides, per file, in this plugin’s own data — never in the CSV. Turn it off and every file opens unsorted, at its default widths. Filters, formulas and summaries are not affected: those are kept in a file beside the CSV, so they survive this setting and travel with the table.',
				control: { type: 'toggle', key: 'rememberViewState' },
			},
			{
				name: 'Confirm before deleting',
				desc: 'Ask before a row or a column goes. Undo works either way.',
				control: { type: 'toggle', key: 'confirmDestructive' },
			},
			{
				name: 'Default column width',
				desc: `In pixels, for columns you have not resized. Drag a column’s right edge to change one, double-click that edge to reset it. ${MIN_COLUMN_WIDTH}–${MAX_COLUMN_WIDTH}.`,
				control: { type: 'slider', key: 'defaultColumnWidth', min: MIN_COLUMN_WIDTH, max: 400, step: 10 },
			},
			{
				name: 'Follow the file’s quoting style',
				desc: 'When a file quotes every field, quote new values too. Off means quoting only where the format requires it, which in such a file makes the edited cell stand out in the diff.',
				control: { type: 'toggle', key: 'preserveQuoteStyle' },
			},
			{
				name: 'Reset all remembered view state',
				desc: 'Forgets the sorting, pinning, column widths and column types of every file. Filters, formulas and summaries are left alone — they are files in your vault, and deleting those is yours to do.',
				render: (setting) => {
					setting.addButton((button) =>
						button
							.setButtonText('Forget')
							// setWarning for the reason given in modals.ts.
							.setWarning()
							.onClick(() => this.plugin.forgetAllViewState()),
					);
				},
			},
			{
				name: 'Defaults',
				desc: `Row numbers ${DEFAULT_SETTINGS.showRowNumbers ? 'on' : 'off'}, column width ${DEFAULT_SETTINGS.defaultColumnWidth}px. Sorting a table never writes to it, whatever these are set to.`,
				searchable: false,
			},
		];
	}
}
