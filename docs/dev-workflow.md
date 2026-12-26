# Dev workflow

How to build, run and release `rich-csv`. What the file format guarantees:
[csv-format.md](csv-format.md). Why the plugin is shaped as it is:
[decisions.md](decisions.md).

Needs Node 22.18 or later — the test suite runs TypeScript through Node's type
stripping — and Obsidian 1.8.0 or later.

## Ground rule: a separate dev vault

> "one mistake can lead to unintended changes to your vault. To prevent data
> loss, you should never develop plugins in your main vault."

That is the standing advice for any plugin. **This one writes files**, which
makes it the case the advice is about. Use a second vault:
`~/Git/obsidian-dev-vault/`.

## Layout

```
~/Git/obsidian-rich-csv/               ← the git repo
├── src/
│   ├── main.ts             registration, commands, stored data, companion files
│   ├── view.ts             the TextFileView: load, save, undo, source toggle
│   ├── settings.ts         the settings tab
│   ├── state.ts            what data.json remembers per file, and its parsing
│   ├── companion.ts        the .formulas.json beside a CSV — no Obsidian import
│   ├── history.ts          undo, as snapshots
│   ├── bom.ts              the byte order mark Obsidian hides — no Obsidian import
│   ├── modals.ts           confirm, prompt, cell edit, formula editor
│   ├── commands.ts         Markdown table → CSV file
│   ├── markdownTable.ts    pipe tables in and out — no Obsidian import
│   ├── csv/
│   │   ├── document.ts     the in-memory shape, and why a field keeps its raw text
│   │   ├── parse.ts        tokenizer, delimiter detection, warnings
│   │   ├── serialize.ts    the writer, and the round-trip check
│   │   ├── types.ts        column type inference and comparators
│   │   └── model.ts        every mutation the table can make
│   └── table/
│       ├── viewModel.ts    sort and filter → an array of row indexes
│       ├── formula.ts      the derived-column expression language
│       ├── summary.ts      the footer's sums, averages and counts
│       └── grid.ts         the DOM: virtualised body, delegated listeners
├── tests/                  one file per module, run by node --test
├── scripts/
│   ├── install-to-vault.mjs
│   └── seed-dev-vault.mjs
├── styles.css
├── manifest.json
└── package.json

~/Git/obsidian-dev-vault/.obsidian/plugins/
└── rich-csv -> ~/Git/obsidian-rich-csv     (symlink)
```

## Setup

```sh
cd ~/Git/obsidian-rich-csv
npm install

mkdir -p ~/Git/obsidian-dev-vault/.obsidian/plugins
ln -s ~/Git/obsidian-rich-csv ~/Git/obsidian-dev-vault/.obsidian/plugins/rich-csv

git clone https://github.com/pjeby/hot-reload \
    ~/Git/obsidian-dev-vault/.obsidian/plugins/hot-reload
```

Enable both in the dev vault's community plugin settings.

**Disable every other CSV plugin in that vault.** `registerExtensions(['csv'], …)`
is a claim on the extension and only one plugin can hold it; CSV Lite, CSV Editor
and csvzall all want the same one. If a `.csv` opens in something that is not
this table, that is why.

## The loop

```sh
npm run dev     # esbuild in watch mode, src/main.ts -> main.js
```

Save → esbuild rebuilds → hot-reload notices the changed `main.js` and switches
the plugin off and on again after about 0.75 s.

Hot-reload recognises plugins by a `.git` folder **or** a `.hotreload` file in
the plugin directory. Through the symlink `.git` is visible, so it should work
by itself; if not, `touch .hotreload` (already in `.gitignore`).

Two things break the loop:

- **Changes to `manifest.json`** need a restart of Obsidian.
- **An open `.csv` tab** still holds the old view class after a reload. Close and
  reopen the file. `registerExtensions` is undone by the plugin unloading, so
  this is usually visible as the file briefly opening as plain text.

Devtools with `Cmd+Alt+I`. The dev build has inline source maps, so breakpoints
land in `.ts`.

## Test data in the dev vault

```sh
node scripts/seed-dev-vault.mjs
node scripts/seed-dev-vault.mjs ~/Git/obsidian-dev-vault 20000   # the load case
```

Eleven files in `CSV/`, chosen for what is hard rather than what is common: a
file that quotes everything, a German Excel export with a BOM and CRLF and
semicolons, tabs, ragged rows, a column that is almost but not quite numeric, an
unterminated quote (which should open **read-only with a banner** — if it opens
editable, the round-trip check has regressed), an empty file, a header-only file,
a file with no trailing newline, and one big enough to prove the body is
virtualised.

The single most useful check after any change to `csv/`: open a file, change
nothing, wait for the 2-second autosave, and confirm `git status` in the vault is
clean. After a change to `view.ts` or `bom.ts`, also edit a cell in
`Excel export.csv` and check that the file still starts with `ef bb bf`
(`xxd -l 3`): the unit tests only have a stand-in for Obsidian's half of that.

## Testing without Obsidian

