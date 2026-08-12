import type { App, Component } from 'obsidian';
import { Menu, Notice, Platform, setIcon, setTooltip } from 'obsidian';

import type { CsvDocument } from '../csv/document.ts';
import { cellValue, columnCount } from '../csv/document.ts';
import {
	deleteColumn,
	deleteRows,
	duplicateRow,
	emptyRow,
	insertColumn,
	insertRow,
	moveColumn,
	renameColumn,
	reorderRows,
	setCell,
} from '../csv/model.ts';
import { COLUMN_TYPES } from '../csv/types.ts';
import type { ColumnType } from '../csv/types.ts';
import { confirm, editCell, formulaPrompt, prompt } from '../modals.ts';
import type { RichCsvSettings } from '../state.ts';
import { MAX_COLUMN_WIDTH, MIN_COLUMN_WIDTH } from '../state.ts';
import type { Summary } from './summary.ts';
import { NUMERIC_SUMMARIES, SUMMARIES, SUMMARY_NAMES, summarize } from './summary.ts';
import type { Column, SortState, TableModel, ViewState } from './viewModel.ts';
import {
	CELL_ERROR,
	activeFilters,
	addToSort,
	afterDelete,
	afterInsert,
	afterMove,
	buildModel,
	emptyModel,
	isFiltering,
	nextSort,
	remapSort,
	sortRank,
	sortedOrder,
} from './viewModel.ts';

/**
 * The table.
 *
 * Three things shape everything here.
 *
 * Rows are a fixed height, which is what lets a file of any size render only
 * the rows on screen — a hundred `<tr>` between two spacers, however many rows
 * the file has.
 *
 * Every row is identified by its index in the *document*, never by where it
 * sits on screen. A sort changes what is above what, and an operation meaning
 * "the row below this one" would otherwise act somewhere else in the file.
 *
 * And every listener is delegated to a container that outlives the render. A
 * virtualised grid throws its rows away constantly; registering a handler per
 * cell would hand the view a growing pile of references to elements that are
 * no longer in the document.
 */

/** Kept in step with `--rich-csv-row-height` in styles.css. */
const ROW_HEIGHT = 30;
const ROW_HEIGHT_TOUCH = 40;
const ROW_NUMBER_WIDTH = 56;
/** Rows rendered above and below the viewport, so a flick does not show a gap. */
const OVERSCAN = 8;
/** How far a pointer must travel on a resize handle before it counts as a drag. */
const RESIZE_SLOP = 5;
/** How long a finger has to stay put on a row before the row menu opens. */
const LONG_PRESS_MS = 500;
/** How far it may drift in that time and still be a press rather than a scroll. */
const LONG_PRESS_SLOP = 10;

export interface GridHost {
	readonly app: App;
	/** The view, so DOM listeners are cleaned up when the tab closes. */
	readonly component: Component;
	readonly settings: RichCsvSettings;
	/** True when the file could not be round-tripped and must not be written. */
	readonly readOnly: boolean;
	/** The document was mutated: save it, and record it for undo. */
	onDocumentChange(): void;
	/** Sort, filters, widths or pinning changed: persist them, write nothing. */
	onViewStateChange(): void;
}

interface CellRef {
	row: number;
	column: number;
}

export class TableGrid {
	private readonly root: HTMLElement;
	private readonly host: GridHost;

	private doc: CsvDocument | null = null;
	private state: ViewState;
	private model: TableModel = emptyModel();

	private searchEl!: HTMLInputElement;
	/** The filter-row toggle, which also has to say when a filter is on. */
	private filterEl!: HTMLElement;
	/** Only shown while a sort is on: there is nothing to write otherwise. */
	private writeSortEl!: HTMLElement;
	private scrollEl!: HTMLElement;
	private tableEl!: HTMLElement;
	private colgroupEl!: HTMLElement;
	private headEl!: HTMLElement;
	private bodyEl!: HTMLElement;
	/** The summary row. Present in the DOM even when empty of summaries. */
	private footEl!: HTMLElement;
	/** The "this file is empty" message, beside the table rather than in it. */
	private emptyEl!: HTMLElement;
	private statusEl!: HTMLElement;
	private noticeEl!: HTMLElement;

	private showFilters = false;
	private showSummary = false;
	private active: CellRef | null = null;
	private readonly selection = new Set<number>();
	/** The row a shift-click extends a selection from. */
	private anchor: number | null = null;
	/** A textarea, not an input: a cell is allowed to contain a newline. */
	private editor: HTMLTextAreaElement | null = null;
	private editing: CellRef | null = null;
	/** A scroll arrived while a cell was being edited, so the body owes a render. */
	private bodyStale = false;
	/** A long press opened the row menu, and the tap it ends with is not an edit. */
	private suppressTap = false;
	private windowStart = 0;
	private windowEnd = 0;

	constructor(root: HTMLElement, host: GridHost, state: ViewState) {
		this.root = root;
		this.host = host;
		this.state = state;
		this.buildChrome();
	}

	get rowHeight(): number {
		return Platform.isMobile ? ROW_HEIGHT_TOUCH : ROW_HEIGHT;
	}

	setDocument(doc: CsvDocument | null, state: ViewState): void {
		this.cancelEdit();
		this.doc = doc;
		this.state = state;
		this.active = null;
		this.selection.clear();
		this.anchor = null;
		this.searchEl.value = state.search;
		// A file that was left with summaries on comes back with them showing; one
		// that was not keeps the extra row out of the way until it is asked for.
		this.showSummary = Object.keys(state.summaries).length > 0;
		this.render();
	}

	/** Rebuilds everything: the model, the columns, the visible window. */
	render(): void {
		this.model = this.doc ? buildModel(this.doc, this.state) : emptyModel();
		// The header is one row taller with the filter row in it, which on a phone
		// is a row's worth of the little space there is — styles.css gives the table
		// area that much more floor to stand on.
		this.root.toggleClass('has-filter-row', this.showFilters);
		// A button that appears the moment there is something for it to do, and is
		// absent the rest of the time, rather than a permanently greyed-out one.
		this.writeSortEl.toggleClass('is-hidden', this.state.sort.length === 0 || this.host.readOnly);
		this.renderFilterButton();
		this.renderNotice();
		this.renderColumns();
		this.renderHead();
		this.renderBody();
		this.renderFoot();
		this.renderStatus();
	}

	/** Re-runs the filter and sort without touching the header, which may have focus in it. */
	private renderRows(): void {
		this.model = this.doc ? buildModel(this.doc, this.state) : this.model;
		this.renderFilterButton();
		this.renderBody();
		this.renderFoot();
		this.renderStatus();
	}

	/**
	 * The toolbar's filter toggle, which is also where a filter announces itself.
	 *
	 * A filter can be hiding most of the file from behind a filter row that is
	 * collapsed, and the status bar's "3 of 142 rows" is at the other end of the
	 * view from the control that would undo it. The accent colour on the toggle
	 * is what connects the two.
	 */
	private renderFilterButton(): void {
		const count = activeFilters(this.state);
		this.filterEl.toggleClass('is-active', count > 0);
		if (count === 0) {
			setTooltip(this.filterEl, 'Show a filter box under each header');
			return;
		}
		const filters = count === 1 ? '1 column filter is set' : `${count} column filters are set`;
		setTooltip(this.filterEl, this.showFilters ? filters : `${filters} — click to show them`);
	}

	focus(): void {
		this.scrollEl.focus();
	}

	destroy(): void {
		this.cancelEdit();
		this.root.empty();
	}

	// ---------------------------------------------------------------- chrome

