# Decisions

The choices that shaped the plugin, and what each one rules out. Newest first,
so the file reads backwards: the top is where it stands today, the bottom is why
there is a CSV plugin at all.

An entry is here if reversing it would mean rewriting something rather than
changing a setting. Options are not decisions — those are in the
[README](../README.md). Things not decided yet are in [roadmap.md](roadmap.md).

---

## 2026-08-16 — 1.0.0, and the six tags that were never a version

The plugin goes to the community directory as 1.0.0, skipping 0.7.0 through
0.9.0 entirely. Not a claim that everything is finished — a claim about the part
that matters. A CSV editor is trusted or it is useless, the round-trip check is
what earns that, and it has held since 0.1.0 with the test suite to say so.
Shipping a data-editing tool as 0.x invites the reading that the data handling
is provisional, which is the one thing about it that is not.

It also draws a line under a real mistake. Tags 0.1.0 through 0.6.0 were made by
hand without `npm version`, so `manifest.json` said `0.1.0` at every one of them
and `versions.json` never learned about the other five. Obsidian reads the
version from the manifest and downloads from the release tagged with *that*, so
all five published releases were unreachable by the installer — six tags over
one version, and nothing anyone could install. Starting at 1.0.0 leaves those
below the line rather than threading a 0.7.0 through them. The release checklist
in [dev-workflow.md](dev-workflow.md) now says why step one is not optional.

Two smaller choices worth writing down, both easier to make once than to revisit
under review:

**No `fundingUrl` in the manifest.** The field is only allowed to point at a
service that actually takes money, and there is none. An empty or decorative
funding link is a submission failure, not a nicety.

**`minAppVersion` stays at `1.8.0`.** It is what makes the deprecation warnings
from `eslint-plugin-obsidianmd` deliberate rather than lazy. The replacement for
`setWarning` arrived in 1.13, and `instanceof` only works across windows since
1.16, so moving off `setWarning` and `instanceOf` means dropping or breaking
every user before that. They are warnings, not errors, which is the same line
the directory's automated review draws.

That review now runs against **every** version rather than only the first, and
submission is a form at community.obsidian.md rather than a PR against
`obsidianmd/obsidian-releases`. Which makes `npm run lint` a release gate rather
than a courtesy — it is the same rule set — so a red lint on `main` is a
delisted plugin waiting to happen.

**The settings are described once and rendered twice.** The declarative settings
API is the one part of 1.13 that needs no higher floor: 1.13 and later calls
`getSettingDefinitions()`, which is what puts the settings in the settings
search, and older versions never call it and fall back to `display()`. Both read
the same rows, so they cannot drift apart. `setControlValue` has to be
overridden with it, because the inherited one saves the settings as the whole of
`data.json` and would take the view state of every file with it.

---

## 2026-08-12 — The column filters move beside the file, with the formulas

`books.csv.formulas.json` now holds the filters as well as the derived columns
and the summaries. It is the same argument as the entry below, arrived at by the
entry above: once a filter box is a place you can write `> 80 and < 120` in, what
is in it is *work* — something written, worth keeping, worth having travel with
the file when it is copied, synced or committed. A word typed into that box is
still a lens, an expression is not, and no storage decision can tell the two
apart while they share a box.

Four things follow.

The setting is no longer called **Remember sorting and filters**, because it no
longer remembers filters. It is **Remember sorting and layout** — the sort, the
pinning, the widths, the type overrides — and the reset button no longer claims
to forget filters either. A companion file is a thing you made, sitting where you
can see it; a setting about the plugin quietly keeping notes should not delete
it, and that rule now covers one more thing.

Writes are debounced. A formula arrives from a dialog, all at once; a filter is
*typed*, and without a delay `> 80` is eight writes to a file in the vault —
eight sync round trips and eight lines of git history for one thought. The last
keystroke standing still for a moment is what reaches disk, with what is waiting
flushed on unload, treated as newer than the file by any read that overtakes it,
and moved or dropped with the CSV it belongs to when that is renamed or deleted.

