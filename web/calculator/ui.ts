import { analyze, asFraction, formatNumber, type Analysis, type RowResult } from './engine/analyze';
import { display } from './engine/evaluate';
import { OPERATOR_NAMES } from './engine/parse';
import { GraphCanvas } from './graph';
import { Keypad, type KeyAction } from './keypad';
import { COLORS, type CalcDoc, type ExprItem, type Item, type LineStyle, type SliderSpec, type TableItem } from './types';

const h = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', parent?: HTMLElement): HTMLElementTagNameMap[K] => {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  parent?.appendChild(el);
  return el;
};
const uid = () => Math.random().toString(36).slice(2, 10);

interface FieldOpts {
  latex: string;
  onEdit: (latex: string) => void;
  onEnter?: () => void;
  onUp?: () => void;
  onDown?: () => void;
  onDeleteEmpty?: () => void;
  /** Arrow key at the left (-1) or right (1) edge of the field. */
  onMoveOut?: (dir: number) => void;
  onFocus?: () => void;
}

interface ExprView {
  kind: 'expr';
  el: HTMLElement;
  idx: HTMLElement;
  swatch: HTMLElement;
  field: MQ.MathField;
  extra: HTMLElement;
  slider?: { el: HTMLElement; input: HTMLInputElement; min: HTMLElement; max: HTMLElement; play: HTMLElement; dragging: boolean; playing: number };
  domain?: { el: HTMLElement; min: MQ.MathField; max: MQ.MathField; label: HTMLElement };
  fraction: boolean;
}
interface TableView {
  kind: 'table';
  el: HTMLElement;
  idx: HTMLElement;
  headers: MQ.MathField[];
  cells: MQ.MathField[][];
  grid: HTMLElement;
  error: HTMLElement;
}
type View = ExprView | TableView;

const DEFAULT_SLIDER: SliderSpec = { min: -10, max: 10, step: 0.1 };

/**
 * The calculator page: expression list (MathQuill fields, sliders, tables, results), the graph,
 * and the keypad. The document is the single source of truth; every change re-analyzes it.
 */
export class Calculator {
  private MQ = MathQuill.getInterface(2);
  private views = new Map<string, View>();
  private listEl: HTMLElement;
  private panel: HTMLElement;
  private keypad: Keypad;
  private graph: GraphCanvas;
  private active: MQ.MathField | null = null;
  private fieldOpts = new WeakMap<MQ.MathField, FieldOpts>();
  private activeItem: string | null = null;
  private analysis: Analysis = { rows: {}, graphs: [] };
  private pending = 0;
  private history: string[] = [];
  private future: string[] = [];
  private snapshot: string;
  private burst = 0;
  private postTimer = 0;
  private undoBtn!: HTMLButtonElement;
  private redoBtn!: HTMLButtonElement;
  private menu: HTMLElement | null = null;

  constructor(
    root: HTMLElement,
    public doc: CalcDoc,
    private post: (doc: CalcDoc) => void,
  ) {
    this.snapshot = JSON.stringify(doc);
    const graphWrap = h('div', 'graph-wrap', root);
    const canvas = h('canvas', 'graph', graphWrap);
    this.graph = new GraphCanvas(canvas, {
      onSelect: (id) => this.highlight(id),
      onView: (v) => {
        this.doc.view = v;
        this.schedulePost();
      },
      onTapEmpty: () => this.hideKeypad(),
    });
    if (doc.view) this.graph.view = { ...doc.view };
    this.graph.showGrid = doc.grid;
    this.graph.showNumbers = doc.axisNumbers;
    this.buildGraphControls(graphWrap);

    this.panel = h('div', 'panel', root);
    this.buildToolbar(this.panel);
    this.listEl = h('div', 'list', this.panel);
    this.keypad = new Keypad((a) => this.key(a));
    root.appendChild(this.keypad.el);

    this.ensureTrailing();
    this.renderList();
    this.refresh();
  }

  setDark(dark: boolean) {
    document.body.classList.toggle('dark', dark);
    this.graph.setDark(dark);
  }

  // ------------------------------------------------------------ chrome

