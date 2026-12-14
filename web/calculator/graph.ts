import type { Graphable } from './engine/analyze';
import { formatNumber } from './engine/analyze';
import { pointsOfInterest, type Poi } from './engine/poi';
import type { GraphView } from './types';

type Pt2 = [number, number];
interface Theme {
  bg: string;
  minor: string;
  major: string;
  axis: string;
  label: string;
  poi: string;
  labelBg: string;
}
const LIGHT: Theme = { bg: '#ffffff', minor: '#f0f0f0', major: '#d6d6d6', axis: '#3a3a3a', label: '#3a3a3a', poi: '#7b7b7b', labelBg: 'rgba(255,255,255,0.92)' };
const DARK: Theme = { bg: '#121417', minor: '#1d2025', major: '#33373e', axis: '#d0d0d0', label: '#c8c8c8', poi: '#9a9a9a', labelBg: 'rgba(30,32,36,0.92)' };

/** A labelled point the user is looking at: a tapped POI, or the trace point while dragging. */
interface Marker {
  x: number;
  y: number;
  color: string | null;
}

/**
 * The graph paper: grid with axis numbers, every graphable, gray points of interest for the
 * selected expression, and touch handling (pan, pinch zoom, tap or drag along a curve to trace).
 */
export class GraphCanvas {
  private ctx: CanvasRenderingContext2D;
  private w = 0;
  private h = 0;
  private dpr = 1;
  view: GraphView = { cx: 0, cy: 0, scale: 0.05 };
  private graphs: Graphable[] = [];
  /** Screen polylines from the last draw, for hit testing. */
  private paths = new Map<Graphable, Pt2[][]>();
  private selected: string | null = null;
  private pois: Poi[] = [];
  private labels: Marker[] = [];
  private trace: Marker | null = null;
  private theme = LIGHT;
  private dark = false;
  private frame = 0;
  showGrid = true;
  showNumbers = true;

  constructor(
    private canvas: HTMLCanvasElement,
    private hooks: { onSelect: (itemId: string | null) => void; onView: (v: GraphView) => void; onTapEmpty: () => void },
  ) {
    this.ctx = canvas.getContext('2d')!;
    new ResizeObserver(() => this.resize()).observe(canvas);
    this.resize();
    this.bindGestures();
  }

  setDark(dark: boolean) {
    this.dark = dark;
    this.theme = dark ? DARK : LIGHT;
    this.redraw();
  }

  home() {
    this.view = { cx: 0, cy: 0, scale: 20 / Math.max(1, Math.min(this.w, this.h * 1.4)) };
    this.hooks.onView(this.view);
    this.update();
  }

  zoom(f: number) {
    this.view = { ...this.view, scale: this.view.scale * f };
    this.hooks.onView(this.view);
    this.update();
  }

  setGraphs(graphs: Graphable[]) {
    this.graphs = graphs;
    this.update();
  }

  select(itemId: string | null) {
    if (itemId === this.selected) return;
    this.selected = itemId;
    this.labels = [];
    this.trace = null;
    this.update();
  }

  /** Recompute points of interest, then draw. */
  update() {
    this.computePois();
    this.redraw();
  }