	private buildChrome(): void {
		const component = this.host.component;
		this.root.addClass('rich-csv');
		this.root.style.setProperty('--rich-csv-row-height', `${this.rowHeight}px`);

		const toolbar = this.root.createDiv({ cls: 'rich-csv-toolbar' });
		this.searchEl = toolbar.createEl('input', {
			cls: 'rich-csv-search',
			attr: { type: 'search', placeholder: 'Search all columns…', enterkeyhint: 'search' },
		});
		component.registerDomEvent(this.searchEl, 'input', () => {
			this.state.search = this.searchEl.value;
			// Not persisted — see state.ts. A search is a question, not a setting.
			this.renderRows();
		});

		this.filterEl = this.iconButton(toolbar, 'lucide-list-filter', 'Show a filter box under each header', () => {
			this.showFilters = !this.showFilters;
			this.render();
		});
		this.iconButton(toolbar, 'lucide-plus', 'Add a row at the end', () => {
			this.addRowAtEnd();
		});
		this.iconButton(toolbar, 'lucide-columns-3', 'Add a column at the end', () => {
			void this.addColumnAtEnd();
		});
		this.iconButton(toolbar, 'lucide-calculator', 'Add a column computed from the others', () => {
			void this.addDerivedColumn();
		});
		this.iconButton(toolbar, 'lucide-sigma', 'Show a summary under each column', () => {
			this.showSummary = !this.showSummary;
			this.render();
		});

		// Labelled rather than an icon, and last in the toolbar. It is the one
		// control here that changes the file rather than the view, it is only
		// present when a sort is on, and appearing at the end means none of the
		// buttons beside it move when it does.
		this.writeSortEl = toolbar.createEl('button', { cls: 'rich-csv-write-sort is-hidden' });
		setIcon(this.writeSortEl.createSpan({ cls: 'rich-csv-write-sort-icon' }), 'lucide-arrow-down-narrow-wide');
		this.writeSortEl.createSpan({ text: 'Write order to file' });
		setTooltip(this.writeSortEl, 'Reorder the rows in the file to match this sort');
		component.registerDomEvent(this.writeSortEl, 'click', () => void this.writeSortToFile());

		this.noticeEl = this.root.createDiv({ cls: 'rich-csv-notice' });

		this.scrollEl = this.root.createDiv({ cls: 'rich-csv-scroll', attr: { tabindex: '0' } });
		this.tableEl = this.scrollEl.createEl('table', { cls: 'rich-csv-table' });
		this.colgroupEl = this.tableEl.createEl('colgroup');
		this.headEl = this.tableEl.createEl('thead');
		this.bodyEl = this.tableEl.createEl('tbody');
		// After the body in the DOM, and stuck to the bottom of the scroll container
		// rather than to the end of the rows — a total you have to scroll to is a
		// total you have to go looking for.
		this.footEl = this.tableEl.createEl('tfoot');
		// A sibling of the table rather than a row inside it. The table is only as
		// wide as its columns add up to — 56px for a file with no columns at all —
		// and a message in a cell of that table is a message clipped to that width.
		this.emptyEl = this.scrollEl.createDiv({ cls: 'rich-csv-empty' });

		this.statusEl = this.root.createDiv({ cls: 'rich-csv-status' });

		component.registerDomEvent(this.scrollEl, 'scroll', () => this.onScroll());
		component.registerDomEvent(this.scrollEl, 'keydown', (event: KeyboardEvent) => this.onKeyDown(event));

		this.delegateHead();
		this.delegateBody();
		this.delegateFoot();
	}

	private iconButton(parent: HTMLElement, icon: string, label: string, onClick: () => void): HTMLElement {
		const button = parent.createEl('button', { cls: 'clickable-icon rich-csv-action' });
		setIcon(button, icon);
		setTooltip(button, label);
		this.host.component.registerDomEvent(button, 'click', onClick);
		return button;
	}

	private renderNotice(): void {
		this.noticeEl.empty();
		this.noticeEl.toggleClass('is-visible', false);
		const doc = this.doc;
		if (!doc) return;

		const messages: string[] = [];
		if (this.host.readOnly) {
			messages.push(
				'This file cannot be written back byte for byte, so editing is off. Switch to the source view to repair it.',
			);
		}
		for (const warning of doc.warnings.slice(0, 3)) {
			const where =
				warning.field === null ? `Row ${warning.row + 1}` : `Row ${warning.row + 1}, field ${warning.field + 1}`;
			messages.push(`${where}: ${warning.message}`);
		}
		if (messages.length === 0) return;

		this.noticeEl.toggleClass('is-visible', true);
		for (const message of messages) this.noticeEl.createDiv({ text: message });
	}

	// --------------------------------------------------------------- columns

	private widthOf(column: Column): number {
		return this.state.widths[column.key] ?? this.host.settings.defaultColumnWidth;
	}

	/** The distance from the left edge at which a pinned column comes to rest, or null when it scrolls. */
	private pinnedOffset(index: number): number | null {
		if (index >= this.state.pinned) return null;
		let offset = this.host.settings.showRowNumbers ? ROW_NUMBER_WIDTH : 0;
		for (let i = 0; i < index; i++) {
			const column = this.model.columns[i];
			if (column) offset += this.widthOf(column);
		}
		return offset;
	}

	private pin(cell: HTMLElement, index: number): void {
		const offset = this.pinnedOffset(index);
		if (offset === null) return;
		cell.addClass('is-pinned');
		cell.style.setProperty('left', `${offset}px`);
	}

	private renderColumns(): void {
		this.colgroupEl.empty();
		let total = 0;

		if (this.host.settings.showRowNumbers) {
			const col = this.colgroupEl.createEl('col');
			col.style.setProperty('width', `${ROW_NUMBER_WIDTH}px`);
			total += ROW_NUMBER_WIDTH;
		}
		for (const column of this.model.columns) {
			const width = this.widthOf(column);
			const col = this.colgroupEl.createEl('col');
			col.style.setProperty('width', `${width}px`);
			total += width;
		}

		// `table-layout: fixed` with an auto width takes the *container's* width
		// and squeezes the columns into it — so a table wider than the pane never
		// overflows, and never scrolls sideways. Stating the width is what makes
		// the columns the widths they claim to be, and therefore also what makes
		// the pinned-column offsets computed from those widths correct.
		this.tableEl.style.setProperty('width', `${total}px`);
	}

	// ------------------------------------------------------------------ head

	private renderHead(): void {
		this.headEl.empty();
		const row = this.headEl.createEl('tr', { cls: 'rich-csv-head-row' });

		if (this.host.settings.showRowNumbers) {
			// The row-number column is always pinned and always at zero, so its
			// offset is a class rather than a computed inline style.
			const corner = row.createEl('th', { cls: 'rich-csv-corner is-pinned is-pinned-start' });
			setTooltip(corner, 'Row numbers are places in the file, not on screen');
		}

		const sort = this.state.sort;
		for (const column of this.model.columns) {
			const cell = row.createEl('th', { cls: 'rich-csv-header' });
			cell.dataset['col'] = String(column.index);
			this.pin(cell, column.index);

			const label = cell.createDiv({ cls: 'rich-csv-header-label' });
			if (column.computed) {
				// A mark on the header rather than on every cell: the column is computed,
				// which is a fact about the column, and the cells have enough in them.
				const mark = label.createSpan({ cls: 'rich-csv-computed-mark' });
				setIcon(mark, column.computed.error ? 'lucide-alert-triangle' : 'lucide-calculator');
				if (column.computed.error) mark.addClass('is-broken');
			}
			const name = label.createSpan({ cls: 'rich-csv-header-name', text: column.name || `Column ${column.index + 1}` });
			if (!column.name) name.addClass('is-unnamed');

			const rank = sortRank(sort, column.index);
			if (rank) {
				const arrow = label.createSpan({ cls: 'rich-csv-sort' });
				setIcon(arrow, rank.descending ? 'lucide-arrow-down' : 'lucide-arrow-up');
				// The number is what makes a two-column sort readable at a glance, and
				// with one column there is no order to state.
				if (sort.length > 1) arrow.createSpan({ cls: 'rich-csv-sort-rank', text: String(rank.position + 1) });
			}

			// Everything the column menu holds — pinning, the type override, insert,
			// rename, delete — hangs off a right-click, and a phone has no such thing.
			// Long-press produces a `contextmenu` event on some platforms and a text
			// selection on others, which is not a basis for the only route to half the
			// features, so on mobile the header carries a button that says so.
			if (Platform.isMobile) {
				const more = label.createSpan({ cls: 'rich-csv-header-more' });
				setIcon(more, 'lucide-chevron-down');
			}

			setTooltip(cell, this.headerTooltip(column));
			cell.createDiv({ cls: 'rich-csv-resize' });
		}

		if (this.showFilters) this.renderFilterRow();
	}