Everything in `src/csv/`, `src/table/` except `grid.ts`, `src/markdownTable.ts`,
`src/history.ts`, `src/state.ts`, `src/bom.ts` and `src/companion.ts` imports nothing from
`obsidian`, so it all runs under `node --test`. That is the parser, the writer,
the type inference, the sort, the filter, the formula evaluator, the summaries,
every row and column operation, undo, and both stores of remembered state — in
other words everything that can lose data.

```sh
npm test
```

`tests/roundTrip.test.ts` is a fuzzer with a fixed seed: 4,000 generated inputs,
parse, serialize, compare bytes. Fixed on purpose — a fuzz test that finds a
different bug on every run finds none of them twice. Widen `ITERATIONS` when
hunting something.

Two constraints follow from type stripping, and both are cheap to keep to.
Relative imports carry their `.ts` extension. And constructor parameter
properties (`constructor(private readonly app: App)`) are written out as fields,
because strip-only mode refuses them — it deletes types, it does not emit code.

**What is not covered:** `grid.ts` and `view.ts`, which need a DOM and an
Obsidian. A throwaway jsdom harness with a stubbed `obsidian` module is a
reasonable way to smoke-test the grid's render, sort, edit and virtualisation
paths before touching the app; it is not in the repo because the stub is a
maintenance burden that would drift from the real API. The rule of thumb stays:
**edge cases in tests, appearance in the dev vault.**

## Where the code lives

`origin` is a self-hosted Gitea instance, and that is the source of truth. A push
mirror copies `main` and the tags to
`https://github.com/iCaotix/obsidian-rich-csv`, which exists for the two things
that only exist on GitHub: releases BRAT and Obsidian can install from, and the
community directory, which verifies ownership through a GitHub account and reads
`manifest.json` from the default branch of a GitHub repo.

**Nothing is merged on GitHub.** A push mirror overwrites, so a commit made or a
PR merged there is gone on the next sync. Issues and discussions are fine.

The mirror must be set to push tags, or the release workflow never fires.

## Releasing

1. `npm version patch|minor|major` — `version-bump.mjs` writes the new version
   into `manifest.json` and records it with `minAppVersion` in `versions.json`.
   Commit those.
2. Push the tag to Gitea. The mirror carries it to GitHub, and
   `.github/workflows/release.yml` builds it there: `npm ci`, lint, tests,
   bundle, then a **draft** release with `main.js`, `manifest.json` and
   `styles.css` attached.
3. Check the draft, then publish, as a normal release and not a prerelease. The
   tag name is the bare version, `1.0.0` and not `v1.0.0`, because that is what
   Obsidian's installer expects.

> **Step 1 is not optional, and skipping it is silent.** Tagging by hand leaves
> `manifest.json` on whatever version it last said. That is how 0.1.0 through
> 0.6.0 came to be six tags over one manifest, and five GitHub releases nobody
> could install: Obsidian reads `version` from the manifest and then downloads
> from the release tagged with *that*, so a release whose tag and manifest
> disagree is a release the installer never looks at. `git describe --tags` and
> the `version` in `manifest.json` must read the same thing before you push.

Into a vault of your own, at any point:

```sh
npm run build
npm run install-to-vault -- "/path/to/your/vault"
```

Always a copy, never a symlink — a vault you actually use should only ever see
builds you deliberately made. The script refuses a path with no `.obsidian`
folder, refuses to write through a symlink, and refuses to run before
`npm run build`.

## Community directory

Submission is no longer a PR against `obsidianmd/obsidian-releases`. It happens
in the developer dashboard at [community.obsidian.md](https://community.obsidian.md),
and every version is scanned automatically after that — not just the first one.

What the directory reads:

- **`manifest.json` at the HEAD of the GitHub mirror's default branch.** That is
  where the entry's metadata comes from, so it has to be committed and pushed,
  not only attached to a release.
- **The GitHub release whose tag equals `manifest.version`.** That is where a
  user's install actually downloads `main.js`, `manifest.json` and `styles.css`
  from. See the warning under [Releasing](#releasing) about keeping the two in
  step.
- **`README.md`**, an excerpt of which is shown on the public listing page.
  Relative links and images (`docs/rich-csv.png`) are rewritten to resolve
  against the repo, so they may stay relative.

The steps, once per plugin:

1. Sign in at [community.obsidian.md](https://community.obsidian.md) with an
   Obsidian account, and connect the GitHub account that owns the mirror — that
   is how ownership is verified.
2. **Plugins → New plugin**, give it the mirror's URL, agree to the developer
   policies.
3. The automated review answers within minutes; fixes are shipped as a new
   release with an incremented version, not by re-submitting.

The checks worth passing before submitting are the ones
`eslint-plugin-obsidianmd` already runs in `npm run lint` — it is the same rule
set the automated review applies, so a clean `npm run lint` is the local dry
run.

The five warnings it prints are known and deliberate: `setWarning` (twice) and
`instanceOf` (three times) have replacements that need 1.13 and 1.16, and
`manifest.json` says 1.8.0. They go away when the minimum version does. They are
warnings and not errors, which is the line the review draws too.

Two rules that are easy to trip over later:

- `minAppVersion` must be a version that really is the minimum. Ours is `1.8.0`,
  which is what keeps the deprecation warnings above deliberate rather than
  lazy.
- `fundingUrl` belongs in the manifest **only** if donations are actually
  accepted. Absent is correct here.
