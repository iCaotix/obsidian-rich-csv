import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import type { FormulaValue } from '../src/table/formula.ts';
import { FormulaError, evaluate, formatValue, formulaError, parseFormula } from '../src/table/formula.ts';

const ROW: Record<string, string> = {
	title: 'Zulu',
	price: '12.5',
	quantity: '3',
	discount: '',
	when: '2026-08-11',
	done: 'yes',
};

function lookup(name: string): FormulaValue {
	const value = ROW[name.trim().toLowerCase()];
	if (value === undefined) throw new FormulaError(`There is no column called “${name}”.`);
	return value === '' ? null : value;
}

function run(source: string): FormulaValue {
	return evaluate(parseFormula(source), lookup);
}

function text(source: string): string {
	return formatValue(run(source));
}

describe('arithmetic', () => {
	test('reads columns and multiplies them', () => {
		assert.equal(text('[price] * [quantity]'), '37.5');
	});

	test('follows the precedence a spreadsheet would', () => {
		assert.equal(text('1 + 2 * 3'), '7');
		assert.equal(text('(1 + 2) * 3'), '9');
		assert.equal(text('-[quantity] + 1'), '-2');
	});

	test('rounds the floating point noise away', () => {
		// 0.1 + 0.2 really is 0.30000000000000004, and nobody wants to see that in
		// a column of prices.
		assert.equal(text('0.1 + 0.2'), '0.3');
	});

	test('dividing by zero says so rather than showing infinity', () => {
		assert.throws(() => run('[price] / 0'), FormulaError);
	});
});

describe('blanks', () => {
	test('a blank cell makes the answer blank, not zero', () => {
		// The row has no discount. `12.5 - 0` would be a number this file does not
		// contain, arrived at by inventing the missing value.
		assert.equal(text('[price] - [discount]'), '');
	});

	test('and can be given a value on purpose', () => {
		assert.equal(text('[price] - coalesce([discount], 0)'), '12.5');
		assert.equal(text('if(isblank([discount]), "none", [discount])'), 'none');
	});

	test('a comparison with a blank is blank, not false', () => {
		assert.equal(text('[discount] > 0'), '');
	});

	test('sum and min skip them rather than counting them as zero', () => {
		assert.equal(text('sum([price], [discount], [quantity])'), '15.5');
		assert.equal(text('min([price], [discount], [quantity])'), '3');
	});
});

describe('text that is not a number', () => {
	test('is an error in that row, and says which value it was', () => {
		assert.throws(() => run('[title] * 2'), /Zulu/);
	});

	test('but is fine anywhere text is what was wanted', () => {
		assert.equal(text('lower([title]) & "-" & [quantity]'), 'zulu-3');
		assert.equal(text('len([title])'), '4');
	});
});

describe('comparison and logic', () => {
	test('numbers compare as numbers even though the cells are text', () => {
		assert.equal(text('[quantity] > 10'), 'false');
		assert.equal(text('[price] >= 12.5'), 'true');
	});

	test('text compares as text', () => {
		assert.equal(text('[title] = "Zulu"'), 'true');
		assert.equal(text('[title] != "Alpha"'), 'true');
	});

	test('and and or short-circuit, so a guard actually guards', () => {
		// The right-hand side would throw on its own.
		assert.equal(text('false and ([title] * 2 > 0)'), 'false');
		assert.equal(text('true or ([title] * 2 > 0)'), 'true');
	});

	test('if only evaluates the branch it takes', () => {
		assert.equal(text('if([quantity] > 0, "some", [title] * 2)'), 'some');
	});

	test('a cell reading yes is not accidentally a number', () => {
		assert.equal(text('if([done], "shipped", "waiting")'), 'shipped');
	});
});

describe('the functions', () => {
	test('round, floor and ceil', () => {
		assert.equal(text('round([price])'), '13');
		assert.equal(text('round(1.2345, 2)'), '1.23');
		assert.equal(text('floor([price]) & "/" & ceil([price])'), '12/13');
	});

	test('text handling', () => {
		assert.equal(text('upper(left([title], 2))'), 'ZU');
		assert.equal(text('right([title], 2)'), 'lu');
		assert.equal(text('replace([title], "u", "o")'), 'Zolo');
		assert.equal(text('trim("  a  ")'), 'a');
		assert.equal(text('contains([title], "ULU")'), 'true');
	});

	test('dates, which are the same ones the sort understands', () => {
		assert.equal(text('year([when]) & "-" & month([when]) & "-" & day([when])'), '2026-8-11');
		assert.equal(text('days([when], "2026-08-21")'), '10');
		assert.equal(text('days("2026-08-21", [when])'), '-10');
	});

	test('a date function given something that is not a date says so', () => {
		assert.throws(() => run('year([title])'), /not one/);
	});
});

describe('what does not parse', () => {
	test('an unknown function', () => {
		assert.throws(() => parseFormula('frobnicate(1)'), /no function/);
	});

	test('a bare word, which is the mistake everybody makes first', () => {
		assert.throws(() => parseFormula('price * 2'), /\[price\]/);
	});

	test('an unclosed bracket, quote or parenthesis', () => {
		assert.throws(() => parseFormula('[price'), FormulaError);
		assert.throws(() => parseFormula('"abc'), FormulaError);
		assert.throws(() => parseFormula('(1 + 2'), FormulaError);
	});

	test('the wrong number of arguments', () => {
		assert.throws(() => parseFormula('len()').node, FormulaError);
		assert.throws(() => evaluate(parseFormula('len("a", "b")'), lookup), /len\(text\)/);
	});

	test('an empty formula', () => {
		assert.throws(() => parseFormula('   '), FormulaError);
	});

	test('formulaError says what is wrong without throwing', () => {
		assert.equal(formulaError('[price] * 2'), null);
		assert.match(formulaError('[price] *') ?? '', /stops before/);
	});
});

describe('a formula knows what it refers to', () => {
	test('and lists the names in the order it mentions them', () => {
		assert.deepEqual(parseFormula('[price] * [quantity] + [price]').references, ['price', 'quantity', 'price']);
	});
});