	private headerTooltip(column: Column): string {
		const name = column.name || 'Unnamed column';
		const computed = column.computed;
		if (!computed) return `${name} · ${column.type}${column.overridden ? ' (set by you)' : ''}`;
		// The formula first: it is the answer to "where does this number come from",
		// which is the only question this column ever raises.
		return computed.error
			? `${name} · ${computed.source}\n${computed.error}`
			: `${name} · ${computed.source}\nComputed, never written to the file · ${column.type}`;
	}

	private renderFilterRow(): void {
		const row = this.headEl.createEl('tr', { cls: 'rich-csv-filter-row' });
		if (this.host.settings.showRowNumbers) {
			row.createEl('th', { cls: 'is-pinned is-pinned-start' });
		}

		for (const column of this.model.columns) {
			const cell = row.createEl('th');
			this.pin(cell, column.index);
			const input = cell.createEl('input', {
				cls: 'rich-csv-filter',
				attr: { type: 'text', placeholder: 'Filter…' },
			});
			input.dataset['col'] = String(column.index);
			input.value = this.state.filters[column.key] ?? '';
		}
	}

	private delegateHead(): void {
		const component = this.host.component;

		component.registerDomEvent(this.headEl, 'click', (event: MouseEvent) => {
			const target = asElement(event.target);
			if (!target || target.closest('.rich-csv-resize') || target.closest('.rich-csv-filter')) return;
			const column = this.columnFrom(target);
			if (!column) return;
			if (target.closest('.rich-csv-header-more')) {
				this.columnMenu(event, column);
				return;
			}
			// Shift adds the column to the sort instead of replacing it, which is what
			// every table that has ever had a second sort column uses.
			this.applySort(nextSort(this.state.sort, column.index, event.shiftKey));
		});

		component.registerDomEvent(this.headEl, 'contextmenu', (event: MouseEvent) => {
			const column = this.columnFrom(asElement(event.target));
			if (!column) return;
			event.preventDefault();
			this.columnMenu(event, column);
		});

		component.registerDomEvent(this.headEl, 'input', (event: Event) => {
			const target = asElement(event.target);
			if (!target || !target.classList.contains('rich-csv-filter')) return;
			const column = this.columnFrom(target);
			if (!column || !target.instanceOf(HTMLInputElement)) return;
			if (target.value === '') delete this.state.filters[column.key];
			else this.state.filters[column.key] = target.value;
			this.host.onViewStateChange();
			// Rows only: re-rendering the head would take focus out of the box
			// currently being typed into.
			this.renderRows();
		});

		component.registerDomEvent(this.headEl, 'pointerdown', (event: PointerEvent) => {
			const target = asElement(event.target);
			if (!target || !target.classList.contains('rich-csv-resize')) return;
			const column = this.columnFrom(target);
			if (!column) return;
			this.startResize(event, target, column);
		});

		component.registerDomEvent(this.headEl, 'dblclick', (event: MouseEvent) => {
			const target = asElement(event.target);
			if (!target || !target.classList.contains('rich-csv-resize')) return;
			const column = this.columnFrom(target);
			if (!column) return;
			delete this.state.widths[column.key];
			this.host.onViewStateChange();
			this.render();
		});
	}

	/**
	 * Dragging a column edge, by mouse or by finger.
	 *
	 * The finger is why there is a slop threshold. On a phone the handle has to be
	 * wide enough to hit and therefore sits *inside* the right-hand end of the
	 * header, over territory that was a plain header tap before — so a press that
	 * never travels `RESIZE_SLOP` is handed back as one. Nothing is written to the
	 * width until it does, which also means a stray touch leaves no trace.
	 */
	private startResize(event: PointerEvent, handle: HTMLElement, column: Column): void {
		event.preventDefault();
		event.stopPropagation();

		const startX = event.clientX;
		const startWidth = this.widthOf(column);
		let dragging = false;
		handle.setPointerCapture(event.pointerId);

		const move = (moved: PointerEvent) => {
			const delta = moved.clientX - startX;
			if (!dragging && Math.abs(delta) < RESIZE_SLOP) return;
			dragging = true;
			this.state.widths[column.key] = Math.round(clamp(startWidth + delta, MIN_COLUMN_WIDTH, MAX_COLUMN_WIDTH));
			// Only the column widths, and deliberately not a full render: rebuilding
			// the head would replace the handle that currently holds pointer capture,
			// and the drag would stop dead. Pinned columns to the right of this one
			// therefore sit at a stale offset until the pointer comes up.
			this.renderColumns();
		};
		const up = () => {
			handle.removeEventListener('pointermove', move);
			handle.removeEventListener('pointerup', up);
			handle.removeEventListener('pointercancel', up);
			if (!dragging) {
				// Only where the handle covers part of the header. On a desktop it is a
				// sliver straddling the border, and a click on a border sorting the
				// column would be a surprise.
				if (Platform.isMobile) this.applySort(nextSort(this.state.sort, column.index));
				return;
			}
			this.host.onViewStateChange();
			this.render();
		};

		handle.addEventListener('pointermove', move);
		handle.addEventListener('pointerup', up);
		handle.addEventListener('pointercancel', up);
	}

	private columnFrom(target: HTMLElement | null): Column | null {
		const holder = target?.closest<HTMLElement>('[data-col]');
		if (!holder) return null;
		const index = Number(holder.dataset['col']);
		return this.model.columns.find((column) => column.index === index) ?? null;
	}

	// ------------------------------------------------------------------ body

	/**
	 * A scroll normally means a new window of rows. While a cell is being edited
	 * it means nothing of the sort.
	 *
	 * On a phone, opening the software keyboard shrinks the viewport and scrolls
	 * the focused element into view — a scroll event, arriving a frame after the
	 * edit began. Rebuilding the body on it emptied the tbody, took the textarea
	 * with it, and the keyboard closed again over a cell that had reverted to
	 * text: tapping a cell moved the table and cleared the edit. So an open editor
	 * outranks the row window. The body keeps the rows it has — they are still the
	 * right rows, the scroll moved by less than the overscan in every real case —
	 * and catches up the moment the edit ends.
	 */
	private onScroll(): void {
		this.refreshWindow();
	}

	/**
	 * The pane changed size, so the window of rows that fills it is the wrong
	 * size too. Nothing recomputed it before: making a pane taller left blank
	 * space under the last rendered row until something scrolled — and on a
	 * phone, the keyboard opening and closing is a resize.
	 */
	onResize(): void {
		this.refreshWindow();
	}

	private refreshWindow(): void {
		if (this.editing) {
			this.bodyStale = true;
			return;
		}
		this.renderBody();
	}

