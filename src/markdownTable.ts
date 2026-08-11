/**
 * Markdown pipe tables in and out.
 *
 * This exists because of a specific migration: notes whose data used to live in
 * a `.csv` and now lives in a hand-maintained pipe table, where every edit
 * re-aligns every column and the diff says nothing. Converting one out to a
 * `.csv` should not be a retyping job.
 *
 * No Obsidian import — the commands that use it are in `commands.ts`.
 */

export interface TableRegion {
	/** Zero-based, inclusive. */
	start: number;
	/** Zero-based, inclusive. */
	end: number;
	rows: string[][];
}

/** A `| --- | :--: |` separator, which is what makes a run of pipes a table. */
const SEPARATOR = /^\s*\|?\s*:?-{1,}:?\s*(\|\s*:?-{1,}:?\s*)*\|?\s*$/;

function isTableLine(line: string): boolean {
	return line.includes('|') && line.trim() !== '';
}

/**
 * Splits one row on unescaped pipes, dropping the leading and trailing ones.
 *
 * `\|` inside a cell is a literal pipe in GFM and stays one here; every other
 * escape is left exactly as written, because this is a table cell and not
 * markdown we are rendering.
 */
export function splitRow(line: string): string[] {
	const cells: string[] = [];
	let current = '';

	for (let i = 0; i < line.length; i++) {
		const char = line[i];
		if (char === '\\' && line[i + 1] === '|') {
			current += '|';
			i++;
			continue;
		}
		if (char === '|') {
			cells.push(current);
			current = '';
			continue;
		}
		current += char;
	}
	cells.push(current);

	// A well-formed row is fenced by pipes, which leaves an empty cell at each
	// end. A row without them is still a row.
	if (cells.length > 1 && cells[0]?.trim() === '') cells.shift();
	if (cells.length > 1 && cells[cells.length - 1]?.trim() === '') cells.pop();

	return cells.map((cell) => cell.trim());
}

/**
 * The pipe table containing `line`, or null.
 *
 * Requires a separator row, so a paragraph that happens to contain pipes is not
 * mistaken for data.
 */
export function findTableAt(lines: readonly string[], line: number): TableRegion | null {
	if (!isTableLine(lines[line] ?? '')) return null;

	let start = line;
	while (start > 0 && isTableLine(lines[start - 1] ?? '')) start--;

	let end = line;
	while (end < lines.length - 1 && isTableLine(lines[end + 1] ?? '')) end++;

	const block = lines.slice(start, end + 1);
	const separator = block.findIndex((candidate) => SEPARATOR.test(candidate));
	if (separator !== 1) return null;

	const rows = block.filter((_, index) => index !== separator).map(splitRow);
	return { start, end, rows };
}

/** Every pipe table in a document, in order. */
export function findTables(lines: readonly string[]): TableRegion[] {
	const tables: TableRegion[] = [];
	let line = 0;
	while (line < lines.length) {
		const table = findTableAt(lines, line);
		if (table) {
			tables.push(table);
			line = table.end + 1;
			continue;
		}
		line++;
	}
	return tables;
}

/**
 * Renders rows as a padded pipe table.
 *
 * Padding is cosmetic and makes the source readable, which is the only reason
 * anyone keeps data in a pipe table by hand. Cells are truncated by nothing:
 * a long cell makes a wide table.
 */
export function toMarkdownTable(rows: readonly (readonly string[])[]): string {
	if (rows.length === 0) return '';

	const width = rows.reduce((max, row) => Math.max(max, row.length), 0);
	const escaped = rows.map((row) => {
		const cells: string[] = [];
		for (let i = 0; i < width; i++) cells.push(escapeCell(row[i] ?? ''));
		return cells;
	});

	const widths: number[] = [];
	for (let i = 0; i < width; i++) {
		widths.push(escaped.reduce((max, row) => Math.max(max, (row[i] ?? '').length), 3));
	}

	const line = (cells: readonly string[]) =>
		`| ${cells.map((cell, i) => cell.padEnd(widths[i] ?? 0)).join(' | ')} |`;

	const header = escaped[0] ?? [];
	const out = [line(header), line(widths.map((size) => '-'.repeat(size)))];
	for (const row of escaped.slice(1)) out.push(line(row));
	return out.join('\n');
}

/**
 * A newline inside a cell cannot survive a pipe table — the table would end
 * there. `<br>` is what GFM readers expect and what Obsidian renders.
 */
function escapeCell(value: string): string {
	return value.replace(/\|/g, '\\|').replace(/\r\n|\r|\n/g, '<br>');
}