  private buildGraphControls(wrap: HTMLElement) {
    const ctl = h('div', 'graph-ctl', wrap);
    const btn = (svg: string, label: string, f: () => void) => {
      const b = h('button', 'gbtn', ctl);
      b.innerHTML = svg;
      b.setAttribute('aria-label', label);
      b.addEventListener('click', f);
      return b;
    };
    const icon = (d: string) => `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
    btn(icon('<path d="M14.7 6.3a4 4 0 0 0-5.4 5.2L4 16.8V20h3.2l5.3-5.3a4 4 0 0 0 5.2-5.4l-2.6 2.6-2.4-.6-.6-2.4z"/>'), 'Graph settings', () => this.toggleSettings(wrap));
    btn(icon('<path d="M12 5v14M5 12h14"/>'), 'Zoom in', () => this.graph.zoom(1 / 1.6));
    btn(icon('<path d="M5 12h14"/>'), 'Zoom out', () => this.graph.zoom(1.6));
    btn(icon('<path d="M3 11l9-7 9 7"/><path d="M5 10v10h14V10"/>'), 'Default view', () => this.graph.home());
  }

  private toggleSettings(wrap: HTMLElement) {
    const open = wrap.querySelector('.settings');
    if (open) return open.remove();
    const s = h('div', 'settings', wrap);
    const seg = h('div', 'seg', s);
    for (const [deg, label] of [[false, 'Radians'], [true, 'Degrees']] as const) {
      const b = h('button', this.doc.degrees === deg ? 'on' : '', seg);
      b.textContent = label;
      b.addEventListener('click', () => {
        this.doc.degrees = deg;
        seg.querySelectorAll('button').forEach((x, i) => x.classList.toggle('on', (i === 1) === deg));
        this.changed();
      });
    }
    const toggle = (label: string, get: () => boolean, set: (v: boolean) => void) => {
      const row = h('label', 'check', s);
      const cb = h('input', '', row);
      cb.type = 'checkbox';
      cb.checked = get();
      row.appendChild(document.createTextNode(label));
      cb.addEventListener('change', () => set(cb.checked));
    };
    toggle('Grid', () => this.doc.grid, (v) => {
      this.doc.grid = this.graph.showGrid = v;
      this.graph.redraw();
      this.schedulePost();
    });
    toggle('Axis numbers', () => this.doc.axisNumbers, (v) => {
      this.doc.axisNumbers = this.graph.showNumbers = v;
      this.graph.redraw();
      this.schedulePost();
    });
  }

  private buildToolbar(panel: HTMLElement) {
    const bar = h('div', 'toolbar', panel);
    const add = h('button', 'tbtn add', bar);
    add.innerHTML = '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>';
    add.setAttribute('aria-label', 'Add item');
    add.addEventListener('click', () => this.toggleAddMenu(bar));
    this.undoBtn = h('button', 'tbtn', bar);
    this.undoBtn.innerHTML = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 14L4 9l5-5"/><path d="M4 9h10a6 6 0 0 1 0 12h-3"/></svg>';
    this.undoBtn.setAttribute('aria-label', 'Undo');
    this.undoBtn.addEventListener('click', () => this.undo());
    this.redoBtn = h('button', 'tbtn', bar);
    this.redoBtn.innerHTML = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 14l5-5-5-5"/><path d="M20 9H10a6 6 0 0 0 0 12h3"/></svg>';
    this.redoBtn.setAttribute('aria-label', 'Redo');
    this.redoBtn.addEventListener('click', () => this.redo());
    h('div', 'grow', bar);
    const collapse = h('button', 'tbtn', bar);
    collapse.setAttribute('aria-label', 'Collapse list');
    const chevron = (up: boolean) =>
      `<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="${up ? 'M6 15l6-6 6 6' : 'M6 9l6 6 6-6'}"/></svg>`;
    collapse.innerHTML = chevron(false);
    collapse.addEventListener('click', () => {
      const c = this.panel.classList.toggle('collapsed');
      collapse.innerHTML = chevron(c);
      if (c) this.hideKeypad();
    });
    this.updateUndo();
  }

  private toggleAddMenu(bar: HTMLElement) {
    if (this.menu) {
      this.menu.remove();
      this.menu = null;
      return;
    }
    const m = h('div', 'menu', bar);
    this.menu = m;
    const item = (label: string, f: () => void) => {
      const b = h('button', '', m);
      b.textContent = label;
      b.addEventListener('click', () => {
        m.remove();
        this.menu = null;
        f();
      });
    };
    item('Expression', () => this.insertAfter(this.lastNonEmpty(), { latex: '' }, true));
    item('Table', () => this.addTable());
    item('Clear all', () => {
      this.beginChange(true);
      this.doc.items = [];
      this.ensureTrailing();
      this.renderList();
      this.changed();
    });
  }

  // ------------------------------------------------------------ document changes

  private nextColor(): string {
    const used = this.doc.items.filter((i) => i.type === 'table' || i.latex.trim()).length;
    return COLORS[used % COLORS.length];
  }

  private newExpr(latex = ''): ExprItem {
    return { type: 'expr', id: uid(), latex, color: this.nextColor(), hidden: false, lineStyle: 'solid' };
  }

  /** The document always ends with an empty expression row to type into. */
  private ensureTrailing(): boolean {
    const last = this.doc.items[this.doc.items.length - 1];
    if (last && last.type === 'expr' && !last.latex.trim()) return false;
    this.doc.items.push(this.newExpr());
    return true;
  }

  private lastNonEmpty(): string | null {
    for (let i = this.doc.items.length - 1; i >= 0; i--) {
      const it = this.doc.items[i];
      if (it.type === 'table' || it.latex.trim()) return it.id;
    }
    return null;
  }

  /**
   * Records an undo point at the start of a burst of edits (typing counts as one edit).
   * `own` starts a new step even mid-burst (adding or removing rows, styling).
   */
  private beginChange(own = false) {
    if (own && this.burst) this.settle();
    if (!this.burst) {
      this.history.push(this.snapshot);
      if (this.history.length > 100) this.history.shift();
      this.future = [];
    }
    clearTimeout(this.burst);
    this.burst = window.setTimeout(() => this.settle(), 700);
  }

  private settle() {
    clearTimeout(this.burst);
    this.burst = 0;
    this.snapshot = JSON.stringify(this.doc);
    this.updateUndo();
  }

  private changed() {
    this.refresh();
    this.schedulePost();
    this.updateUndo();
  }

  private schedulePost() {
    clearTimeout(this.postTimer);
    this.postTimer = window.setTimeout(() => this.post(this.doc), 250);
  }

  private updateUndo() {
    if (!this.undoBtn) return;
    this.undoBtn.disabled = !this.history.length;
    this.redoBtn.disabled = !this.future.length;
  }

  private undo() {
    if (this.burst) this.settle();
    const prev = this.history.pop();
    if (!prev) return;
    this.future.push(JSON.stringify(this.doc));
    this.restore(prev);
  }

  private redo() {
    if (this.burst) this.settle();
    const next = this.future.pop();
    if (!next) return;
    this.history.push(JSON.stringify(this.doc));
    this.restore(next);
  }

  private restore(json: string) {
    const view = this.doc.view;
    this.doc = { ...JSON.parse(json), view };
    this.snapshot = JSON.stringify(this.doc);
    this.ensureTrailing();
    this.renderList();
    this.changed();
  }

  private item(id: string): Item | undefined {
    return this.doc.items.find((i) => i.id === id);
  }

  private insertAfter(afterId: string | null, init: Partial<ExprItem>, focus: boolean): ExprItem {
    this.beginChange(true);
    const it = { ...this.newExpr(), ...init };
    const i = afterId ? this.doc.items.findIndex((x) => x.id === afterId) : -1;
    this.doc.items.splice(i + 1, 0, it);
    const before = this.doc.items[i + 2];
    this.mountRow(it, before ? this.views.get(before.id)?.el ?? null : null);
    this.ensureTrailingMounted();
    this.renumber();
    this.changed();
    if (focus) this.focusItem(it.id);
    return it;
  }

  private remove(id: string, focusPrev: boolean) {
    const i = this.doc.items.findIndex((x) => x.id === id);
    if (i < 0) return;
    this.beginChange(true);
    this.doc.items.splice(i, 1);
    const v = this.views.get(id);
    if (v?.kind === 'expr' && v.slider?.playing) cancelAnimationFrame(v.slider.playing);
    v?.el.remove();
    this.views.delete(id);
    this.ensureTrailingMounted();
    this.renumber();
    this.changed();
    if (focusPrev) {
      const prev = this.doc.items[Math.max(0, i - 1)];
      if (prev) this.focusItem(prev.id);
    } else if (this.activeItem === id) {
      this.active = null;
      this.activeItem = null;
    }
  }

  private ensureTrailingMounted() {
    if (this.ensureTrailing()) this.mountRow(this.doc.items[this.doc.items.length - 1], null);
  }

  private addTable() {
    this.beginChange(true);
    const color = this.nextColor();
    const t: TableItem = {
      type: 'table',
      id: uid(),
      columns: [
        { latex: 'x_1', values: [''], color, hidden: false },
        { latex: 'y_1', values: [''], color, hidden: false },
      ],
    };
    // Number the lists after any existing table: x_2, y_2, …
    const n = this.doc.items.filter((i) => i.type === 'table').length + 1;
    t.columns[0].latex = `x_${n}`;
    t.columns[1].latex = `y_${n}`;
    const last = this.doc.items[this.doc.items.length - 1];
    const at = last && last.type === 'expr' && !last.latex.trim() ? this.doc.items.length - 1 : this.doc.items.length;
    this.doc.items.splice(at, 0, t);
    this.renderList();
    this.changed();
    const v = this.views.get(t.id);
    if (v?.kind === 'table') this.focusField(v.cells[0][0], t.id);
  }

  // ------------------------------------------------------------ rendering

  private renderList() {
    for (const v of this.views.values()) if (v.kind === 'expr' && v.slider?.playing) cancelAnimationFrame(v.slider.playing);
    this.views.clear();
    this.listEl.innerHTML = '';
    this.active = null;
    this.activeItem = null;
    for (const it of this.doc.items) this.mountRow(it, null);
    this.renumber();
  }

  private renumber() {
    let n = 1;
    for (const it of this.doc.items) {
      const v = this.views.get(it.id);
      if (v) v.idx.textContent = String(n++);
    }
  }

  private mountRow(it: Item, before: HTMLElement | null) {
    const v = it.type === 'expr' ? this.buildExpr(it) : this.buildTable(it);
    this.views.set(it.id, v);
    this.listEl.insertBefore(v.el, before);
  }

  private field(el: HTMLElement, o: FieldOpts): MQ.MathField {
    const mf = this.MQ.MathField(el, {
      spaceBehavesLikeTab: false,
      leftRightIntoCmdGoes: 'up',
      restrictMismatchedBrackets: true,
      sumStartsWithNEquals: true,
      supSubsRequireOperand: true,
      charsThatBreakOutOfSupSub: '+-=<>',
      autoSubscriptNumerals: true,
      autoCommands: 'pi theta sqrt nthroot',
      autoOperatorNames: OPERATOR_NAMES.join(' '),
      substituteTextarea: () => {
        const t = document.createElement('textarea');
        // No system keyboard: the keypad types into the field.
        t.setAttribute('inputmode', 'none');
        t.setAttribute('autocapitalize', 'off');
        t.setAttribute('autocomplete', 'off');
        t.setAttribute('autocorrect', 'off');
        t.setAttribute('spellcheck', 'false');
        return t;
      },
      handlers: {
        edit: (f) => o.onEdit(f.latex()),
        enter: () => o.onEnter?.(),
        upOutOf: () => o.onUp?.(),
        downOutOf: () => o.onDown?.(),
        moveOutOf: (dir) => o.onMoveOut?.(dir),
        deleteOutOf: (dir) => {
          if (dir < 0 && !mf.latex().trim()) o.onDeleteEmpty?.();
        },
      },
    });
    mf.latex(o.latex);
    el.addEventListener('focusin', () => {
      this.active = mf;
      this.showKeypad();
      o.onFocus?.();
    });
    this.fieldOpts.set(mf, o);
    return mf;
  }

  private gutter(row: HTMLElement): { idx: HTMLElement; swatch: HTMLElement } {
    const g = h('div', 'gutter', row);
    const idx = h('div', 'idx', g);
    const swatch = h('button', 'swatch', g);
    return { idx, swatch };
  }

  private buildExpr(it: ExprItem): ExprView {
    const el = h('div', 'row');
    el.dataset.id = it.id;
    const { idx, swatch } = this.gutter(el);
    const main = h('div', 'main', el);
    const fieldEl = h('span', 'mq', main);
    const extra = h('div', 'extra', main);
    const del = h('button', 'del', el);
    del.innerHTML = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>';
    del.setAttribute('aria-label', 'Delete');
    del.addEventListener('click', () => this.remove(it.id, false));

    const view: ExprView = { kind: 'expr', el, idx, swatch, extra, fraction: false, field: null as unknown as MQ.MathField };
    view.field = this.field(fieldEl, {
      latex: it.latex,
      onEdit: (latex) => {
        const cur = this.item(it.id) as ExprItem | undefined;
        if (!cur || cur.latex === latex) return;
        this.beginChange();
        cur.latex = latex;
        if (latex.trim()) this.ensureTrailingMounted();
        this.renumber();
        this.changed();
      },
      onEnter: () => this.insertAfter(it.id, { latex: '' }, true),
      onUp: () => this.focusNeighbor(it.id, -1),
      onDown: () => this.focusNeighbor(it.id, 1),
      onDeleteEmpty: () => {
        const i = this.doc.items.findIndex((x) => x.id === it.id);
        if (i > 0) this.remove(it.id, true);
      },
      onFocus: () => this.setActiveItem(it.id),
    });
    this.bindSwatch(swatch, () => this.item(it.id) as ExprItem | undefined, (patch) => {
      const cur = this.item(it.id) as ExprItem | undefined;
      if (!cur) return;
      this.beginChange(true);
      Object.assign(cur, patch);
      this.styleSwatch(swatch, cur.color, cur.hidden, cur.lineStyle);
      this.changed();
    });
    this.styleSwatch(swatch, it.color, it.hidden, it.lineStyle);
    el.addEventListener('pointerdown', (e) => {
      if ((e.target as HTMLElement).closest('.main') && !(e.target as HTMLElement).closest('.mq, .extra button, .extra input, .extra .mq-small')) {
        this.focusItem(it.id);
      }
    });
    return view;
  }

  private styleSwatch(s: HTMLElement, color: string, hidden: boolean, style: LineStyle) {
    s.style.setProperty('--c', color);
    s.classList.toggle('off', hidden);
    s.dataset.style = style;
  }

  /** Tap: show/hide the graph. Long press: color and line style. */
  private bindSwatch(s: HTMLElement, get: () => { color: string; hidden: boolean; lineStyle?: LineStyle } | undefined, set: (p: Partial<ExprItem>) => void) {
    let timer = 0;
    let long = false;
    s.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      long = false;
      timer = window.setTimeout(() => {
        long = true;
        this.openStyleMenu(s, get, set);
      }, 450);
    });
    s.addEventListener('pointerup', () => {
      clearTimeout(timer);
      const cur = get();
      if (!long && cur) set({ hidden: !cur.hidden });
    });
    s.addEventListener('pointercancel', () => clearTimeout(timer));
    s.addEventListener('pointerleave', () => clearTimeout(timer));
  }

  private openStyleMenu(anchor: HTMLElement, get: () => { color: string; hidden: boolean; lineStyle?: LineStyle } | undefined, set: (p: Partial<ExprItem>) => void) {
    document.querySelector('.style-menu')?.remove();
    const m = h('div', 'style-menu', document.body);
    const r = anchor.getBoundingClientRect();
    m.style.left = `${Math.max(8, r.left)}px`;
    m.style.top = `${r.bottom + 6}px`;
    const colors = h('div', 'colors', m);
    for (const c of COLORS) {
      const b = h('button', 'color', colors);
      b.style.setProperty('--c', c);
      if (get()?.color === c) b.classList.add('on');
      b.addEventListener('click', () => {
        set({ color: c, hidden: false });
        m.remove();
      });
    }
    if (get()?.lineStyle) {
      const styles = h('div', 'styles', m);
      for (const st of ['solid', 'dashed', 'dotted'] as LineStyle[]) {
        const b = h('button', 'lstyle', styles);
        b.innerHTML = `<svg width="40" height="10"><line x1="4" y1="5" x2="36" y2="5" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-dasharray="${st === 'dashed' ? '8 5' : st === 'dotted' ? '0.5 5' : ''}"/></svg>`;
        if (get()?.lineStyle === st) b.classList.add('on');
        b.addEventListener('click', () => {
          set({ lineStyle: st });
          m.remove();
        });
      }
    }
    // Close when tapping elsewhere.
    setTimeout(() => {
      const close = (e: Event) => {
        if (!m.contains(e.target as Node)) {
          m.remove();
          document.removeEventListener('pointerdown', close, true);
        }
      };
      document.addEventListener('pointerdown', close, true);
    }, 0);
  }

  private buildTable(it: TableItem): TableView {
    const el = h('div', 'row table');
    el.dataset.id = it.id;
    const g = h('div', 'gutter', el);
    const idx = h('div', 'idx', g);
    const icon = h('div', 'table-icon', g);
    icon.innerHTML = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 10h18M12 4v16"/></svg>';
    const main = h('div', 'main', el);
    const scroller = h('div', 'tscroll', main);
    const grid = h('div', 'tgrid', scroller);
    const error = h('div', 'err', main);
    const actions = h('div', 'tactions', main);
    const addCol = h('button', 'chip', actions);
    addCol.textContent = '+ column';
    const del = h('button', 'del', el);
    del.innerHTML = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>';
    del.setAttribute('aria-label', 'Delete table');
    del.addEventListener('click', () => this.remove(it.id, false));

    const view: TableView = { kind: 'table', el, idx, headers: [], cells: [], grid, error };
    const build = () => {
      const t = this.item(it.id) as TableItem | undefined;
      if (!t) return;
      grid.innerHTML = '';
      grid.style.gridTemplateColumns = `repeat(${t.columns.length}, minmax(76px, 1fr))`;
      view.headers = [];
      view.cells = [];
      const rows = Math.max(...t.columns.map((c) => c.values.length));
      t.columns.forEach((col, k) => {
        const th = h('div', 'th', grid);
        if (k > 0) {
          const sw = h('button', 'swatch small', th);
          this.styleSwatch(sw, col.color, col.hidden, 'solid');
          this.bindSwatch(sw, () => (this.item(it.id) as TableItem | undefined)?.columns[k], (p) => {
            const c = (this.item(it.id) as TableItem | undefined)?.columns[k];
            if (!c) return;
            this.beginChange(true);
            if (p.color) c.color = p.color;
            if (p.hidden !== undefined) c.hidden = p.hidden;
            this.styleSwatch(sw, c.color, c.hidden, 'solid');
            this.changed();
          });
        }
        const span = h('span', 'mq', th);
        view.headers.push(
          this.field(span, {
            latex: col.latex,
            onEdit: (latex) => {
              const c = (this.item(it.id) as TableItem | undefined)?.columns[k];
              if (!c || c.latex === latex) return;
              this.beginChange();
              c.latex = latex;
              this.changed();
            },
            onDown: () => view.cells[0]?.[k] && this.focusField(view.cells[0][k], it.id),
            onEnter: () => view.cells[0]?.[k] && this.focusField(view.cells[0][k], it.id),
            onFocus: () => this.setActiveItem(it.id),
          }),
        );
      });
      for (let r = 0; r < rows; r++) this.tableRow(view, it.id, r);
    };
    addCol.addEventListener('click', () => {
      const t = this.item(it.id) as TableItem | undefined;
      if (!t) return;
      this.beginChange(true);
      const n = t.columns.length;
      const sub = /_\{?(\w+)\}?$/.exec(t.columns[0].latex)?.[1] ?? '1';
      const used = new Set(this.doc.items.flatMap((i) => (i.type === 'table' ? i.columns.map((c) => c.latex) : [])));
      let name = '';
      for (const base of ['y', 'z', 'w', 'v', 'u']) {
        for (let k = Number(sub) || 1; k < 50 && !name; k++) if (!used.has(`${base}_${k}`)) name = `${base}_${k}`;
        if (name) break;
      }
      t.columns.push({ latex: name, values: t.columns[0].values.map(() => ''), color: COLORS[(COLORS.indexOf(t.columns[n - 1].color) + 1) % COLORS.length], hidden: false });
      build();
      this.changed();
    });
    build();
    return view;
  }

  private tableRow(view: TableView, id: string, r: number) {
    const t = this.item(id) as TableItem | undefined;
    if (!t) return;
    const row: MQ.MathField[] = [];
    view.cells[r] = row;
    t.columns.forEach((col, k) => {
      const td = h('div', 'td', view.grid);
      const span = h('span', 'mq', td);
      row.push(
        this.field(span, {
          latex: col.values[r] ?? '',
          onEdit: (latex) => {
            const tt = this.item(id) as TableItem | undefined;
            const c = tt?.columns[k];
            if (!tt || !c || td.classList.contains('computed') || c.values[r] === latex) return;
            this.beginChange();
            while (c.values.length <= r) c.values.push('');
            c.values[r] = latex;
            // Typing in the last row adds a new empty row below.
            const rows = Math.max(...tt.columns.map((x) => x.values.length));
            if (r === rows - 1 && latex.trim()) {
              tt.columns.forEach((x) => x.values.push(''));
              this.tableRow(view, id, rows);
            }
            this.changed();
          },
          onEnter: () => this.focusCell(view, id, r + 1, k),
          onDown: () => this.focusCell(view, id, r + 1, k),
          onMoveOut: (dir) => {
            const nk = k + dir;
            if (nk >= 0 && view.cells[r]?.[nk]) this.focusField(view.cells[r][nk], id);
          },
          onUp: () => (r === 0 ? this.focusField(view.headers[k], id) : this.focusCell(view, id, r - 1, k)),
          onFocus: () => this.setActiveItem(id),
        }),
      );
    });
  }

  private focusCell(view: TableView, id: string, r: number, k: number) {
    const t = this.item(id) as TableItem | undefined;
    if (!t) return;
    if (!view.cells[r]) {
      t.columns.forEach((c) => c.values.push(''));
      this.tableRow(view, id, r);
    }
    this.focusField(view.cells[r][k], id);
  }

  // ------------------------------------------------------------ focus & keypad

  private setActiveItem(id: string) {
    this.activeItem = id;
    for (const [k, v] of this.views) v.el.classList.toggle('selected', k === id);
    this.graph.select(id);
  }

  /** Graph tap on a curve selects its row without opening the keypad. */
  private highlight(id: string | null) {
    this.activeItem = id;
    for (const [k, v] of this.views) v.el.classList.toggle('selected', k === id);
    if (id) this.views.get(id)?.el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }

  private focusField(mf: MQ.MathField, id: string) {
    this.active = mf;
    mf.focus();
    this.setActiveItem(id);
    this.showKeypad();
    mf.el().scrollIntoView({ block: 'nearest' });
  }

  private focusItem(id: string) {
    const v = this.views.get(id);
    if (v?.kind === 'expr') {
      this.focusField(v.field, id);
      v.field.moveToRightEnd();
    } else if (v?.kind === 'table') this.focusField(v.headers[0], id);
  }

  private focusNeighbor(id: string, dir: number) {
    const i = this.doc.items.findIndex((x) => x.id === id);
    const n = this.doc.items[i + dir];
    if (n) this.focusItem(n.id);
  }

  private showKeypad() {
    if (this.panel.classList.contains('collapsed')) return;
    document.body.classList.add('kp-open');
  }

  private hideKeypad() {
    document.body.classList.remove('kp-open');
    this.active?.blur();
    this.active = null;
  }

  private key(a: KeyAction) {
    if ('special' in a) {
      if (a.special === 'hide') return this.hideKeypad();
      if (!this.active) return;
      if (a.special === 'enter') {
        // Same as pressing return in the field.
        this.fieldOpts.get(this.active)?.onEnter?.();
        return;
      }
      // Backspace in an empty row removes the row (the field's deleteOutOf handler).
      if (a.special === 'backspace') this.active.keystroke('Backspace');
      return;
    }
    const f = this.active;
    if (!f) return;
    f.focus();
    if ('write' in a) {
      f.write(a.write);
      // Leave the cursor inside an empty slot (log_{}, e^{}) so the next key fills it.
      if (a.write.endsWith('{}')) f.keystroke('Left');
    } else if ('cmd' in a) f.cmd(a.cmd);
    else if ('type' in a) f.typedText(a.type);
    else if ('key' in a) f.keystroke(a.key);
  }

  // ------------------------------------------------------------ results

  private refresh() {
    if (this.pending) return;
    this.pending = requestAnimationFrame(() => {
      this.pending = 0;
      this.analysis = analyze(this.doc);
      this.graph.setGraphs(this.analysis.graphs);
      for (const it of this.doc.items) {
        const v = this.views.get(it.id);
        const r = this.analysis.rows[it.id] ?? {};
        if (v?.kind === 'expr' && it.type === 'expr') this.showResult(it, v, r);
        if (v?.kind === 'table' && it.type === 'table') this.showTable(it, v, r);
      }
    });
  }

  private showTable(it: TableItem, v: TableView, r: RowResult) {
    v.error.textContent = r.error ?? '';
    v.error.style.display = r.error ? '' : 'none';
    it.columns.forEach((_, k) => {
      const comp = r.computed?.[k];
      v.cells.forEach((row, i) => {
        const cell = row[k];
        if (!cell) return;
        const td = cell.el().parentElement!;
        td.classList.toggle('computed', !!comp);
        if (comp) cell.latex(comp[i] ?? '');
      });
    });
  }

  private showResult(it: ExprItem, v: ExprView, r: RowResult) {
    const extra = v.extra;
    const graphable = !!it.latex.trim() && r.value === undefined && !r.slider && r.text === undefined && !r.regression && !(r.error && !r.missing?.length);
    v.swatch.style.visibility = graphable || r.regression ? 'visible' : 'hidden';

    // Rebuild the static parts; the slider and domain fields persist between updates.
    extra.querySelectorAll('.err, .value, .missing, .regression').forEach((e) => e.remove());

    if (r.error) {
      const e = h('div', 'err', extra);
      e.textContent = r.error;
    }
    if (r.missing?.length) {
      const m = h('div', 'missing', extra);
      h('span', 'muted', m).textContent = 'add slider:';
      const add = (names: string[], label: string) => {
        const b = h('button', 'chip', m);
        b.textContent = label;
        b.addEventListener('click', () => {
          let after = it.id;
          for (const n of names) after = this.insertAfter(after, { latex: `${toLatexName(n)}=1` }, false).id;
        });
      };
      for (const n of r.missing) add([n], display(n));
      if (r.missing.length > 1) add(r.missing, 'all');
    }
    if (r.value !== undefined || r.text !== undefined) {
      const box = h('div', 'value', extra);
      const frac = r.value !== undefined ? asFraction(r.value) : null;
      const out = h('span', 'mq-static', box);
      const show = () => {
        if (frac && v.fraction) this.MQ.StaticMath(out).latex(`=\\frac{${frac[0]}}{${frac[1]}}`.replace('\\frac{-', '-\\frac{'));
        else this.MQ.StaticMath(out).latex('=' + latexNumber(r.value !== undefined ? formatNumber(r.value) : r.text!));
      };
      show();
      if (frac) {
        const tg = h('button', 'frac-toggle', box);
        tg.innerHTML = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M8 4v6M5 20h6M15 14v6M5 12h14"/></svg>';
        tg.setAttribute('aria-label', 'Toggle fraction');
        tg.classList.toggle('on', v.fraction);
        tg.addEventListener('click', () => {
          v.fraction = !v.fraction;
          tg.classList.toggle('on', v.fraction);
          show();
        });
      }
    }
    if (r.regression) {
      const g = h('div', 'regression', extra);
      h('div', 'muted small', g).textContent = 'PARAMETERS';
      const ps = h('div', 'params', g);
      for (const [n, val] of r.regression.params) {
        const p = h('span', 'mq-static', ps);
        this.MQ.StaticMath(p).latex(`${toLatexName(n)}=${latexNumber(formatNumber(val))}`);
      }
      h('div', 'muted small', g).textContent = 'STATISTICS';
      const st = h('span', 'mq-static', g);
      this.MQ.StaticMath(st).latex(`R^2=${latexNumber(formatNumber(Math.round(r.regression.r2 * 1e6) / 1e6))}`);
    }

    // Slider
    if (r.slider) this.showSlider(it, v, r.slider);
    else if (v.slider) {
      if (v.slider.playing) cancelAnimationFrame(v.slider.playing);
      v.slider.el.remove();
      v.slider = undefined;
    }

    // Parametric / polar range
    if (r.domainVar) this.showDomain(it, v, r.domainVar);
    else if (v.domain) {
      v.domain.el.remove();
      v.domain = undefined;
    }
  }

  private showSlider(it: ExprItem, v: ExprView, s: { name: string; value: number }) {
    let spec = it.slider ?? DEFAULT_SLIDER;
    if (!it.slider && (s.value < spec.min || s.value > spec.max)) {
      const b = Math.max(10, Math.ceil(Math.abs(s.value) / 10) * 10);
      spec = { min: -b, max: b, step: b / 100 };
    }
    if (!v.slider) {
      const el = h('div', 'slider', v.extra);
      const play = h('button', 'play', el);
      play.setAttribute('aria-label', 'Play');
      const min = h('button', 'lim', el);
      const input = h('input', '', el);
      input.type = 'range';
      const max = h('button', 'lim', el);
      const sv = { el, input, min, max, play, dragging: false, playing: 0 };
      v.slider = sv;
      input.addEventListener('pointerdown', () => (sv.dragging = true));
      input.addEventListener('pointerup', () => (sv.dragging = false));
      input.addEventListener('input', () => this.setSliderValue(it.id, Number(input.value)));
      play.addEventListener('click', () => this.togglePlay(it.id));
      min.addEventListener('click', () => this.editLimits(it.id));
      max.addEventListener('click', () => this.editLimits(it.id));
    }
    const sv = v.slider;
    sv.input.min = String(spec.min);
    sv.input.max = String(spec.max);
    sv.input.step = spec.step > 0 ? String(spec.step) : 'any';
    if (!sv.dragging) sv.input.value = String(s.value);
    sv.min.textContent = formatNumber(spec.min).replace('-', '−');
    sv.max.textContent = formatNumber(spec.max).replace('-', '−');
    sv.input.style.setProperty('--c', it.color);
    sv.play.innerHTML = sv.playing
      ? '<svg width="14" height="14" viewBox="0 0 24 24"><rect x="5" y="4" width="5" height="16" rx="1" fill="currentColor"/><rect x="14" y="4" width="5" height="16" rx="1" fill="currentColor"/></svg>'
      : '<svg width="14" height="14" viewBox="0 0 24 24"><path d="M7 4l13 8-13 8z" fill="currentColor"/></svg>';
  }

  private sliderSpec(it: ExprItem): SliderSpec {
    return it.slider ?? { ...DEFAULT_SLIDER, ...(() => {
      const v = this.views.get(it.id);
      if (v?.kind !== 'expr' || !v.slider) return {};
      return { min: Number(v.slider.input.min), max: Number(v.slider.input.max), step: Number(v.slider.input.step) || 0 };
    })() };
  }

  private setSliderValue(id: string, value: number) {
    const it = this.item(id) as ExprItem | undefined;
    const v = this.views.get(id);
    if (!it || v?.kind !== 'expr') return;
    const spec = this.sliderSpec(it);
    const snapped = spec.step > 0 ? Math.round((value - spec.min) / spec.step) * spec.step + spec.min : value;
    const val = Number(snapped.toPrecision(10));
    const name = /^(.*?)=/.exec(it.latex)?.[1] ?? 'a';
    v.field.latex(`${name}=${latexNumber(formatNumber(val))}`);
  }

  private togglePlay(id: string) {
    const v = this.views.get(id);
    const it = this.item(id) as ExprItem | undefined;
    if (v?.kind !== 'expr' || !v.slider || !it) return;
    const sv = v.slider;
    if (sv.playing) {
      cancelAnimationFrame(sv.playing);
      sv.playing = 0;
      this.refresh();
      return;
    }
    let last = performance.now();
    const tick = (now: number) => {
      const cur = this.item(id) as ExprItem | undefined;
      if (!cur) return;
      const spec = this.sliderSpec(cur);
      const span = spec.max - spec.min;
      let val = Number(sv.input.value) + (span * (now - last)) / 5000;
      last = now;
      if (val > spec.max) val = spec.min;
      sv.input.value = String(val);
      this.setSliderValue(id, val);
      sv.playing = requestAnimationFrame(tick);
    };
    sv.playing = requestAnimationFrame(tick);
    this.refresh();
  }

  private editLimits(id: string) {
    const v = this.views.get(id);
    const it = this.item(id) as ExprItem | undefined;
    if (v?.kind !== 'expr' || !v.slider || !it) return;
    const existing = v.extra.querySelector('.limits');
    if (existing) return existing.remove();
    const spec = this.sliderSpec(it);
    const box = h('div', 'limits', v.extra);
    const name = /^(.*?)=/.exec(it.latex)?.[1] ?? 'a';
    const small = (latex: string, set: (n: number) => void) => {
      const span = h('span', 'mq mq-small', box);
      this.field(span, {
        latex,
        onEdit: (l) => {
          const n = Number(l.replace(/\\ /g, '').replace(/^-/, '-'));
          if (Number.isFinite(n)) {
            const cur = this.item(id) as ExprItem | undefined;
            if (!cur) return;
            this.beginChange();
            cur.slider = { ...this.sliderSpec(cur) };
            set(n);
            this.changed();
          }
        },
        onFocus: () => this.setActiveItem(id),
      });
    };
    small(latexNumber(formatNumber(spec.min)), (n) => ((this.item(id) as ExprItem).slider!.min = n));
    const mid = h('span', 'mq-static', box);
    this.MQ.StaticMath(mid).latex(`\\le ${name}\\le`);
    small(latexNumber(formatNumber(spec.max)), (n) => ((this.item(id) as ExprItem).slider!.max = n));
    h('span', 'muted', box).textContent = 'Step';
    small(spec.step ? latexNumber(formatNumber(spec.step)) : '', (n) => ((this.item(id) as ExprItem).slider!.step = n));
  }

  private showDomain(it: ExprItem, v: ExprView, dv: 't' | 'theta') {
    if (v.domain) return;
    const el = h('div', 'domain', v.extra);
    const mk = (latex: string, key: 'min' | 'max') => {
      const span = h('span', 'mq mq-small', el);
      return this.field(span, {
        latex,
        onEdit: (l) => {
          const cur = this.item(it.id) as ExprItem | undefined;
          if (!cur) return;
          this.beginChange();
          cur.domain = { min: cur.domain?.min ?? (dv === 't' ? '0' : '0'), max: cur.domain?.max ?? (dv === 't' ? '1' : '12\\pi'), [key]: l };
          this.changed();
        },
        onFocus: () => this.setActiveItem(it.id),
      });
    };
    const min = mk(it.domain?.min ?? '0', 'min');
    const label = h('span', 'mq-static', el);
    this.MQ.StaticMath(label).latex(`\\le ${dv === 't' ? 't' : '\\theta'}\\le`);
    const max = mk(it.domain?.max ?? (dv === 't' ? '1' : '12\\pi'), 'max');
    v.domain = { el, min, max, label };
  }
}

/** formatNumber output as LaTeX: 1.2×10^15 → 1.2\times10^{15}. */
function latexNumber(s: string): string {
  return s.replace(/×10\^(-?\d+)/, '\\times10^{$1}').replace(/∞/g, '\\infty ');
}

/** a_1 → a_{1}; theta → \theta. */
function toLatexName(name: string): string {
  const [base, sub] = name.split('_');
  const b = base.length > 1 ? `\\${base}` : base;
  return sub ? `${b}_{${sub}}` : b;
}

