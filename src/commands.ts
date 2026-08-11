import type { App, Editor, MarkdownFileInfo, MarkdownView } from 'obsidian';
import { Notice } from 'obsidian';

import { fromMatrix } from './csv/model.ts';
import { serializeCsv } from './csv/serialize.ts';
import { findTableAt } from './markdownTable.ts';

/**
 * Turning the pipe table under the cursor into a real CSV file.
 *
 * The note is left alone. Extracting data out of a note and deleting it from
 * the note are two decisions, and a command that makes both on your behalf is
 * one you have to check afterwards. What comes back is a Notice with the path,
 * and the new file open in a tab.
 */

export async function tableToCsvFile(
	app: App,
	editor: Editor,
	context: MarkdownView | MarkdownFileInfo,
): Promise<void> {
	const lines = editor.getValue().split('\n');
	const table = findTableAt(lines, editor.getCursor().line);
	if (!table) {
		new Notice('No Markdown table here.');
		return;
	}

	const note = context.file;
	const folder = note?.parent?.path ?? '';
	const base = note ? note.basename : 'table';
	const path = await availablePath(app, folder, base);

	const doc = fromMatrix(table.rows);
	const file = await app.vault.create(path, serializeCsv(doc));
	await app.workspace.getLeaf(true).openFile(file);
	new Notice(`${table.rows.length - 1} rows written to ${file.path}. The note is unchanged.`);
}

/** True when there is a table to convert — used for the command's `checkCallback`. */
export function hasTableAtCursor(editor: Editor): boolean {
	return findTableAt(editor.getValue().split('\n'), editor.getCursor().line) !== null;
}

/**
 * `Note.csv`, or `Note 2.csv`, and so on. Obsidian has an internal helper for
 * this; it is not in the public API, and quietly overwriting somebody's file is
 * not an acceptable substitute.
 */
async function availablePath(app: App, folder: string, base: string): Promise<string> {
	const prefix = folder ? `${folder}/` : '';
	for (let suffix = 1; suffix < 1000; suffix++) {
		const name = suffix === 1 ? base : `${base} ${suffix}`;
		const path = `${prefix}${name}.csv`;
		if (!app.vault.getAbstractFileByPath(path)) return path;
	}
	throw new Error('Could not find an unused file name.');
}