The migration costs nothing. `data.json` entries were already being read by the
companion reader to lift out old formulas, and filters were stored under the same
key with the same shape — so a `data.json` written by an earlier version carries
its filters out to a companion file on that CSV's next open, and drops them.

And the price, stated plainly: a table that has only ever been filtered now grows
a second file next to it, and its filters arrive a moment after it opens rather
than with it, because they come off disk. Both were already true of a table with
a formula in it.

## 2026-08-12 — A filter is an expression only when it opens like one

`> 80` in a filter box now means what it looks like, along with `10..20`,
`= done`, `!= done`, `is empty`, `!done`, `/^a.*z$/`, and any of those joined by
`and`, `or` or a comma. What decides between that and the substring search the
box has always been is the **first character**: a comparison sign, a `!`, a range
of numbers or dates, `is empty`, or a `/pattern/`. Anything else is text to look
for, exactly as before.

That rule is the whole design. The alternative — parse everything, fall back to
text when it fails — makes `Smith, John` and `black and white` and `Wait...` into
questions about the parser rather than about the data, and the failure is silent:
a filter that quietly means something else. With the rule, the connectives only
exist inside an expression, and a value that needs one can be quoted: `= "black
and white"`.

Two things follow from it that are worth stating on their own.

**What is typed decides the kind of comparison, not the column's type.** `> 80`
is a question about numbers and `< 2026-01-01` one about dates, so a cell that is
not a number is not below 80 and not above it — it does not match at all. Letters
sort after digits, so the alternative is `> 80` quietly keeping every cell
reading `ask us`. The same goes for an empty cell: a value nobody filled in is
not a small one, so it matches no comparison at all, not even `!= done`.
`is empty` is how to ask for those rows, and `is empty or != done` for both.

**A box that cannot be read yet filters nothing.** `>` on its own, `= "unclosed`,
`10 and` — all of them leave the table alone rather than emptying it halfway
through a keystroke, and the toolbar's filter icon does not light up for them
either. Only something that will never parse — a broken `/pattern/` — marks the
box, and even then it filters nothing rather than everything.

The expression is stored as the text that was typed, so it is the same view
state a substring filter always was, and a filter written on a phone survives a
sync to a version of this plugin that has never heard of expressions: it reads it
back as a piece of text to look for, and finds nothing rather than breaking.

## 2026-08-12 — A formula lives beside the file, not in the plugin's data

`books.csv` gets `books.csv.formulas.json` next to it, holding the derived
columns and the summaries. The file appears when the first formula is added and
is deleted when the last one goes, so a CSV nobody has written a formula for
never grows a second file.

This is a correction to the entry below, which put formulas in `data.json` on
the grounds that they are view state. Two of the three arguments still hold —
nothing is written *to the CSV*, and the file keeps exactly the columns it had —
but the third was wrong. A sort is a lens you happen to be looking through and
costs nothing to lose. A formula is work: it was written, it is worth keeping,
and in `data.json` it was invisible, it did not survive a reinstall, it did not
copy with the file, and it did not reach the second device the vault was synced
to. Something you typed should be somewhere you can find it.

The summaries went with them because they are the same kind of thing — a
decision about how to read this file's columns rather than about how this pane
is arranged — and a file with both would otherwise keep half of itself in each
place. The sort, the filters, the pinning and the widths stay in `data.json`,
where losing them costs a click.

Which is why "remember sorting and filters" does not switch this off. That
setting is about the plugin quietly keeping notes; a companion file is a thing
you made, and a setting about note-keeping should not delete it. The reset
button leaves it alone for the same reason.

The file names the plugin that wrote it, and is indented with one line per
formula because the vault it lands in is usually in git. It is read the way
anything off disk is read here — tolerantly, dropping what is unusable — since
it can be hand-edited, badly merged by a sync, or written by a later version.

## 2026-08-12 — The summary row counts what the filter left

A footer cell per column: sum, average, median, the counts, the percentages.
Chosen by clicking it, kept in the view state with everything else, and computed
over `model.visible` — the rows the filter leaves, in other words, not the rows
the file has.

