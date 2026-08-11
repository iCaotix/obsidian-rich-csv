import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { parseCsv } from '../src/csv/parse.ts';
import { serializeCsv } from '../src/csv/serialize.ts';

/**
 * The hand-written round-trip cases in `serialize.test.ts` cover the shapes
 * anyone thought of. This covers the ones nobody did.
 *
 * Fixed seed on purpose: a fuzz test that finds a different bug on every run
 * finds none of them twice, and a failure has to be reproducible from the test
 * name alone. Widen `ITERATIONS` when hunting.
 */

const ITERATIONS = 2000;

/** mulberry32 — small, fast, and identical on every machine. */
function random(seed: number): () => number {
	let state = seed >>> 0;
	return () => {
		state = (state + 0x6d2b79f5) >>> 0;
		let t = Math.imul(state ^ (state >>> 15), 1 | state);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

/**
 * Deliberately includes the characters that mean something to a CSV parser —
 * quotes, delimiters, both line endings — at a much higher rate than any real
 * file would, because those are the only ones that can break the round trip.
 */
const ALPHABET = [...'ab,;\t|"\r\n é', ''];

function randomText(next: () => number, maxLength: number): string {
	const length = Math.floor(next() * maxLength);
	let text = '';
	for (let i = 0; i < length; i++) {
		text += ALPHABET[Math.floor(next() * ALPHABET.length)] ?? '';
	}
	return text;
}

describe('round trip', () => {
	test('parse then serialize returns the original bytes, for anything at all', () => {
		const next = random(20260811);

		for (let i = 0; i < ITERATIONS; i++) {
			const text = randomText(next, 60);
			const doc = parseCsv(text);
			assert.equal(
				serializeCsv(doc),
				text,
				`iteration ${i} did not survive: ${JSON.stringify(text)}`,
			);
		}
	});

	test('and for text that is at least shaped like a CSV', () => {
		const next = random(11082026);

		for (let i = 0; i < ITERATIONS; i++) {
			const rows = 1 + Math.floor(next() * 6);
			const columns = 1 + Math.floor(next() * 4);
			const delimiter = [',', ';', '\t', '|'][Math.floor(next() * 4)] ?? ',';
			const eol = next() < 0.5 ? '\n' : '\r\n';

			const lines: string[] = [];
			for (let row = 0; row < rows; row++) {
				const cells: string[] = [];
				for (let column = 0; column < columns; column++) {
					const value = randomText(next, 8);
					cells.push(next() < 0.4 ? `"${value.replace(/"/g, '""')}"` : value.replace(/["\r\n]/g, ''));
				}
				lines.push(cells.join(delimiter));
			}

			const text = lines.join(eol) + (next() < 0.5 ? eol : '');
			assert.equal(
				serializeCsv(parseCsv(text)),
				text,
				`iteration ${i} did not survive: ${JSON.stringify(text)}`,
			);
		}
	});
});
