# The CSV, exactly

What this plugin promises about your file, what it infers from it, and where
each of those can go wrong. Everything here is enforced by tests in
[`tests/`](../tests); the round-trip section is enforced twice, once by hand and
once by 4,000 generated inputs.

---

## 1. The round-trip guarantee

> Open a file, change nothing, let it save: **the bytes are identical.**

Not "equivalent", not "semantically the same" — identical. That is checked, per
file, on every open: the plugin re-serialises what it just parsed and compares
it to the text it read. If they differ anywhere, the table opens **read-only**
with a banner saying so, and the file is never written.

The check costs one string comparison per open and is the difference between an
editor and a data-loss warning.

### What is preserved

| | How |
| --- | --- |
| **Quoting, per field** | Each field keeps the exact source text it was parsed from. `a` stays `a` and `"a"` stays `"a"`, even though both decode to the same string |
| **The delimiter** | Detected once, never changed. A semicolon file stays a semicolon file |
| **Line endings, per row** | Stored on the row, not the file, so a file with mixed `\n` and `\r\n` keeps its mixture. Old-Mac lone `\r` too |
| **The trailing newline** | Present or absent, and it stays that way. Adding one is a diff |
| **A byte order mark** | Obsidian drops it before the plugin sees the text, so the view looks for it in the file's bytes and puts it back in front of whatever it writes |
| **Ragged rows** | A row with four fields under a six-column header stays a row with four fields |
| **Junk after a closing quote** | `"a" ,b` — the space is not part of the value, and it is not thrown away either |

### What changes, and only where you changed it

A field you edit is re-encoded. Its quoting then follows the **file's own
habit**: if 90% or more of the file's non-empty fields are quoted, the file is
taken to be quoting deliberately and the new value is quoted too. Otherwise it
is quoted only where the format requires it — when it contains the delimiter, a
double quote, or a line break. That behaviour is the "Follow the file's quoting
style" setting, and turning it off means always-minimal.

Nothing else on the line moves.

### Rows that are shorter than the table

Ragged files are common and usually not worth repairing. `1,2` under a
three-column header already says "third cell empty"; writing `1,2,` would be a
diff on every row that adds no information. So:

- A short row is **padded only as far as the cell you type into**, and no
  further.
- Clearing a cell a short row never had is not a change, and writes nothing.
- **Adding a column at the end** names it in the header row and leaves the body
  alone. The cells appear when you type in them.
- Adding a column in the **middle** does pad every row that reaches that far —
  it has to, or the new column would land in a different place on each row.

### Where it can still fail

The round-trip check is the backstop for all of these, so the failure mode is
"read-only with a banner", not "silently mangled":

- A file whose quoting the parser reads differently than the writer emits it.
  This is what the fuzz test hunts for.
- A file that is not valid UTF-8 — Obsidian has already decoded it by the time
  the plugin sees it.

An unterminated quote is **not** one of these. Everything after it becomes one
cell, and a banner names the row and the field, but the file does round-trip: it
opens editable, and changing another cell leaves the broken one exactly as it
was. Changing the broken cell itself replaces everything it swallowed, so repair
the quote in the source view first, which is one click away.

---

## 2. Delimiters

Detected, never configured. Each candidate — `,` `;` tab `|`, in that order — is
used to parse the first 20 rows, and the one that yields **consistent field
counts greater than one** wins. Consistency counts for ten times more than field
count, so a semicolon file with commas inside its cells is read as semicolons.
Ties go to the earlier candidate, which is why the comma leads.

A file with no separator at all — one column — parses as a comma file with one
column, which is the correct answer for it.

The delimiter is never changed by an edit. There is no "save as" for a different
one; that is a conversion, not an edit, and it would rewrite every line.

---

## 3. Column types

Each column is typed by looking at its values, header excluded. The type decides
one thing only: **how the column sorts**. It never changes what is stored, and
never reformats a cell.