That is the decision. The alternative is a total of the whole file, which is a
number you can already get elsewhere and not the one you wanted when you typed
something into a filter box. Filtering to this year and reading the sum should be
one action, and the number should always describe the table in front of you. The
status bar says how many rows are hidden, and the summary's own tooltip says
which rows it counted.

Two smaller ones. A numeric summary skips the cells that are not numbers rather
than counting them as zero — a column of numbers with one `n/a` in it still has
a sum, and an average that quietly included the `n/a` as nothing would be wrong.
And a column with nothing numeric in it shows `—` rather than `0`: zero is a fact
about the data, and there is no such fact there.

Nothing is written, for the reason a totals row usually is a bad idea in a CSV:
a file whose last line is `,,,42` is a file every other tool reads as one more
row of data.

## 2026-08-12 — A derived column is view state, like the sort

The roadmap said no formulas. What it was refusing is a formula *in the file*: a
cell holding `=A2*B2` is a cell whose value every other reader of that CSV either
misreads or cannot see at all. That is still refused.

A derived column is the other side of the same line. The formula lives outside
the CSV, the column is computed for display, and the CSV keeps exactly the
columns it had — `git diff` on it is empty, and a script reading it finds
nothing new. It is the sorting argument applied to a column instead of to a row
order, and it is allowed for the same reason: nothing is written *there*. (Where
the formula itself ended up is the entry at the top of this file; it was
`data.json` at first, and that was the wrong home.)

Which makes the rules fall out rather than need choosing. The column is read-only
— there is no cell to type into, and an editor that accepted a value and threw it
away on the next render would be a lie. It is never one of the columns "write
order to file" writes, because that reorders rows and does not touch columns. And
it cannot be a formula language with a `today()` in it: a table that changes when
you look at it cannot be cached per render, and caching is what makes a filter
over ten thousand computed rows possible at all.

The evaluator is a hand-written parser over a fixed function table — no `eval`,
no `new Function`. Not only for the usual reason: an expression that can only
name columns *in its own row* is an expression that cannot accidentally become a
query over the file, which is what would turn this into the spreadsheet the
plugin is not.

Errors are per row and stay there. A formula that does not parse is one message
on the column; a formula that meets `ask us` in the price column of row 40 is one
`#error` in row 40, with the reason in its tooltip, and correct answers
everywhere else. Blank propagates instead: a row with an empty cell computes to
empty rather than to a number arrived at by inventing the missing value.

## 2026-08-12 — The sort is a chain, and it follows its columns

`ViewState.sort` is a list of columns, most significant first, rather than one
column. Composition is the easy half — the comparators run in order and file
order breaks the last tie, exactly as before. The half worth writing down is the
gesture: a plain click still means *sort by this* and still cycles ascending,
descending, off, and `Shift`-click means *and then by this*, appending a column,
reversing it on the second press and removing it on the third. So a chain comes
apart the way it was built, and the common case is untouched.

A plain click on a column that is *in* a chain replaces the chain rather than
cycling it — it is in the sort, but it is not the sort, and "sort by this" is the
likelier reading of a click that discarded a modifier key.

The other half is that a sort names a column by its index, so inserting,
deleting or moving a column silently re-pointed it at whatever now held that
index. With one sort column that was a rare surprise; with a chain it is a
different table. `remapSort` moves the chain with the columns, drops an entry
whose column has gone, and keeps a column from appearing twice — a second
appearance could never break a tie the first one did not.

Old data is still read: a `sort` that is one object rather than a list is the
0.1.x shape, and files somebody had sorted stay sorted across the upgrade.

## 2026-08-12 — A floor under the table, and the phone's own answer for the bottom

Tapping a cell on Android moved the view up and cleared the edit. The first fix
was a scroll-handler guard, described below, and it was a real bug but not this
one. What is actually happening is visible in the layout: with the software
keyboard up, **this view's whole box shrinks to a couple of hundred pixels** —
about what is left after subtracting the keyboard's height from the screen
twice. The toolbar and the status bar take all of that between them and the table
area collapses to zero, so whatever was being typed into is not scrolled off
screen but gone.

