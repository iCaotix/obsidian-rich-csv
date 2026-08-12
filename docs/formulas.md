# Derived columns

A derived column is a column the table computes and the CSV never hears about.
The formula lives in a small JSON file beside it; the CSV keeps exactly the
columns it had. Why that is the whole of the argument for having them at all:
[decisions.md](decisions.md).

Add one with the calculator button in the toolbar. Edit or remove it from the
column menu — the button in its header on a phone, a right-click anywhere else.

Derived columns sort, filter and search like any other column, and take their
type from what they compute: a formula producing numbers gets a numeric sort and
right-aligned cells without being told to. They are read-only, because there is
no cell there to type into, and **"Write order to file" never writes them** —
that button reorders rows and does not touch columns.

## Where the formulas are kept

`books.csv` → `books.csv.formulas.json`, in the same folder. It holds the
derived columns and the per-column summaries, it is created when you add the
first formula, and it is deleted when you remove the last one.

```json
{
	"plugin": "rich-csv",
	"format": 1,
	"derived": [{ "id": "io3c6hzd", "name": "effective", "formula": "[count] * [ratio]" }],
	"summaries": { "count": "sum" }
}
```

So a formula is backed up, synced and versioned along with the table it belongs
to, and copying the CSV somewhere else and taking that file with it takes the
columns too. Renaming or deleting the CSV in Obsidian does the same to it.

It can be edited by hand. Anything unreadable in it is skipped rather than
treated as an error, so a bad merge costs you a column and not the file. The
sort, the filters, the pinning and the column widths are *not* in there — those
stay in the plugin's own `data.json`, and the "Remember sorting and filters"
setting is about them only.

## Referring to a column

Square brackets, and the header text inside them:

```
[price] * [quantity]
```

Case and surrounding space do not matter, so `[Unit Price]` and `[unit price ]`
find the same column. If two columns have the same header, a formula has no way
to say which it means and the first one wins. A derived column can refer to
another derived column; a formula that ends up referring to itself is an error
rather than a hang.

## Values

A cell is text until something asks it to be a number, and then it has to be
one:

| In the cell | `[x] * 2` | Why |
| --- | --- | --- |
| `12.5` | `25` | |
| `` (empty) | `` (empty) | A gap is not a zero. Nothing is invented to fill it |
| `ask us` | `#error` in that row | The formula is fine; that cell is not |

Blank spreads: any arithmetic involving a blank is blank, and any comparison
with one is blank rather than false — the same rule that sinks empty cells to
the bottom of a sort in both directions. `coalesce([discount], 0)` is how you
say a missing value should count as something.

An error stays in its row. The rest of the column is computed and correct, and
the reason is in the failing cell's tooltip.

Numbers are the same ones the sort understands — a plain `1234.5`, no thousands
separators — and dates are ISO (`2026-08-11`) or `DD.MM.YYYY`. See
[csv-format.md](csv-format.md).

## Operators

| | |
| --- | --- |
| `+ - * / %` | Arithmetic. Dividing by zero is an error, not infinity |
| `&` | Joins text: `[first] & " " & [last]` |
| `= != < <= > >=` | Comparison. Two numbers compare as numbers, anything else as text |
| `and or not` | Logic. `and` and `or` stop as soon as they know the answer, so they can guard the thing after them |
| `( )` | Grouping. Precedence is a spreadsheet's: `1 + 2 * 3` is `7` |

Text goes in `"double"` or `'single'` quotes; a doubled quote inside is one
quote, as in CSV itself. `true`, `false` and `blank` are literals.

## Functions

| | |
| --- | --- |
| `if(test, then, else)` | Only the branch it takes is worked out, so the other one is allowed to be an error |
| `not(x)`, `isblank(x)`, `coalesce(a, b, …)` | |
| `number(x)`, `text(x)` | `number` gives blank rather than an error for something that is not one |
| `round(x, digits)`, `floor(x)`, `ceil(x)`, `abs(x)` | |
| `sum(…)`, `min(…)`, `max(…)` | **Across this row's cells, not down a column.** Blanks are skipped |
| `len(x)`, `lower(x)`, `upper(x)`, `trim(x)`, `concat(…)` | |
| `contains(t, part)`, `startswith(t, part)`, `endswith(t, part)` | Case-insensitive |
| `replace(t, find, with)`, `left(t, n)`, `right(t, n)` | `replace` is plain text, not a pattern |
| `year(d)`, `month(d)`, `day(d)`, `days(from, to)` | `days` is whole days, negative the other way round |

There is no `today()` and no function that sees a whole column. The first would
make a table that changes when you look at it, which is exactly what cannot be
cached — and caching every computed cell once per render is what lets a filter
run over a file of ten thousand rows. The second is the summary row's job.

## Examples

```
[price] * [quantity]
round([price] * 1.2, 2)
if(isblank([shipped]), "waiting", "shipped")
if([score] >= 80, "A", if([score] >= 60, "B", "C"))
[first] & " " & [last]
days([ordered], [shipped])
year([released])
upper(left([title], 1)) & lower(right([title], len([title]) - 1))
contains([tags], "urgent") and [status] != "done"
coalesce([nickname], [name], "unknown")
```
