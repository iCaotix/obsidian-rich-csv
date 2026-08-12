# Roadmap

Where this could go. The decisions already taken: [decisions.md](decisions.md).
What the format guarantees: [csv-format.md](csv-format.md).

Nothing here is promised. The order is by confidence, not by date: the first
section is work whose shape is already clear, the second needs a decision before
it can be started, and the third is written down mainly so it stops being
proposed.

The one thing everything is measured against: **this is a table for a file that
somebody else's tool also reads.** A feature that makes the file less portable,
or that writes something the user did not type, is not a feature of this plugin.

---

## 1. Clear enough to start

### 1.1 The ` ```csv ` code block — the second mount

The same table rendered inside a note, from a fenced block. It is the other half
of the "one table, two mounts" idea and the reason it is first here: a plugin
that covers the standalone `.csv` file *and* tabular data living inside a note is
a better product than either of the two plugins that currently do one each.

The component is already separate from the view — `TableGrid` takes a root
element, a document and a view state, and knows nothing about files. What has to
be decided before it can be built:

- **Where a sort lives.** View state is keyed by file path, and a block has no
  path. Note path plus block index is fragile the moment a note is edited above
  it. A per-block id in the fence info string (` ```csv id=budget `) is stable and
  ugly.
- **Writes.** A cell edit means replacing a range of a note that may have moved
  since it was read — precisely the risk the file view does not have. Read-only
  in the first version is the honest answer, and it still gets sort and filter,
  which is what the hand-maintained pipe tables it replaces do not have.

### 1.2 Copy and paste a range

Select a rectangle of cells, `Cmd+C`, paste into a spreadsheet. And back the
other way: paste a block of TSV over a range. Currently the only route in or out
is the whole table as a Markdown table.

Straightforward, mostly UI, and the paste direction needs one decision: does a
paste that is wider than the table add columns, or stop at the edge? Stopping is
safer and will annoy people.

### 1.3 A totals row

A footer showing sum, mean, min, max and the count of non-empty cells for numeric
columns, computed from the *filtered* rows. Read-only, never written, never a
formula in the file. The single most common thing a table gets asked to do that
this one cannot.

---

## 2. Needs a decision first

### 2.1 More extensions: `.tsv`, `.psv`, semicolon files

The parser already handles tabs and pipes; the only reason `.tsv` does not open
is that the plugin does not claim the extension. It is a one-line change and a
compatibility question: claiming an extension takes it away from whatever else
handles it, and `.tsv` is likelier than `.csv` to be somebody's data-science
file with a plugin of its own. Probably a setting, defaulting to `.csv` only.

### 2.2 Freezing rows, not just columns

The header is frozen and the first *n* columns can be. Freezing the first *n*
rows as well is symmetric and rarely wanted — the header is nearly always the
only row you want kept, and the virtualised body would need the frozen rows
rendered outside the window.

### 2.3 Column visibility

Hiding a column is view state and would fit the existing model exactly. What
stops it: a hidden column is a column you can forget is there, and the plugin's
whole argument is that what you see and what is in the file are the same thing
apart from row order. It would need to be loud — a permanent count of hidden
columns in the status bar — and that may be worse than scrolling sideways.

### 2.4 Repairing a ragged file

A command that pads every short row to the table's width, as one explicit,
undoable operation. The plugin refuses to do this by itself, deliberately
([csv-format.md](csv-format.md) §1), and there is a real case for doing it on
purpose. The question is only whether it belongs here or in a text editor.

---

## 3. Deliberately not

**Formulas *in* the file.** A cell whose value is a formula is a cell whose value
is not in the file, and every other reader sees `=A2*B2` or nothing. That is
still refused, and it is the only thing this ever meant.

A **derived column** is the other side of that line and now exists: the formula
lives in the plugin's view state next to the sort and the filters, the column is
computed for display, and the CSV keeps exactly the columns it had. Nothing is
written, so there is nothing for another tool to misread — see
[decisions.md](decisions.md).

**Charts.** csvzall does them, and a chart of a CSV is a different tool that
happens to read the same file. Nothing about drawing one belongs in the code that
guarantees the bytes.

**SQL over CSV files.** Same, and csvzall does that too.

**Sorting the file on disk *automatically*.** As a setting — "always write the
sort" — this would be a footgun with a switch on it, and it would cost the plugin
its central promise that a sort is free.

Writing an order down *on purpose* is a different thing, and it now exists: the
**Write order to file** button, added 2026-08-11. One press, one diff, undoable,
and it asks first. The line between the two is the same one as everywhere else
here — the plugin does not write anything nobody asked it to.

**A Bases view over CSV rows.** Not possible. Bases enumerates files and only
files, there is no data-source hook, and the request for one has been declined on
principle. Obsidian's answer to a table is its CSV importer: one note per row,
then a `.base` over them.

**Sync-aware saving.** `requestSave` is debounced by two seconds, which interacts
with obsidian-git and Remotely Save in ways worth thinking about once. But
detecting a sync in progress means knowing about other plugins, and getting that
wrong is worse than the debounce.

**Editing the covers of anything, rendering Markdown in cells, or opening links
in a cell as anything but text.** A cell is a string. The moment it renders, its
displayed width stops matching its content and the whole fixed-height,
virtualised layout goes with it.