	private renderBody(): void {
		this.bodyStale = false;
		// Measured *before* the body is emptied, and this order is the whole
		// difference between a grid that scrolls and one that does not.
		//
		// Emptying the tbody collapses the table to its header. Reading a layout
		// property while it is in that state — which `clientHeight` and
		// `offsetHeight` both do — makes the browser flush layout, see a scroll
		// container whose content no longer overflows, and clamp `scrollTop` to
		// zero. Since this runs on every scroll event, the wheel would move the
		// view down and this would snap it straight back to the top.
		const height = this.rowHeight;
		const scrollTop = this.scrollEl.scrollTop;
		const viewport = Math.max(this.scrollEl.clientHeight, 400);
		const headHeight = this.headEl.offsetHeight;

		// Scrolling can take the row being edited off screen. The edit is kept
		// rather than dropped, which is what a spreadsheet does too.
		this.commitEdit();
		this.bodyEl.empty();

		const total = this.model.visible.length;
		if (total === 0) {
			this.windowStart = 0;
			this.windowEnd = 0;
			this.renderEmptyState();
			return;
		}

		this.showEmptyState(false);

		const first = Math.max(0, Math.floor(scrollTop / height) - OVERSCAN);
		const last = Math.min(total, Math.ceil((scrollTop + viewport - headHeight) / height) + OVERSCAN);
		this.windowStart = first;
		this.windowEnd = last;

		this.spacer(first * height);
		for (let position = first; position < last; position++) {
			const rowIndex = this.model.visible[position];
			if (rowIndex !== undefined) this.renderRow(rowIndex);
		}
		this.spacer((total - last) * height);

		// Belt and braces for the clamp above: nothing between the measurement and
		// here reads layout, so it should not have happened — but a filter or a
		// delete legitimately makes the document shorter, and putting the position
		// back lets the browser re-clamp it against the height it now has.
		if (this.scrollEl.scrollTop !== scrollTop) this.scrollEl.scrollTop = scrollTop;
	}

	private spacer(height: number): void {
		if (height <= 0) return;
		const row = this.bodyEl.createEl('tr', { cls: 'rich-csv-spacer' });
		const cell = row.createEl('td', { attr: { colspan: String(this.columnSpan()) } });
		cell.style.setProperty('height', `${height}px`);
	}

	private columnSpan(): number {
		return Math.max(1, this.model.columns.length + (this.host.settings.showRowNumbers ? 1 : 0));
	}

	/** Shows or hides the message, and with it the table it stands in for. */
	private showEmptyState(visible: boolean): void {
		this.emptyEl.toggleClass('is-visible', visible);
		// A file with no columns has nothing to put in a header either, and an empty
		// 56px header bar above the message is just a smudge.
		this.tableEl.toggleClass('is-hidden', visible && this.model.columns.length === 0);
	}

	private renderEmptyState(): void {
		this.emptyEl.empty();
		this.showEmptyState(true);

		if (!this.doc || this.doc.rows.length === 0) {
			this.emptyEl.createSpan({ text: 'This file is empty.' });
			if (this.host.readOnly) return;
			const button = this.emptyEl.createEl('button', { text: 'Start a table', cls: 'rich-csv-empty-action' });
			// Not registerDomEvent: this button is replaced on every render, and the
			// view would keep a reference to each dead one until the tab closed.
			button.addEventListener('click', () => void this.startTable());
			return;
		}

		this.emptyEl.createSpan({
			text: isFiltering(this.state) ? 'No rows match.' : 'This file has a header row and nothing else.',
		});
	}

	private renderRow(rowIndex: number): void {
		const doc = this.doc;
		if (!doc) return;

		const row = this.bodyEl.createEl('tr', { cls: 'rich-csv-row' });
		row.dataset['row'] = String(rowIndex);
		if (this.selection.has(rowIndex)) row.addClass('is-selected');

		if (this.host.settings.showRowNumbers) {
			row.createEl('td', { cls: 'rich-csv-number is-pinned is-pinned-start', text: String(rowIndex) });
		}

		for (const column of this.model.columns) {
			const cell = row.createEl('td', { cls: `rich-csv-cell is-${column.type}` });
			cell.dataset['col'] = String(column.index);
			this.pin(cell, column.index);
			if (this.active && this.active.row === rowIndex && this.active.column === column.index) {
				cell.addClass('is-active');
			}

			const text = this.model.values.text(rowIndex, column);
			const content = cell.createDiv({ cls: 'rich-csv-cell-content', text });
			if (!column.computed) continue;

			cell.addClass('is-computed');
			if (text !== CELL_ERROR) continue;
			content.addClass('is-error');
			// Which row it went wrong in is the useful half — a formula is usually
			// fine everywhere except the two rows with something odd in them.
			const problem = this.model.values.problem(rowIndex, column);
			if (problem) setTooltip(cell, problem);
		}
	}

	private delegateBody(): void {
		const component = this.host.component;

		component.registerDomEvent(this.bodyEl, 'mousedown', (event: MouseEvent) => {
			const target = asElement(event.target);
			if (!target || target.closest('.rich-csv-editor')) return;
			const number = target.closest('.rich-csv-number');
			const ref = this.cellFrom(target);
			if (number) {
				const rowIndex = this.rowFrom(target);
				if (rowIndex !== null) this.selectRow(rowIndex, event);
				return;
			}
			if (ref) this.setActive(ref.row, ref.column);
		});

		component.registerDomEvent(this.bodyEl, 'dblclick', (event: MouseEvent) => {
			const ref = this.cellFrom(asElement(event.target));
			if (ref) this.beginEdit(ref.row, ref.column);
		});

		// One tap edits on a phone: there is no second click to wait for, and no
		// keyboard to start typing on.
		if (Platform.isMobile) {
			component.registerDomEvent(this.bodyEl, 'click', (event: MouseEvent) => {
				if (this.suppressTap) {
					this.suppressTap = false;
					return;
				}
				const ref = this.cellFrom(asElement(event.target));
				if (ref) this.beginEdit(ref.row, ref.column);
			});
			this.delegateLongPress();
		}

		component.registerDomEvent(this.bodyEl, 'contextmenu', (event: MouseEvent) => {
			const target = asElement(event.target);
			const rowIndex = this.rowFrom(target);
			if (rowIndex === null) return;
			event.preventDefault();
			this.openRowMenu(event, target, rowIndex);
		});
	}

	/**
	 * Long press for the row menu, on mobile only.
	 *
	 * The same job `contextmenu` does with a mouse, done from pointer events
	 * because that is the one way to get it that behaves the same on both phone
	 * platforms. A press that drifts is a scroll and a press that is short is a
	 * tap, so both cancel it; the tap that arrives after the menu has opened is
	 * swallowed, or it would open an editor behind the menu.
	 */
	private delegateLongPress(): void {
		const component = this.host.component;
		let timer: number | null = null;
		let origin: { x: number; y: number } | null = null;

		const cancel = () => {
			if (timer !== null) window.clearTimeout(timer);
			timer = null;
			origin = null;
		};

		component.registerDomEvent(this.bodyEl, 'pointerdown', (event: PointerEvent) => {
			cancel();
			if (this.editing || event.pointerType === 'mouse') return;
			const target = asElement(event.target);
			const rowIndex = this.rowFrom(target);
			if (rowIndex === null) return;
			origin = { x: event.clientX, y: event.clientY };
			timer = window.setTimeout(() => {
				timer = null;
				this.suppressTap = true;
				this.openRowMenu(event, target, rowIndex);
			}, LONG_PRESS_MS);
		});

		component.registerDomEvent(this.bodyEl, 'pointermove', (event: PointerEvent) => {
			if (!origin) return;
			const drift = Math.hypot(event.clientX - origin.x, event.clientY - origin.y);
			if (drift > LONG_PRESS_SLOP) cancel();
		});
		component.registerDomEvent(this.bodyEl, 'pointerup', cancel);
		component.registerDomEvent(this.bodyEl, 'pointercancel', cancel);
	}

	/** Selects what the menu is about to act on, then opens it. */
	private openRowMenu(event: MouseEvent, target: HTMLElement | null, rowIndex: number): void {
		const ref = this.cellFrom(target);
		if (ref) this.setActive(ref.row, ref.column);
		if (!this.selection.has(rowIndex)) {
			this.selection.clear();
			this.selection.add(rowIndex);
			this.anchor = rowIndex;
			this.renderBody();
		}
		this.rowMenu(event, rowIndex);
	}

	private rowFrom(target: HTMLElement | null): number | null {
		const row = target?.closest<HTMLElement>('[data-row]');
		if (!row) return null;
		const index = Number(row.dataset['row']);
		return Number.isInteger(index) ? index : null;
	}

	private cellFrom(target: HTMLElement | null): CellRef | null {
		const cell = target?.closest<HTMLElement>('td[data-col]');
		const row = this.rowFrom(target);
		if (!cell || row === null) return null;
		const column = Number(cell.dataset['col']);
		return Number.isInteger(column) ? { row, column } : null;
	}