A column takes a type when **90% or more** of its non-empty values match it. Below
that it is text: a column that is half numbers sorts more predictably as strings
than as numbers-with-exceptions. Empty cells are ignored entirely by the count.

### number

`42`, `-1.5`, `.5`, `1e3`. An optional sign, digits, one decimal point, an
optional exponent, surrounding whitespace allowed.

**Not** `1,234` and **not** `1.234,56`. A thousands separator means opposite
things in Germany and in the United States, the file does not say which one it
is, and a sort order that depends on guessing the author's locale is worse than
one that sorts as text. Currency symbols and `%` are likewise not numbers.

### date

ISO 8601 — `2026-08-11`, `2026-08-11T14:30`, `2018-10-12T21:16:00` — and the
dotted European form `11.08.2026`.

**Slash dates are deliberately not dates.** `01/02/2026` is 1 February in most
of the world and 2 January in the United States. Nothing in a CSV says which,
and guessing wrong reorders the column without saying so. Such a column sorts as
text, which at least is visibly arbitrary rather than invisibly wrong.

Dates are checked before numbers, so `2026-08-11` is a date. A column of bare
years is numbers, which is right: `1954` and `2011` want to sort as numbers.

### boolean

`true`/`false`, `yes`/`no`, `y`/`n`, any case. Sorts false before true.

### text

Everything else. Sorted with `Intl.Collator` — case-insensitive, locale-aware,
and **numeric**, so `Note 9` comes before `Note 10`.

That last property is why a column like `1 - Pending search` / `2 - Not found` /
`3 - Done` sorts correctly as text: it was numbered by hand, and the collator
reads those numbers. Which is also the reason the type exists at all — do the
same thing with nine and ten unprefixed and plain string sort gets it wrong.

### Overriding it

Right-click a header → **Sort this column as**. The override is stored per file
in the plugin's own data, keyed by the column's header name where that is unique
and by its position where it is not. Renaming a column therefore loses its
override, because the column the setting was about is no longer there.

### Empty cells

**Empty always sorts to the bottom, in both directions.** An empty cell is a
value nobody has filled in, not a value smaller than every other one, and
reversing a sort to see the other end of the data should not first show you
everything that is missing.

A value that does not fit its column's type — `later` in a number column — sorts
after the values that do, and among themselves as text.

Ties are broken by **file order**, so equal rows keep the order they were written
in and a sort is stable across reopens.

---

## 4. Writing an order down

The **Write order to file** button is the only thing in the plugin that changes which row is
where. It appears in the toolbar while a sort is on, and it:

- reorders **every** body row into the sort's order, including rows a filter is hiding — it
  persists an ordering, and a version of it that wrote only the visible rows would delete the
  rest;
- leaves the header row where it is;
- moves rows **whole**, with their exact source text, so a row that was quoted stays quoted
  and the only lines that differ are the ones that changed places;
- settles the trailing newline from the file, not from whichever row happens to end up last;
- asks first, unless "Confirm before deleting" is off, and is undoable with `Cmd/Ctrl+Z`;
- clears the sort afterwards, so the row numbers agree with the screen again;
- does nothing at all — no write, no undo entry — if the file is already in that order.

An order that does not name every body row exactly once is refused rather than applied, which
is what stops a partial one from being a silent delete.

## 5. What is not in the file

None of this is ever written to your CSV:

| | Where it lives |
| --- | --- |
| Sort column and direction | The plugin's `data.json`, per file path |
| Per-column filters | Same |
| Pinned columns, column widths, type overrides | Same |
| Derived columns and column summaries | `<name>.csv.formulas.json`, beside the CSV — see [formulas.md](formulas.md) |
| The search box | Nowhere. It is a question you are asking now, not a setting, and it is gone when the tab closes |

Both follow a file through a rename or a move, and both are dropped when it is
deleted. `data.json` keeps the 200 most recently used files and lets older
entries fall off the bottom; "Remember sorting and filters" turns that half off
entirely, and does not touch the companion file.