The fix is a floor under the table area, counted in rows rather than in pixels
because the header is inside it: five rows, six when the filter row is showing. A
floor that only covered the header left the filter row sitting on an empty table
— a filter box showing nothing being filtered. The status bar is what gets
clipped instead, which is the right thing to lose.

That floor holds for anything in the view that takes the keyboard, so the cell
editor stays **in the cell** on a phone as it is everywhere else. There was a
modal for it in between, on the reasoning that a dialog is laid out against the
app rather than against a view; it is gone. Typing straight into the grid is the
whole feel of a spreadsheet, and it is worth more than a dialog that solved a
problem the floor already solves. What the phone does need is a scroll: the
keyboard opening is a resize that arrives after the tap, so the row being edited
is put back in view when it does.

The other end of the same box is the navigation bar, which floats *over* the
bottom of the view rather than taking space from it — so the summary row and the
status bar were underneath it. Obsidian publishes how much is covered as
`--view-bottom-spacing`, which is the bar's height plus the home indicator when
it floats and 0 when it is docked, and the app's own table view keeps clear of
the bar with that same number. It is padding on the whole view, so the source
textarea is clear of it too, and it is clamped at zero because the number goes
negative while the keyboard is up: the bar slides off the bottom with the
keyboard, and there is nothing left to avoid.

## 2026-08-12 — An open editor outranks the row window

The virtualised body rebuilds itself on every scroll, which is one way an
in-progress edit can be thrown away: a scroll empties the tbody and takes the
textarea with it. So while a cell is being edited, a scroll no longer re-renders.
The rows on screen stay the rows on screen — they are still the right ones, since
the overscan covers more than a screenful of movement — and the body catches up
the moment the edit ends.

The same window is recomputed when the pane is resized, or making a pane taller
leaves blank space under the last rendered row until something scrolls.

The mobile gestures that were missing follow from the same place: a right-click
is not available, so the column menu is a button in the header and the row menu
is a long press, implemented on pointer events because `contextmenu` on long
press is a platform coin-flip. The resize handle is a thumb-sized strip inside
the header rather than a sliver over its border, and a press that never travels
five pixels is handed back as a header tap — which is what makes covering that
territory free.

## 2026-08-11 — One button writes the order, and it sorts the hidden rows too

Sorting is free and never touches the file — but an order you have arrived at is
sometimes the order you want kept, and the answer to that cannot be "go and sort
it in a shell". So: a **Write order to file** button, present in the toolbar only
while a sort is on.

What makes it not a reversal of the decision below is that it is an *act*. It is
pressed, it asks first, it produces one diff, and `Cmd/Ctrl+Z` undoes it. The
thing that was rejected, and still is, is a setting that makes every header click
rewrite the file.

**Filters are deliberately not applied.** The button reorders every body row,
including the ones a filter is hiding. Writing only the visible rows would delete
the rest, which is a thing a button called "write the order" must never do — so
`sortedOrder` ignores the filters, and `reorderRows` refuses any order that does
not name every body row exactly once. The refusal is the real guard: it makes a
partial order a no-op rather than a deletion, whatever calls it.

The sort clears afterwards. The file is now in that order, so a view sort on top
would show the same thing while making the row numbers disagree with the screen
again for nothing.

## 2026-08-11 — Markdown tables convert one way, into a file

The command takes the pipe table under the cursor and writes a `.csv` next to
the note. It does **not** remove the table from the note, and it does not leave
a link behind.

Extracting data out of a note and deleting it from the note are two decisions,
and a command that makes both on your behalf is one you have to check
afterwards. Coming back the other way is a clipboard copy from the table's own
toolbar, which lands wherever you paste it.