	private cellEl(row: number, column: number): HTMLElement | null {
		return this.bodyEl.querySelector<HTMLElement>(`tr[data-row="${row}"] td[data-col="${column}"]`);
	}

	// ------------------------------------------------------------------ foot

	/**
	 * The summary row: a cell per column, showing whatever that column has been
	 * asked for and inviting a choice when it has not.
	 *
	 * Computed from `model.visible`, which is the filtered rows — so a filter and
	 * a sum are one action rather than three, and the number always describes the
	 * table in front of you rather than the file behind it. The status bar already
	 * says how many rows are being hidden, and the menu says it again.
	 */
	private renderFoot(): void {
		this.footEl.empty();
		this.footEl.toggleClass('is-hidden', !this.showSummary || this.model.columns.length === 0);
		if (!this.showSummary || this.model.columns.length === 0) return;

		const row = this.footEl.createEl('tr', { cls: 'rich-csv-summary-row' });
		if (this.host.settings.showRowNumbers) {
			const corner = row.createEl('th', { cls: 'rich-csv-summary-corner is-pinned is-pinned-start' });
			setIcon(corner, 'lucide-sigma');
			setTooltip(corner, isFiltering(this.state) ? 'Summaries count the rows the filter leaves' : 'Summaries');
		}

		for (const column of this.model.columns) {
			const cell = row.createEl('th', { cls: 'rich-csv-summary' });
			cell.dataset['col'] = String(column.index);
			this.pin(cell, column.index);

			const kind = this.state.summaries[column.key] ?? 'none';
			const result = summarize(kind, this.columnValues(column));
			if (!result) {
				// Empty but not blank: a footer of nothing at all is a bar nobody would
				// think to click on.
				cell.createDiv({ cls: 'rich-csv-summary-content is-empty', text: '—' });
				setTooltip(cell, `Summarise ${column.name || 'this column'}`);
				continue;
			}

			const content = cell.createDiv({ cls: 'rich-csv-summary-content' });
			content.createSpan({ cls: 'rich-csv-summary-label', text: result.label });
			content.createSpan({ cls: 'rich-csv-summary-value', text: result.value });
			setTooltip(
				cell,
				isFiltering(this.state)
					? `${SUMMARY_NAMES[kind]} of the ${this.model.visible.length} rows the filter leaves`
					: `${SUMMARY_NAMES[kind]} of ${this.model.visible.length} rows`,
			);
		}
	}

	/** One column's visible cells, in display order, computed values included. */
	private columnValues(column: Column): string[] {
		return this.model.visible.map((row) => this.model.values.text(row, column));
	}

	private delegateFoot(): void {
		this.host.component.registerDomEvent(this.footEl, 'click', (event: MouseEvent) => {
			const column = this.columnFrom(asElement(event.target));
			if (column) this.summaryMenu(event, column);
		});
	}

	private summaryMenu(event: MouseEvent, column: Column): void {
		const menu = new Menu();
		const current = this.state.summaries[column.key] ?? 'none';

		if (isFiltering(this.state)) {
			menu.addItem((item) =>
				item.setTitle(`Counting the ${this.model.visible.length} rows the filter leaves`).setDisabled(true),
			);
		}

		for (const kind of SUMMARIES) {
			// The numeric ones are offered on every column — a column of mostly
			// numbers is still worth a sum — but they are kept together, after a
			// separator, so the useful ones for a text column come first.
			if (kind === NUMERIC_SUMMARIES[0]) menu.addSeparator();
			menu.addItem((item) =>
				item
					.setTitle(SUMMARY_NAMES[kind])
					.setChecked(kind === current)
					.onClick(() => this.setSummary(column, kind)),
			);
		}

		menu.showAtMouseEvent(event);
	}

	private setSummary(column: Column, kind: Summary): void {
		if (kind === 'none') delete this.state.summaries[column.key];
		else this.state.summaries[column.key] = kind;
		this.host.onViewStateChange();
		this.renderFoot();
	}

	private renderStatus(): void {
		this.statusEl.empty();
		const doc = this.doc;
		if (!doc) return;

		const shown = this.model.visible.length;
		const parts = [
			isFiltering(this.state) ? `${shown} of ${this.model.total} rows` : `${this.model.total} rows`,
			`${columnCount(doc)} columns`,
			describeDelimiter(doc.delimiter),
		];

		const sort = this.describeSort();
		if (sort) parts.push(`sorted by ${sort} — view only, the file keeps its order`);

		this.statusEl.setText(parts.join(' · '));
	}

	/** "status ↑, then year ↓", or null when nothing is sorted. */
	private describeSort(): string | null {
		const parts: string[] = [];
		for (const entry of this.state.sort) {
			const column = this.model.columns.find((candidate) => candidate.index === entry.column);
			if (!column) continue;
			parts.push(`${column.name || `column ${column.index + 1}`} ${entry.descending ? '↓' : '↑'}`);
		}
		if (parts.length === 0) return null;
		return parts.join(', then ');
	}

	// ----------------------------------------------------------- interaction

	/**
	 * `focus` is false only when an editor is about to take the focus anyway.
	 * Moving it to the scroll container first and to a textarea a line later is
	 * two focus changes in one gesture, and a phone answers that by opening the
	 * keyboard and immediately closing it again.
	 */
	private setActive(row: number, column: number, focus = true): void {
		this.commitEdit();
		const previous = this.active;
		if (previous) this.cellEl(previous.row, previous.column)?.removeClass('is-active');
		this.active = { row, column };
		this.cellEl(row, column)?.addClass('is-active');
		if (focus) this.scrollEl.focus();
	}

	private selectRow(rowIndex: number, event: MouseEvent): void {
		const position = this.model.visible.indexOf(rowIndex);

		if (event.shiftKey && this.anchor !== null) {
			const from = this.model.visible.indexOf(this.anchor);
			if (from >= 0 && position >= 0) {
				this.selection.clear();
				const [start, end] = from <= position ? [from, position] : [position, from];
				for (let i = start; i <= end; i++) {
					const row = this.model.visible[i];
					if (row !== undefined) this.selection.add(row);
				}
			}
		} else if (event.metaKey || event.ctrlKey) {
			if (this.selection.has(rowIndex)) this.selection.delete(rowIndex);
			else this.selection.add(rowIndex);
			this.anchor = rowIndex;
		} else {
			this.selection.clear();
			this.selection.add(rowIndex);
			this.anchor = rowIndex;
		}

		this.renderBody();
	}

	private onKeyDown(event: KeyboardEvent): void {
		if (this.editor) return;
		// The filter boxes live in the thead, which is inside the scroll container
		// this listener is on. Without this, typing into one is also a printable
		// key arriving at the grid, which starts an edit on the selected cell.
		if (isTextInput(event.target)) return;

		if (event.key === 'Escape') {
			if (this.selection.size === 0) return;
			this.selection.clear();
			this.renderBody();
			return;
		}

		const active = this.active;
		if (!active) return;

		const position = this.model.visible.indexOf(active.row);
		const lastColumn = this.model.columns.length - 1;

		switch (event.key) {
			case 'ArrowDown':
				event.preventDefault();
				this.moveActive(position + 1, active.column);
				return;
			case 'ArrowUp':
				event.preventDefault();
				this.moveActive(position - 1, active.column);
				return;
			case 'ArrowRight':
				event.preventDefault();
				this.moveActive(position, Math.min(lastColumn, active.column + 1));
				return;
			case 'ArrowLeft':
				event.preventDefault();
				this.moveActive(position, Math.max(0, active.column - 1));
				return;
			case 'PageDown':
				event.preventDefault();
				this.moveActive(position + this.pageSize(), active.column);
				return;
			case 'PageUp':
				event.preventDefault();
				this.moveActive(position - this.pageSize(), active.column);
				return;
			case 'Tab':
				event.preventDefault();
				this.moveActive(position, clamp(active.column + (event.shiftKey ? -1 : 1), 0, lastColumn));
				return;
			case 'Enter':
			case 'F2':
				event.preventDefault();
				this.beginEdit(active.row, active.column);
				return;
			case 'Delete':
			case 'Backspace':
				event.preventDefault();
				this.writeCell(active.row, active.column, '');
				return;
			default:
				break;
		}

		// A printable key starts an edit containing that key, the way every
		// spreadsheet since VisiCalc has behaved.
		if (event.key.length === 1 && !event.metaKey && !event.ctrlKey && !event.altKey) {
			event.preventDefault();
			this.beginEdit(active.row, active.column, event.key);
		}
	}

