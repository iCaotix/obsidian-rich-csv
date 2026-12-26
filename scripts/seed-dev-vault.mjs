/**
 * Writes CSV files into the dev vault to look at the table with.
 *
 * Synthetic on purpose, and chosen for the things that are hard rather than the
 * things that are common: files that quote everything, files that quote
 * nothing, CRLF, a BOM, semicolons, tabs, ragged rows, a column that is almost
 * but not quite numeric, a broken quote, and one file big enough that the
 * virtualised body has to be doing its job.
 *
 * Round-tripping is covered by the tests. What these are for is the part tests
 * cannot see: whether the thing looks right.
 *
 *   node scripts/seed-dev-vault.mjs
 *   node scripts/seed-dev-vault.mjs ~/Git/obsidian-dev-vault 20000
 */

import { access, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

const vault = process.argv[2] ?? path.join(os.homedir(), 'Git', 'obsidian-dev-vault');
const bigRows = Number(process.argv[3] ?? 5000);
const folder = path.join(vault, 'CSV');

if (
	!(await access(path.join(vault, '.obsidian')).then(
		() => true,
		() => false,
	))
) {
	console.error(`Not a vault (no .obsidian folder): ${vault}\n`);
	process.exit(1);
}

await mkdir(folder, { recursive: true });

const files = {};

// The vault case from the research: a procurement queue with a hand-numbered
// status column, which sorts correctly as text only by luck.
files['Downloadliste.csv'] = [
	'title,status,year,type,link',
	'20.000 Meilen unter dem Meer (1954),2 - Not found,1954,Film,',
	'Der Pate,3 - Done,1972,Film,https://example.com/1',
	'"Die Ritter der Kokosnuß",1 - Pending search,1975,Film,',
	'Chernobyl,3 - Done,2019,Serie,https://example.com/2',
	'Arrival,1 - Pending search,2016,Film,',
	'Das Boot,2 - Not found,1981,Film,',
	'Andor,3 - Done,2022,Serie,',
	'Dune,1 - Pending search,2021,Film,',
	'Nope,,2022,Film,',
	'Ran,3 - Done,1985,Film,',
	'',
].join('\n');

// Every field quoted, the way an exporter does it. Editing one cell here must
// not unquote the rest.
files['Quoted everything.csv'] = [
	'"name","note","amount"',
	'"Alpha","says ""hello""","10"',
	'"Beta","has, a comma","9"',
	'"Gamma","two',
	'lines","100"',
	'',
].join('\n');

// Semicolons, CRLF and a BOM: the shape a German Excel produces.
files['Excel export.csv'] = `﻿${['Datum;Betrag;Kategorie', '11.08.2026;12,50;Essen', '01.08.2026;3.99;Kaffee', '31.12.2025;120;Miete', ''].join('\r\n')}`;

files['Tab separated.tsv.csv'] = ['id\tname\tactive', '1\tone\ttrue', '2\ttwo\tfalse', '3\tthree\tyes', ''].join('\n');

// Rows of different lengths, which is legal and must stay as it is.
files['Ragged.csv'] = ['a,b,c,d', '1,2,3,4', '5', '6,7', '8,9,10,11', ''].join('\n');

// Sorts wrongly as text and rightly as a number, which is the whole argument
// for inferring a column type.
files['Numbers.csv'] = ['item,count,ratio', 'nine,9,0.5', 'ten,10,1.25', 'one hundred,100,-3', 'eleven,11,', ''].join(
	'\n',
);

// Opens editable, with a banner that names the row and the field.
files['Broken quote.csv'] = ['name,note', 'Alpha,"never closed', 'Beta,fine', ''].join('\n');

files['Empty.csv'] = '';
files['Header only.csv'] = 'name,value\n';

// No trailing newline, on purpose: adding one is a diff.
files['No trailing newline.csv'] = ['a,b', '1,2', '3,4'].join('\n');

// The load case. Fixed pseudo-random values so two runs give the same file.
const rows = ['id,name,status,score,date,note'];
const statuses = ['1 - Pending search', '2 - Not found', '3 - Done'];
let seed = 1;
const next = () => {
	seed = (seed * 1103515245 + 12345) % 2147483648;
	return seed / 2147483648;
};
for (let i = 1; i <= bigRows; i++) {
	const day = String(1 + Math.floor(next() * 28)).padStart(2, '0');
	const month = String(1 + Math.floor(next() * 12)).padStart(2, '0');
	rows.push(
		[
			i,
			`Item ${i}`,
			statuses[Math.floor(next() * statuses.length)],
			Math.round(next() * 10000) / 100,
			`2026-${month}-${day}`,
			next() < 0.1 ? '"a note, with a comma"' : '',
		].join(','),
	);
}
files[`Large ${bigRows}.csv`] = rows.join('\n') + '\n';

for (const [name, content] of Object.entries(files)) {
	await writeFile(path.join(folder, name), content, 'utf8');
}

console.log(`Wrote ${Object.keys(files).length} files to ${folder}`);
console.log('Open one from the file explorer. The large file is the one to scroll.');