  redraw() {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.draw();
    });
  }

  // ------------------------------------------------------------ coordinates

  private X = (x: number) => this.w / 2 + (x - this.view.cx) / this.view.scale;
  private Y = (y: number) => this.h / 2 - (y - this.view.cy) / this.view.scale;
  private ux = (px: number) => this.view.cx + (px - this.w / 2) * this.view.scale;
  private uy = (py: number) => this.view.cy - (py - this.h / 2) * this.view.scale;
  private get xr() {
    return { min: this.ux(0), max: this.ux(this.w) };
  }
  private get yr() {
    return { min: this.uy(this.h), max: this.uy(0) };
  }

  private resize() {
    const r = this.canvas.getBoundingClientRect();
    if (!r.width || !r.height) return;
    const first = !this.w;
    this.w = r.width;
    this.h = r.height;
    this.dpr = window.devicePixelRatio || 1;
    this.canvas.width = Math.round(r.width * this.dpr);
    this.canvas.height = Math.round(r.height * this.dpr);
    if (first && this.view.scale === 0.05) this.view.scale = 20 / Math.max(1, Math.min(this.w, this.h * 1.4));
    this.update();
  }

  private computePois() {
    this.pois = [];
    if (!this.selected || !this.w) return;
    const sel = this.graphs.filter((g) => g.itemId === this.selected && (g.kind === 'fx' || g.kind === 'fy' || g.kind === 'implicit') && !g.dashed);
    for (const g of sel) {
      try {
        this.pois.push(...pointsOfInterest(g, this.graphs, this.xr, this.yr));
      } catch {
        /* a function that throws has no points of interest */
      }
    }
  }

  // ------------------------------------------------------------ drawing

  private draw() {
    const { ctx, w, h, theme } = this;
    if (!w) return;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.fillStyle = theme.bg;
    ctx.fillRect(0, 0, w, h);
    this.drawGrid();
    this.paths.clear();

    // Shading first, then curves, then points on top.
    for (const g of this.graphs) if (g.kind === 'shadeY' || g.kind === 'shadeX' || g.kind === 'region') this.drawShade(g);
    for (const g of this.graphs) if (g.kind !== 'points' && g.kind !== 'shadeY' && g.kind !== 'shadeX' && g.kind !== 'region') this.drawCurve(g);
    for (const g of this.graphs) if (g.kind === 'points') this.drawPoints(g);

    for (const p of this.pois) this.dot(this.X(p.x), this.Y(p.y), theme.poi, 4.5);
    for (const m of this.labels) this.drawMarker(m);
    if (this.trace) this.drawMarker(this.trace);
  }

  private color(c: string) {
    return this.dark && (c === '#000000' || c === '#000') ? '#e8e8e8' : c;
  }

  private drawGrid() {
    const { ctx, w, h, theme } = this;
    const { step, minor } = gridSteps(this.view.scale * 110);
    const xr = this.xr;
    const yr = this.yr;
    const lines = (s: number, color: string) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let x = Math.ceil(xr.min / s) * s; x <= xr.max; x += s) {
        const px = Math.round(this.X(x)) + 0.5;
        ctx.moveTo(px, 0);
        ctx.lineTo(px, h);
      }
      for (let y = Math.ceil(yr.min / s) * s; y <= yr.max; y += s) {
        const py = Math.round(this.Y(y)) + 0.5;
        ctx.moveTo(0, py);
        ctx.lineTo(w, py);
      }
      ctx.stroke();
    };
    if (this.showGrid) {
      lines(minor, theme.minor);
      lines(step, theme.major);
    }
    // Axes
    const ax = this.X(0);
    const ay = this.Y(0);
    ctx.strokeStyle = theme.axis;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    if (ax >= 0 && ax <= w) {
      ctx.moveTo(ax, 0);
      ctx.lineTo(ax, h);
    }
    if (ay >= 0 && ay <= h) {
      ctx.moveTo(0, ay);
      ctx.lineTo(w, ay);
    }
    ctx.stroke();

    if (!this.showNumbers) return;
    ctx.font = '500 12px -apple-system, system-ui, sans-serif';
    ctx.lineWidth = 3;
    ctx.strokeStyle = theme.bg;
    ctx.fillStyle = theme.label;
    const decimals = Math.max(0, -Math.floor(Math.log10(step) + 1e-9));
    const fmt = (v: number) => {
      if (Math.abs(v) < step / 2) return '0';
      if (Math.abs(v) >= 1e6 || Math.abs(step) < 1e-5) return formatNumber(Number(v.toPrecision(6)));
      return v.toFixed(decimals).replace('-', '−');
    };
    // x numbers under the axis (or along the nearest edge when the axis is off screen)
    const ly = Math.min(Math.max(ay + 4, 4), h - 16);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (let x = Math.ceil(xr.min / step) * step; x <= xr.max; x += step) {
      if (Math.abs(x) < step / 2) continue;
      const px = this.X(x);
      if (px < 12 || px > w - 12) continue;
      const t = fmt(x);
      ctx.strokeText(t, px, ly);
      ctx.fillText(t, px, ly);
    }
    const lx = Math.min(Math.max(ax - 6, 6 + 8 * 4), w - 6);
    ctx.textAlign = ax - 6 < 40 ? 'left' : 'right';
    const tx = ax - 6 < 40 ? Math.max(ax + 6, 4) : lx;
    ctx.textBaseline = 'middle';
    for (let y = Math.ceil(yr.min / step) * step; y <= yr.max; y += step) {
      if (Math.abs(y) < step / 2) continue;
      const py = this.Y(y);
      if (py < 10 || py > h - 10) continue;
      const t = fmt(y);
      ctx.strokeText(t, tx, py);
      ctx.fillText(t, tx, py);
    }
    if (ax >= 0 && ax <= w && ay >= 0 && ay <= h) {
      ctx.textAlign = 'right';
      ctx.textBaseline = 'top';
      ctx.strokeText('0', ax - 4, ay + 4);
      ctx.fillText('0', ax - 4, ay + 4);
    }
  }

  private stroke(g: Graphable, pieces: Pt2[][]) {
    const { ctx } = this;
    const sel = g.itemId === this.selected;
    ctx.strokeStyle = this.color(g.color);
    ctx.lineWidth = sel ? 3.5 : 2.5;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    const style = g.dashed ? 'dashed' : g.lineStyle;
    ctx.setLineDash(style === 'dashed' ? [10, 7] : style === 'dotted' ? [1, 6] : []);
    ctx.beginPath();
    for (const p of pieces) {
      if (p.length < 2) continue;
      ctx.moveTo(p[0][0], p[0][1]);
      for (let i = 1; i < p.length; i++) ctx.lineTo(p[i][0], p[i][1]);
    }
    ctx.stroke();
    ctx.setLineDash([]);
  }

  private drawCurve(g: Graphable) {
    let pieces: Pt2[][] = [];
    try {
      if (g.kind === 'fx') pieces = this.sampleFx(g.f);
      else if (g.kind === 'fy') pieces = this.sampleFy(g.f);
      else if (g.kind === 'polar') pieces = this.sampleParam((t) => { const r = g.r(t); return [r * Math.cos(t), r * Math.sin(t)]; }, g.min, g.max, 3000);
      else if (g.kind === 'param') pieces = this.sampleParam(g.p, g.min, g.max, 1500);
      else if (g.kind === 'implicit') pieces = this.contour(g.F);
    } catch {
      return;
    }
    this.paths.set(g, pieces);
    this.stroke(g, pieces);
  }

  /** y = f(x) in screen space, one sample per pixel, broken at holes and asymptotes. */
  private sampleFx(f: (x: number) => number): Pt2[][] {
    const out: Pt2[][] = [];
    let cur: Pt2[] = [];
    const H = this.h;
    let prev: Pt2 | null = null;
    const step = 1;
    for (let px = -step; px <= this.w + step; px += step) {
      const x = this.ux(px);
      const y = f(x);
      if (!Number.isFinite(y)) {
        if (cur.length > 1) out.push(cur);
        cur = [];
        prev = null;
        continue;
      }
      let py = this.Y(y);
      py = Math.max(-1e5, Math.min(1e5, py));
      if (prev && Math.abs(py - prev[1]) > H / 3) {
        // Steep: refine, and break if it is a jump (an asymptote or a step).
        const mid = f(this.ux(px - step / 2));
        const pm = this.Y(mid);
        const between = Number.isFinite(mid) && (pm - prev[1]) * (py - pm) >= 0;
        if (!between || Math.abs(py - prev[1]) > H * 3) {
          if (cur.length > 1) out.push(cur);
          cur = [];
        } else cur.push([px - step / 2, pm]);
      }
      cur.push([px, py]);
      prev = [px, py];
    }
    if (cur.length > 1) out.push(cur);
    return out;
  }

  private sampleFy(f: (y: number) => number): Pt2[][] {
    return this.sampleFxGeneric(f, this.h, this.uy, this.X, this.w).map((p) => p.map(([a, b]) => [b, a] as Pt2));
  }

  /** sampleFx with the axes swapped: walks screen rows, returns [py, px] pairs. */
  private sampleFxGeneric(f: (t: number) => number, len: number, toU: (p: number) => number, toS: (v: number) => number, other: number): Pt2[][] {
    const out: Pt2[][] = [];
    let cur: Pt2[] = [];
    let prev: Pt2 | null = null;
    for (let p = -1; p <= len + 1; p++) {
      const v = f(toU(p));
      if (!Number.isFinite(v)) {
        if (cur.length > 1) out.push(cur);
        cur = [];
        prev = null;
        continue;
      }
      const s = Math.max(-1e5, Math.min(1e5, toS(v)));
      if (prev && Math.abs(s - prev[1]) > other * 3) {
        if (cur.length > 1) out.push(cur);
        cur = [];
      }
      cur.push([p, s]);
      prev = [p, s];
    }
    if (cur.length > 1) out.push(cur);
    return out;
  }

  private sampleParam(p: (t: number) => Pt2, min: number, max: number, n: number): Pt2[][] {
    const out: Pt2[][] = [];
    let cur: Pt2[] = [];
    let prev: Pt2 | null = null;
    const lim = Math.max(this.w, this.h) * 2;
    for (let i = 0; i <= n; i++) {
      const [x, y] = p(min + ((max - min) * i) / n);
      if (!Number.isFinite(x) || !Number.isFinite(y)) {
        if (cur.length > 1) out.push(cur);
        cur = [];
        prev = null;
        continue;
      }
      const s: Pt2 = [Math.max(-1e5, Math.min(1e5, this.X(x))), Math.max(-1e5, Math.min(1e5, this.Y(y)))];
      if (prev && Math.hypot(s[0] - prev[0], s[1] - prev[1]) > lim) {
        if (cur.length > 1) out.push(cur);
        cur = [];
      }
      cur.push(s);
      prev = s;
    }
    if (cur.length > 1) out.push(cur);
    return out;
  }

  /** Marching squares on a 4-pixel grid; each segment is its own piece. */
  private contour(F: (x: number, y: number) => number): Pt2[][] {
    const cell = 4;
    const nx = Math.ceil(this.w / cell) + 1;
    const ny = Math.ceil(this.h / cell) + 1;
    const g = new Float64Array((nx + 1) * (ny + 1));
    for (let j = 0; j <= ny; j++) for (let i = 0; i <= nx; i++) g[j * (nx + 1) + i] = F(this.ux(i * cell), this.uy(j * cell));
    const segs: Pt2[][] = [];
    const lerp = (a: number, b: number) => (a === b ? 0.5 : a / (a - b));
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++) {
        const a = g[j * (nx + 1) + i];
        const b = g[j * (nx + 1) + i + 1];
        const c = g[(j + 1) * (nx + 1) + i + 1];
        const d = g[(j + 1) * (nx + 1) + i];
        if (!(Number.isFinite(a) && Number.isFinite(b) && Number.isFinite(c) && Number.isFinite(d))) continue;
        const x0 = i * cell;
        const y0 = j * cell;
        const pts: Pt2[] = [];
        if (a === 0 && b === 0 && c === 0 && d === 0) continue;
        if (Math.sign(a) !== Math.sign(b)) pts.push([x0 + lerp(a, b) * cell, y0]);
        if (Math.sign(b) !== Math.sign(c)) pts.push([x0 + cell, y0 + lerp(b, c) * cell]);
        if (Math.sign(c) !== Math.sign(d)) pts.push([x0 + (1 - lerp(c, d)) * cell, y0 + cell]);
        if (Math.sign(d) !== Math.sign(a)) pts.push([x0, y0 + (1 - lerp(d, a)) * cell]);
        if (pts.length < 2) continue;
        // A sign change across a pole (tan, 1/x) is not a curve: the value there is huge.
        const mx = (pts[0][0] + pts[1][0]) / 2;
        const my = (pts[0][1] + pts[1][1]) / 2;
        const fm = F(this.ux(mx), this.uy(my));
        if (!Number.isFinite(fm) || Math.abs(fm) > Math.max(Math.abs(a), Math.abs(b), Math.abs(c), Math.abs(d))) continue;
        segs.push([pts[0], pts[1]]);
        if (pts.length === 4) segs.push([pts[2], pts[3]]);
      }
    return segs;
  }

  private drawShade(g: Graphable) {
    const { ctx } = this;
    ctx.fillStyle = this.color(g.color);
    ctx.globalAlpha = 0.25;
    try {
      if (g.kind === 'shadeY') {
        const s = 2;
        for (let px = 0; px < this.w; px += s) {
          const y = g.f(this.ux(px + s / 2));
          if (!Number.isFinite(y)) continue;
          const py = Math.max(-10, Math.min(this.h + 10, this.Y(y)));
          if (g.above) ctx.fillRect(px, 0, s, py);
          else ctx.fillRect(px, py, s, this.h - py);
        }
      } else if (g.kind === 'shadeX') {
        const s = 2;
        for (let py = 0; py < this.h; py += s) {
          const x = g.f(this.uy(py + s / 2));
          if (!Number.isFinite(x)) continue;
          const px = Math.max(-10, Math.min(this.w + 10, this.X(x)));
          if (g.right) ctx.fillRect(px, py, this.w - px, s);
          else ctx.fillRect(0, py, px, s);
        }
      } else if (g.kind === 'region') {
        const s = 3;
        for (let py = 0; py < this.h; py += s) {
          let run = -1;
          const y = this.uy(py + s / 2);
          for (let px = 0; px <= this.w; px += s) {
            const inside = px < this.w && g.test(this.ux(px + s / 2), y);
            if (inside && run < 0) run = px;
            if (!inside && run >= 0) {
              ctx.fillRect(run, py, px - run, s);
              run = -1;
            }
          }
        }
      }
    } catch {
      /* skip shading that cannot be evaluated */
    }
    ctx.globalAlpha = 1;
  }

  private drawPoints(g: Extract<Graphable, { kind: 'points' }>) {
    for (const [x, y] of g.pts) this.dot(this.X(x), this.Y(y), this.color(g.color), 5);
  }

  private dot(px: number, py: number, color: string, r: number) {
    const { ctx } = this;
    if (px < -20 || py < -20 || px > this.w + 20 || py > this.h + 20) return;
    ctx.beginPath();
    ctx.arc(px, py, r, 0, Math.PI * 2);
    ctx.fillStyle = color;
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = this.theme.bg;
    ctx.stroke();
  }

  private drawMarker(m: Marker) {
    const { ctx } = this;
    const px = this.X(m.x);
    const py = this.Y(m.y);
    if (m.color) {
      ctx.beginPath();
      ctx.arc(px, py, 6, 0, Math.PI * 2);
      ctx.fillStyle = this.theme.bg;
      ctx.fill();
      ctx.lineWidth = 3;
      ctx.strokeStyle = this.color(m.color);
      ctx.stroke();
    } else this.dot(px, py, this.theme.axis, 5);
    const text = `(${formatNumber(round4(m.x))}, ${formatNumber(round4(m.y))})`;
    ctx.font = '600 14px -apple-system, system-ui, sans-serif';
    const tw = ctx.measureText(text).width + 14;
    let lx = px + 10;
    let ly = py - 34;
    if (lx + tw > this.w - 4) lx = px - 10 - tw;
    if (ly < 4) ly = py + 12;
    ctx.fillStyle = this.theme.labelBg;
    ctx.shadowColor = 'rgba(0,0,0,0.18)';
    ctx.shadowBlur = 6;
    roundRect(ctx, lx, ly, tw, 24, 6);
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.fillStyle = this.theme.label;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, lx + 7, ly + 12.5);
  }

  // ------------------------------------------------------------ touch

  /** The curve nearest a screen point, within `tol` pixels. */
  private hitCurve(px: number, py: number, tol = 18): { g: Graphable; at: Pt2 } | null {
    let best: { g: Graphable; at: Pt2; d: number } | null = null;
    for (const [g, pieces] of this.paths) {
      for (const p of pieces)
        for (let i = 1; i < p.length; i++) {
          const q = nearestOnSegment(px, py, p[i - 1], p[i]);
          const d = Math.hypot(q[0] - px, q[1] - py);
          if (d < tol && (!best || d < best.d)) best = { g, at: q, d };
        }
    }
    return best;
  }

  private hitPoi(px: number, py: number): Marker | null {
    const all: Marker[] = [
      ...this.pois.map((p) => ({ x: p.x, y: p.y, color: null })),
      ...this.graphs.flatMap((g) => (g.kind === 'points' ? g.pts.map(([x, y]) => ({ x, y, color: null })) : [])),
    ];
    let best: Marker | null = null;
    let bd = 16;
    for (const m of all) {
      const d = Math.hypot(this.X(m.x) - px, this.Y(m.y) - py);
      if (d < bd) [best, bd] = [m, d];
    }
    return best;
  }

  /** The point on a curve under the finger (snapping to nearby points of interest). */
  private traceAt(g: Graphable, px: number, py: number): Marker | null {
    for (const p of this.pois) if (Math.hypot(this.X(p.x) - px, this.Y(p.y) - py) < 14) return { x: p.x, y: p.y, color: g.color };
    if (g.kind === 'fx') {
      const x = this.ux(px);
      const y = g.f(x);
      return Number.isFinite(y) ? { x, y, color: g.color } : null;
    }
    if (g.kind === 'fy') {
      const y = this.uy(py);
      const x = g.f(y);
      return Number.isFinite(x) ? { x, y, color: g.color } : null;
    }
    const pieces = this.paths.get(g) ?? [];
    let best: Pt2 | null = null;
    let bd = Infinity;
    for (const p of pieces)
      for (let i = 1; i < p.length; i++) {
        const q = nearestOnSegment(px, py, p[i - 1], p[i]);
        const d = Math.hypot(q[0] - px, q[1] - py);
        if (d < bd) [best, bd] = [q, d];
      }
    return best && bd < 60 ? { x: this.ux(best[0]), y: this.uy(best[1]), color: g.color } : null;
  }

  private bindGestures() {
    const c = this.canvas;
    const pointers = new Map<number, Pt2>();
    let mode: 'none' | 'pan' | 'pinch' | 'trace' = 'none';
    let traced: Graphable | null = null;
    let start: Pt2 = [0, 0];
    let moved = false;
    let pinch: { d: number; mid: Pt2; view: GraphView } | null = null;
    const local = (e: PointerEvent): Pt2 => {
      const r = c.getBoundingClientRect();
      return [e.clientX - r.left, e.clientY - r.top];
    };

    c.addEventListener('pointerdown', (e) => {
      c.setPointerCapture(e.pointerId);
      const p = local(e);
      pointers.set(e.pointerId, p);
      if (pointers.size === 2) {
        const [a, b] = [...pointers.values()];
        mode = 'pinch';
        this.trace = null;
        pinch = { d: Math.hypot(a[0] - b[0], a[1] - b[1]), mid: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], view: { ...this.view } };
        return;
      }
      start = p;
      moved = false;
      const hit = this.hitPoi(p[0], p[1]) ? null : this.hitCurve(p[0], p[1]);
      if (hit) {
        mode = 'trace';
        traced = hit.g;
        if (this.selected !== hit.g.itemId) {
          this.selected = hit.g.itemId;
          this.labels = [];
          this.hooks.onSelect(hit.g.itemId);
          this.computePois();
        }
        this.trace = this.traceAt(hit.g, p[0], p[1]);
        this.redraw();
      } else mode = 'pan';
    });

    c.addEventListener('pointermove', (e) => {
      if (!pointers.has(e.pointerId)) return;
      const p = local(e);
      const last = pointers.get(e.pointerId)!;
      pointers.set(e.pointerId, p);
      if (Math.hypot(p[0] - start[0], p[1] - start[1]) > 6) moved = true;
      if (mode === 'pinch' && pinch && pointers.size === 2) {
        const [a, b] = [...pointers.values()];
        const d = Math.max(10, Math.hypot(a[0] - b[0], a[1] - b[1]));
        const mid: Pt2 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
        const scale = Math.min(1e6, Math.max(1e-7, (pinch.view.scale * pinch.d) / d));
        // Keep the math point under the starting midpoint under the current midpoint.
        const ux = pinch.view.cx + (pinch.mid[0] - this.w / 2) * pinch.view.scale;
        const uy = pinch.view.cy - (pinch.mid[1] - this.h / 2) * pinch.view.scale;
        this.view = { scale, cx: ux - (mid[0] - this.w / 2) * scale, cy: uy + (mid[1] - this.h / 2) * scale };
        this.update();
      } else if (mode === 'pan' && moved) {
        this.view = { ...this.view, cx: this.view.cx - (p[0] - last[0]) * this.view.scale, cy: this.view.cy + (p[1] - last[1]) * this.view.scale };
        this.update();
      } else if (mode === 'trace' && traced) {
        this.trace = this.traceAt(traced, p[0], p[1]);
        this.redraw();
      }
    });

    const end = (e: PointerEvent) => {
      if (!pointers.has(e.pointerId)) return;
      pointers.delete(e.pointerId);
      if (mode === 'pinch') {
        if (pointers.size === 0) {
          mode = 'none';
          this.hooks.onView(this.view);
        } else {
          // One finger left: continue as a pan from here.
          mode = 'pan';
          moved = true;
        }
        return;
      }
      if (pointers.size) return;
      if (mode === 'pan') {
        if (moved) this.hooks.onView(this.view);
        else {
          const poi = this.hitPoi(start[0], start[1]);
          if (poi) {
            const i = this.labels.findIndex((m) => m.x === poi.x && m.y === poi.y);
            if (i >= 0) this.labels.splice(i, 1);
            else this.labels.push(poi);
            this.trace = null;
          } else {
            this.selected = null;
            this.labels = [];
            this.trace = null;
            this.pois = [];
            this.hooks.onSelect(null);
            this.hooks.onTapEmpty();
          }
          this.redraw();
        }
      } else if (mode === 'trace') {
        // Leave the traced point labelled, as if it had been tapped.
        if (this.trace) {
          this.labels = [{ ...this.trace, color: this.trace.color }];
          this.trace = null;
        }
        this.redraw();
      }
      mode = 'none';
      traced = null;
    };
    c.addEventListener('pointerup', end);
    c.addEventListener('pointercancel', end);
  }
}

/** Major grid step near `target` units (1, 2, 5 × 10^k) and its minor subdivision. */
export function gridSteps(target: number): { step: number; minor: number } {
  const p = 10 ** Math.floor(Math.log10(target));
  const m = target / p;
  const k = m < 1.5 ? 1 : m < 3.5 ? 2 : m < 7.5 ? 5 : 10;
  const step = k * p;
  return { step, minor: step / (k === 2 ? 4 : 5) };
}

const round4 = (v: number) => Math.round(v * 1e4) / 1e4;

function nearestOnSegment(px: number, py: number, a: Pt2, b: Pt2): Pt2 {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const l = dx * dx + dy * dy;
  const t = l ? Math.max(0, Math.min(1, ((px - a[0]) * dx + (py - a[1]) * dy) / l)) : 0;
  return [a[0] + t * dx, a[1] + t * dy];
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}