	private pageSize(): number {
		return Math.max(1, Math.floor(this.scrollEl.clientHeight / this.rowHeight) - 1);
	}

	private moveActive(position: number, column: number): void {
		const bounded = clamp(position, 0, this.model.visible.length - 1);
		const row = this.model.visible[bounded];
		if (row === undefined) return;
		this.scrollIntoView(bounded);
		this.setActive(row, column);
	}

	private scrollIntoView(position: number): void {
		const height = this.rowHeight;
		// Both bars float over the rows, so the room a row has to be visible in is
		// what is left between them.
		const headHeight = this.headEl.offsetHeight;
		const footHeight = this.footEl.offsetHeight;
		const top = position * height;
		const viewTop = this.scrollEl.scrollTop;
		const viewBottom = viewTop + this.scrollEl.clientHeight - headHeight - footHeight;

		if (top < viewTop) this.scrollEl.scrollTop = top;
		else if (top + height > viewBottom) {
			this.scrollEl.scrollTop = top + height + headHeight + footHeight - this.scrollEl.clientHeight;
		} else if (position < this.windowStart || position >= this.windowEnd) {
			this.renderBody();
		}
	}

	// --------------------------------------------------------------- editing

	private beginEdit(row: number, column: number, initial?: string): void {
		const doc = this.doc;
		if (this.host.readOnly || !doc) return;

		// A computed cell has no text of its own to change. Saying so beats an
		// editor that accepts a value and throws it away on the next render.
		const target = this.model.columns.find((candidate) => candidate.index === column);
		if (target?.computed) {
			this.setActive(row, column);
			new Notice('This column is computed. Edit its formula from the column menu.');
			return;
		}

		// On a phone the edit happens in a dialog rather than in the cell. See
		// `editInDialog`: an input focused inside this view brings up the software
		// keyboard, and the view's box collapses while it is up.
		if (Platform.isMobile) {
			void this.editInDialog(row, column, initial);
			return;
		}

		this.commitEdit();
		this.setActive(row, column, false);

		const cell = this.cellEl(row, column);
		if (!cell) return;

		cell.empty();
		cell.addClass('is-editing');
		// `enterkeyhint` is what puts a "done" key on a phone's keyboard rather than
		// a newline glyph, which is what Enter does here: Shift+Enter is the newline.
		const input = cell.createEl('textarea', {
			cls: 'rich-csv-editor',
			attr: { rows: '1', spellcheck: 'false', enterkeyhint: 'done' },
		});
		input.value = initial ?? cellValue(doc, row, column);
		this.editor = input;
		this.editing = { row, column };

		// The editor floats over the rows below rather than pushing them down: the
		// row height is what the virtualised body counts in, and a row that grew
		// while it was being edited would put every row under it in the wrong place.
		const grow = () => {
			// Back to one row first: `scrollHeight` is never less than the height the
			// element already has, so measuring a shrinking value without this would
			// leave the editor at its high-water mark.
			input.style.setProperty('height', `${this.rowHeight - 1}px`);
			input.style.setProperty('height', `${input.scrollHeight}px`);
		};

		input.focus();
		if (initial === undefined) input.select();
		else input.setSelectionRange(input.value.length, input.value.length);
		grow();

		input.addEventListener('input', grow);
		input.addEventListener('keydown', (event) => this.onEditorKey(event, row, column));
		input.addEventListener('blur', () => this.commitEdit());
	}

	/**
	 * The mobile cell editor.
	 *
	 * The in-cell textarea cannot be used on a phone. Focusing it opens the
	 * software keyboard, and while that keyboard is up this view's box shrinks to
	 * a couple of hundred pixels — the table area collapses to nothing, so the
	 * cell being edited, and the editor in it, are simply not on screen any more.
	 * Not scrolled off: gone, with the toolbar and the status bar left sitting on
	 * top of each other.
	 *
	 * A modal is the one text box on mobile Obsidian that is laid out against the
	 * app rather than against a view, which is why every dialog the app itself
	 * puts up works with the keyboard. So the phone gets a dialog holding one
	 * cell, and whatever the layout does underneath it happens out of sight and
	 * is over by the time the dialog closes.
	 */
	private async editInDialog(row: number, column: number, initial?: string): Promise<void> {
		const doc = this.doc;
		if (!doc) return;

		this.setActive(row, column);
		const target = this.model.columns.find((candidate) => candidate.index === column);
		const value = await editCell(this.host.app, {
			title: target?.name || `Column ${column + 1}`,
			where: `Row ${row} in the file`,
			value: initial ?? cellValue(doc, row, column),
		});
		if (value === null) return;
		this.writeCell(row, column, value);
	}

	private onEditorKey(event: KeyboardEvent, row: number, column: number): void {
		if (event.key === 'Escape') {
			event.preventDefault();
			event.stopPropagation();
			this.cancelEdit();
			this.renderBody();
			this.setActive(row, column);
			return;
		}
		if (event.key === 'Enter') {
			// Shift+Enter is the textarea's own newline, left alone on purpose. The
			// value is written to the file as a quoted multi-line field — see
			// `needsQuoting` in serialize.ts — and read back as one cell.
			if (event.shiftKey) return;
			event.preventDefault();
			this.commitEdit();
			this.moveActive(this.model.visible.indexOf(row) + 1, column);
			return;
		}
		if (event.key === 'Tab') {
			event.preventDefault();
			const next = clamp(column + (event.shiftKey ? -1 : 1), 0, this.model.columns.length - 1);
			this.commitEdit();
			this.moveActive(this.model.visible.indexOf(row), next);
		}
	}

	/** Writes what is in the editor, if there is one, and takes it down. */
	private commitEdit(): void {
		const input = this.editor;
		const target = this.editing;
		this.editor = null;
		this.editing = null;
		if (!input || !target) return;

		const value = input.value;
		input.remove();
		this.writeCell(target.row, target.column, value);
		this.catchUp();
	}

	private cancelEdit(): void {
		const input = this.editor;
		this.editor = null;
		this.editing = null;
		input?.remove();
		this.catchUp();
	}

	/** Pays back whatever `onScroll` let the edit postpone. */
	private catchUp(): void {
		if (this.bodyStale) this.renderBody();
	}

	private writeCell(row: number, column: number, value: string): void {
		if (this.host.readOnly || !this.doc) return;
		const changed = setCell(this.doc, row, column, value);
		if (changed) this.host.onDocumentChange();
		// Re-rendering either way: even an unchanged cell has an editor in it that
		// has to go back to being text. A changed one may also have moved, if the
		// sort is on the column it is in.
		this.renderRows();
		if (this.active) this.cellEl(this.active.row, this.active.column)?.addClass('is-active');
	}

	// ----------------------------------------------------------------- menus