Rejected: rendering a ` ```csv ` code block with the same table component. It is
the obvious second mount and it is genuinely useful — see
[roadmap.md](roadmap.md) §1 — but the file view is the thing with no good
implementation in the catalogue, and a code block raises questions the file view
does not have to answer (where does a sort live for a block that has no path?
what happens when the note is edited around it?).

## 2026-08-11 — Row numbers are places in the file

The left-hand column shows a row's index in the document, not its position on
screen. With a sort active those differ, and the row operations follow the file:
"insert below" means below in the file, and the menu says so.

This falls out of the sorting decision below and is the visible half of it. The
alternative — numbering the display 1..n — would make the numbers agree with
what you see and disagree with what "below" does, which is the worse trade.

## 2026-08-11 — Editing is off when the file cannot be round-tripped

On open, the plugin re-serialises what it parsed and compares it to what it read.
A mismatch means the table has misunderstood the file, and the response is to
show it, refuse to write it, and say why — with the source view one click away.

This is the answer to the question the catalogue's five-year-old `0.0.1` raises
and does not answer: *how would you know?* A parser bug that survives testing
shows up here as a locked table rather than as a rewritten file. It is one string
comparison per open.

The cost is real: a legitimately odd file that the parser handles correctly but
the writer emits differently is locked out of editing until the round trip is
fixed. That is the right way round.

## 2026-08-11 — Undo is snapshots of the text

The view keeps up to 100 serialised copies of the file and `Cmd/Ctrl+Z` steps
back through them. Inverse operations would be smaller and much easier to get
subtly wrong: undoing a column delete has to restore the exact source text of
every field it removed, quoting included. A snapshot *is* that text.

CSV files are small next to the notes in the same vault. The stack is per open
view, dies with the tab, and never goes back further than the state the tab
opened — history before that belongs to whatever wrote the file, which in this
vault is git.

## 2026-08-11 — One table, delegated listeners, fixed row height

The body renders only the rows on screen, between two spacer rows whose heights
stand in for everything above and below. So the row pitch has to be a constant,
it is defined in both `grid.ts` and `styles.css`, and cell contents are one pixel
shorter than the pitch because the bottom border is part of it. Change one
without the other and rows drift out of their positions as you scroll.

Every handler is delegated to a container that outlives a render — the `thead`,
the `tbody`, the toolbar — and the target is resolved from `data-row` and
`data-col`. A handler registered per cell through the view's `Component` would
leave the view holding a reference to every row the grid had ever discarded,
which for a scrolling table is all of them.

## 2026-08-11 — A field remembers the text it came from

`a` and `"a"` decode to the same string. A parser that keeps only the decoded
value has to guess which one to write back, and whichever it guesses it will
rewrite most lines of some perfectly ordinary file. So a field carries both: its
value, and the exact source text it was parsed from.

Everything the README promises about diffs follows from this one representation
choice. It also makes the line endings per row rather than per file, for the same
reason — a file with a mixed history is a file somebody's tooling produced, and
normalising it is a whole-file diff nobody asked for.

## 2026-08-11 — Sorting and filtering never touch the file

The central decision, and the one the plugin exists for.

A sort produces an array of row indexes. There is no code path from a sort to the
document, because the sort is never given one. The same goes for filters, the
search, pinning and column widths: all of it is state about *looking* at the
data, all of it lives in the plugin's `data.json` keyed by path, and none of it
is written near the CSV.

What this buys, in a vault that is in git: clicking a column header a hundred
times produces no diff, and the file's own row order — usually insertion order,
usually meaningful — is never lost. What it costs: a sorted view and the file
disagree about what is where, which the row numbers and the row menu have to keep
saying out loud.

The alternative, sorting the rows on disk, is what a spreadsheet does. It is also
why nobody keeps a spreadsheet in version control.

## 2026-08-11 — A CSV file view, and not a Bases view

Bases enumerates files, and only files. A view plugin receives `BasesEntry[]`
from Bases; there is no data-source hook, and the request for one has been
declined on principle. **A CSV-backed Bases view is not a thing that can be
built**, so this is a `TextFileView` on `registerExtensions(['csv'])` instead —
three abstract methods, with Obsidian owning the tab, the file watching and the
write.

Which means all the difficulty is in the CSV rather than in Obsidian, and all of
that part is testable in plain Node with no vault in the room. That is why the
parser, the serialiser, the type inference, the sort and the row and column
operations went in before a single line of DOM.

The gap this fills is narrow and real: the plugin everybody links to is a
`0.0.1` from five years ago carrying a standing data-loss warning, and the
maintained alternative does everything **except sort and filter**.