	private columnMenu(event: MouseEvent, column: Column): void {
		const menu = new Menu();
		const sort = this.state.sort;
		const rank = sortRank(sort, column.index);
		const only = sort.length === 1 && rank !== null;

		menu.addItem((item) =>
			item
				.setTitle('Sort ascending')
				.setIcon('lucide-arrow-up')
				.setChecked(only && rank !== null && !rank.descending)
				.onClick(() => this.applySort([{ column: column.index, descending: false }])),
		);
		menu.addItem((item) =>
			item
				.setTitle('Sort descending')
				.setIcon('lucide-arrow-down')
				.setChecked(only && rank !== null && rank.descending)
				.onClick(() => this.applySort([{ column: column.index, descending: true }])),
		);

		// The Shift-click equivalents, spelled out — the gesture is not discoverable
		// and on a phone it does not exist at all. Only offered once there is a sort
		// for this column to come after.
		if (sort.length > 0 && (!rank || rank.position > 0 || sort.length > 1)) {
			menu.addItem((item) =>
				item
					.setTitle('Then by this, ascending')
					.setIcon('lucide-corner-down-right')
					.setChecked(rank !== null && rank.position > 0 && !rank.descending)
					.onClick(() => this.applySort(addToSort(sort, column.index, false))),
			);
			menu.addItem((item) =>
				item
					.setTitle('Then by this, descending')
					.setIcon('lucide-corner-down-right')
					.setChecked(rank !== null && rank.position > 0 && rank.descending)
					.onClick(() => this.applySort(addToSort(sort, column.index, true))),
			);
		}
		if (rank && sort.length > 1) {
			menu.addItem((item) =>
				item
					.setTitle('Remove from sort')
					.setIcon('lucide-minus')
					.onClick(() => this.applySort(sort.filter((entry) => entry.column !== column.index))),
			);
		}
		if (sort.length > 0) {
			menu.addItem((item) => item.setTitle('Clear sort').setIcon('lucide-x').onClick(() => this.applySort([])));
		}

		// Flat rather than a submenu: `setSubmenu` is newer than this plugin's
		// minimum Obsidian version, and five items is not a menu worth nesting.
		menu.addSeparator();
		menu.addItem((item) => item.setTitle('Sort this column as').setIcon('lucide-shapes').setDisabled(true));
		for (const type of COLUMN_TYPES) {
			menu.addItem((item) =>
				item
					.setTitle(type === 'auto' ? `Whatever it looks like (${column.type})` : capitalise(type))
					.setChecked(type === 'auto' ? !column.overridden : column.overridden && column.type === type)
					.onClick(() => this.setColumnType(column, type)),
			);
		}

		menu.addSeparator();
		menu.addItem((item) =>
			item
				.setTitle(this.state.pinned > column.index ? 'Unpin from here' : 'Pin up to this column')
				.setIcon('lucide-pin')
				.onClick(() => {
					this.state.pinned = this.state.pinned > column.index ? column.index : column.index + 1;
					this.host.onViewStateChange();
					this.render();
				}),
		);
		// The other way back to the default width is a double-click on the resize
		// handle, which is a gesture a touch screen does not really have.
		if (this.state.widths[column.key] !== undefined) {
			menu.addItem((item) =>
				item
					.setTitle('Reset column width')
					.setIcon('lucide-move-horizontal')
					.onClick(() => {
						delete this.state.widths[column.key];
						this.host.onViewStateChange();
						this.render();
					}),
			);
		}

		// A derived column is view state, so its items are here whether or not the
		// file can be written — and none of the ones below, which all change the
		// file, apply to a column the file does not have.
		if (column.computed) {
			menu.addSeparator();
			menu.addItem((item) =>
				item
					.setTitle('Edit formula…')
					.setIcon('lucide-calculator')
					.onClick(() => void this.editDerivedColumn(column)),
			);
			menu.addItem((item) =>
				item
					.setTitle('Remove derived column')
					.setIcon('lucide-trash-2')
					.setWarning(true)
					.onClick(() => this.removeDerivedColumn(column)),
			);
			menu.showAtMouseEvent(event);
			return;
		}

		if (!this.host.readOnly) {
			menu.addSeparator();
			menu.addItem((item) =>
				item
					.setTitle('Rename column…')
					.setIcon('lucide-pencil')
					.onClick(() => void this.renameColumn(column)),
			);
			menu.addItem((item) =>
				item
					.setTitle('Insert column left…')
					.setIcon('lucide-arrow-left-to-line')
					.onClick(() => void this.insertColumnAt(column.index)),
			);
			menu.addItem((item) =>
				item
					.setTitle('Insert column right…')
					.setIcon('lucide-arrow-right-to-line')
					.onClick(() => void this.insertColumnAt(column.index + 1)),
			);
			menu.addItem((item) =>
				item
					.setTitle('Move left')
					.setIcon('lucide-chevron-left')
					.setDisabled(column.index === 0)
					.onClick(() => this.moveColumnTo(column.index, column.index - 1)),
			);
			menu.addItem((item) =>
				item
					.setTitle('Move right')
					.setIcon('lucide-chevron-right')
					// The last column the *file* has. The derived ones sit after it and
					// are not somewhere a file column can be moved to.
					.setDisabled(column.index >= this.fileColumns() - 1)
					.onClick(() => this.moveColumnTo(column.index, column.index + 1)),
			);
			menu.addSeparator();
			menu.addItem((item) =>
				item
					.setTitle('Delete column')
					.setIcon('lucide-trash-2')
					.setWarning(true)
					.onClick(() => void this.deleteColumn(column)),
			);
		}

		menu.showAtMouseEvent(event);
	}

	private rowMenu(event: MouseEvent, rowIndex: number): void {
		if (this.host.readOnly) return;

		const menu = new Menu();
		const rows = this.selection.size > 1 && this.selection.has(rowIndex) ? [...this.selection] : [rowIndex];

		if (this.state.sort.length > 0 || isFiltering(this.state)) {
			// "Above" and "below" mean above and below *in the file*, which with a
			// sort or a filter on is not what the screen is showing.
			menu.addItem((item) => item.setTitle('Above and below mean in the file').setDisabled(true));
		}

		menu.addItem((item) =>
			item
				.setTitle('Insert row above')
				.setIcon('lucide-arrow-up-to-line')
				.onClick(() => this.insertRowAt(rowIndex)),
		);
		menu.addItem((item) =>
			item
				.setTitle('Insert row below')
				.setIcon('lucide-arrow-down-to-line')
				.onClick(() => this.insertRowAt(rowIndex + 1)),
		);
		menu.addItem((item) =>
			item
				.setTitle('Duplicate row')
				.setIcon('lucide-copy')
				.onClick(() => {
					if (!this.doc || duplicateRow(this.doc, rowIndex) === null) return;
					this.host.onDocumentChange();
					this.render();
				}),
		);
		menu.addSeparator();
		menu.addItem((item) =>
			item
				.setTitle(rows.length > 1 ? `Delete ${rows.length} rows` : 'Delete row')
				.setIcon('lucide-trash-2')
				.setWarning(true)
				.onClick(() => void this.deleteRows(rows)),
		);

		menu.showAtMouseEvent(event);
	}

	// ------------------------------------------------------------ operations

	/**
	 * The one place a sort reaches the file, and only because it was asked to.
	 *
	 * Filters are not applied — see `sortedOrder`. The sort is cleared afterwards,
	 * because the file is now in that order and a view sort on top of it would
	 * show the same thing while making the row numbers disagree with the screen
	 * again for no reason.
	 */
	private async writeSortToFile(): Promise<void> {
		const doc = this.doc;
		const description = this.describeSort();
		if (this.host.readOnly || !doc || !description) return;

		const order = sortedOrder(doc, this.state);

		if (this.host.settings.confirmDestructive) {
			const hidden = this.model.total - this.model.visible.length;
			const ok = await confirm(this.host.app, {
				title: 'Write this sort into the file',
				message:
					`${this.model.total} rows will be written in this order: ${description}. ` +
					(hidden > 0
						? `The ${hidden} rows the filter is hiding are sorted too, not removed. `
						: '') +
					'This is a change to the file, and it is the only thing sorting ever writes. Cmd/Ctrl+Z undoes it.',
				cta: 'Write it',
			});
			if (!ok) return;
		}

		if (!reorderRows(doc, order)) {
			new Notice('The file is already in that order.');
			this.applySort([]);
			return;
		}

		// Every row index just moved, so nothing that referred to one still means
		// what it did.
		this.active = null;
		this.selection.clear();
		this.anchor = null;

		this.host.onDocumentChange();
		this.applySort([]);
		new Notice(`Rows written in ${description} order.`);
	}

	private applySort(sort: SortState[]): void {
		this.state.sort = sort;
		this.host.onViewStateChange();
		this.render();
	}

	private setColumnType(column: Column, type: ColumnType): void {
		if (type === 'auto') delete this.state.types[column.key];
		else this.state.types[column.key] = type;
		this.host.onViewStateChange();
		this.render();
	}

	private insertRowAt(index: number): void {
		if (this.host.readOnly || !this.doc) return;
		const at = insertRow(this.doc, index);
		this.host.onDocumentChange();
		this.render();
		this.beginEdit(at, 0);
	}

	private addRowAtEnd(): void {
		if (!this.doc) return;
		this.insertRowAt(this.doc.rows.length);
	}

	private async insertColumnAt(index: number): Promise<void> {
		const doc = this.doc;
		if (this.host.readOnly || !doc) return;
		const name = await prompt(this.host.app, { title: 'New column', label: 'Header', cta: 'Insert' });
		if (name === null) return;
		insertColumn(doc, index, name);
		// A sort names a column by its position, and everything from here rightwards
		// just moved one along.
		this.state.sort = remapSort(this.state.sort, afterInsert(index));
		this.host.onDocumentChange();
		this.host.onViewStateChange();
		this.render();
	}

	private async addColumnAtEnd(): Promise<void> {
		if (!this.doc) return;
		await this.insertColumnAt(columnCount(this.doc));
	}

	private moveColumnTo(from: number, to: number): void {
		if (this.host.readOnly || !this.doc || !moveColumn(this.doc, from, to)) return;
		this.state.sort = remapSort(this.state.sort, afterMove(from, to));
		this.host.onDocumentChange();
		this.host.onViewStateChange();
		this.render();
	}

	private fileColumns(): number {
		return this.doc ? columnCount(this.doc) : 0;
	}

	// ------------------------------------------------------- derived columns

	/**
	 * A column the view computes and the file never hears about.
	 *
	 * Everything about it lives in the view state beside the sort and the filters
	 * — the formula included — so the CSV keeps exactly the columns it had, and
	 * another tool reading the same file sees no trace of this. That is the whole
	 * argument for having them: see docs/decisions.md.
	 */
	private async addDerivedColumn(): Promise<void> {
		const draft = await formulaPrompt(this.host.app, {
			title: 'New derived column',
			name: '',
			formula: '',
			cta: 'Add',
			columns: this.referenceableColumns(),
		});
		if (!draft) return;

		this.state.derived.push({
			id: this.newDerivedId(),
			name: draft.name.trim() || 'Computed',
			formula: draft.formula,
		});
		this.host.onViewStateChange();
		this.render();
	}

	private async editDerivedColumn(column: Column): Promise<void> {
		const computed = column.computed;
		const derived = computed ? this.state.derived.find((entry) => entry.id === computed.id) : undefined;
		if (!derived) return;

		const draft = await formulaPrompt(this.host.app, {
			title: 'Edit derived column',
			name: derived.name,
			formula: derived.formula,
			cta: 'Save',
			columns: this.referenceableColumns(),
		});
		if (!draft) return;

		derived.name = draft.name.trim() || derived.name;
		derived.formula = draft.formula;
		this.host.onViewStateChange();
		this.render();
	}

	private removeDerivedColumn(column: Column): void {
		const computed = column.computed;
		if (!computed) return;
		// No confirmation: nothing in the file changes, and the only loss is a line
		// of formula the dialog would have shown either way.
		this.state.derived = this.state.derived.filter((entry) => entry.id !== computed.id);
		this.state.sort = remapSort(this.state.sort, afterDelete(column.index));
		delete this.state.filters[column.key];
		delete this.state.widths[column.key];
		delete this.state.types[column.key];
		delete this.state.summaries[column.key];
		if (this.state.pinned > column.index) this.state.pinned = column.index;
		this.host.onViewStateChange();
		this.render();
	}

	/** The names a formula can use: every named column, the derived ones included. */
	private referenceableColumns(): string[] {
		const names: string[] = [];
		for (const column of this.model.columns) {
			const name = column.name.trim();
			if (name && !names.includes(name)) names.push(name);
		}
		return names;
	}

	private newDerivedId(): string {
		for (;;) {
			const id = Math.random().toString(36).slice(2, 10);
			if (!this.state.derived.some((entry) => entry.id === id)) return id;
		}
	}

	private async renameColumn(column: Column): Promise<void> {
		const doc = this.doc;
		if (!doc) return;
		const name = await prompt(this.host.app, {
			title: 'Rename column',
			label: 'Header',
			value: column.name,
			cta: 'Rename',
		});
		if (name === null || !renameColumn(doc, column.index, name)) return;
		this.host.onDocumentChange();
		this.render();
	}

	private async deleteColumn(column: Column): Promise<void> {
		const doc = this.doc;
		if (!doc) return;

		if (this.host.settings.confirmDestructive) {
			const label = column.name || `Column ${column.index + 1}`;
			const ok = await confirm(this.host.app, {
				title: 'Delete column',
				message: `“${label}” and its value in every one of the ${doc.rows.length} rows will be removed. Cmd/Ctrl+Z undoes it.`,
				cta: 'Delete',
				destructive: true,
			});
			if (!ok) return;
		}

		if (!deleteColumn(doc, column.index)) return;
		if (this.state.pinned > column.index) this.state.pinned--;
		// The deleted column drops out of the sort; the ones after it keep their
		// place in the chain at their new index.
		this.state.sort = remapSort(this.state.sort, afterDelete(column.index));
		this.active = null;
		this.host.onDocumentChange();
		this.host.onViewStateChange();
		this.render();
	}

	private async deleteRows(rows: number[]): Promise<void> {
		const doc = this.doc;
		if (!doc) return;

		if (this.host.settings.confirmDestructive) {
			const ok = await confirm(this.host.app, {
				title: rows.length > 1 ? `Delete ${rows.length} rows` : 'Delete row',
				message:
					rows.length > 1
						? `${rows.length} rows will be removed. Cmd/Ctrl+Z undoes it.`
						: 'The row will be removed. Cmd/Ctrl+Z undoes it.',
				cta: 'Delete',
				destructive: true,
			});
			if (!ok) return;
		}

		if (!deleteRows(doc, rows)) return;
		this.selection.clear();
		this.active = null;
		this.anchor = null;
		this.host.onDocumentChange();
		this.render();
	}

	/** What an empty file gets instead of a table with nothing in it. */
	private async startTable(): Promise<void> {
		const doc = this.doc;
		if (this.host.readOnly || !doc) return;

		const header = await prompt(this.host.app, {
			title: 'Start a table',
			label: 'Column names, separated by commas',
			value: 'name, value',
			cta: 'Create',
		});
		if (header === null) return;

		const names = header.split(',').map((name) => name.trim());
		insertRow(doc, 0, emptyRow(doc, names.length));
		names.forEach((name, index) => setCell(doc, 0, index, name));
		insertRow(doc, 1, emptyRow(doc, names.length));

		this.host.onDocumentChange();
		this.render();
	}
}

function asElement(target: EventTarget | null): HTMLElement | null {
	return target instanceof HTMLElement ? target : null;
}

/** Something the user is typing into, whose keystrokes are not the grid's business. */
function isTextInput(target: EventTarget | null): boolean {
	const el = asElement(target);
	if (!el) return false;
	return el.instanceOf(HTMLInputElement) || el.instanceOf(HTMLTextAreaElement) || el.isContentEditable;
}

function clamp(value: number, min: number, max: number): number {
	return Math.max(min, Math.min(max, value));
}

function capitalise(value: string): string {
	return value.charAt(0).toUpperCase() + value.slice(1);
}

function describeDelimiter(delimiter: string): string {
	switch (delimiter) {
		case ',':
			return 'comma separated';
		case ';':
			return 'semicolon separated';
		case '\t':
			return 'tab separated';
		case '|':
			return 'pipe separated';
		default:
			return `separated by “${delimiter}”`;
	}
}
