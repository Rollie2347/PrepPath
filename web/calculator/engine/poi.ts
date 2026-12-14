import type { Graphable } from './analyze';

/** A point of interest: an intercept, extremum or intersection (gray dots on the graph). */
export interface Poi {
  x: number;
  y: number;
  kind: 'zero' | 'yint' | 'max' | 'min' | 'intersection';
}

export interface Range {
  min: number;
  max: number;
}

const SAMPLES = 800;

function bisect(g: (x: number) => number, a: number, b: number): number {
  let ga = g(a);
  for (let i = 0; i < 80; i++) {
    const m = (a + b) / 2;
    const gm = g(m);
    if (gm === 0) return m;
    if (Math.sign(gm) === Math.sign(ga)) [a, ga] = [m, gm];
    else b = m;
  }
  return (a + b) / 2;
}

function golden(f: (x: number) => number, a: number, b: number, max: boolean): number {
  const r = (Math.sqrt(5) - 1) / 2;
  const s = max ? -1 : 1;
  let c = b - r * (b - a);
  let d = a + r * (b - a);
  for (let i = 0; i < 100; i++) {
    if (s * f(c) < s * f(d)) b = d;
    else a = c;
    c = b - r * (b - a);
    d = a + r * (b - a);
  }
  return (a + b) / 2;
}

function dedupe(xs: number[], tol: number): number[] {
  const out: number[] = [];
  for (const x of [...xs].sort((a, b) => a - b)) if (!out.length || Math.abs(x - out[out.length - 1]) > tol) out.push(x);
  return out;
}

/** Clean up float noise: 2.9999999999 → 3. */
function snap(x: number, scale: number): number {
  const r = Math.round(x);
  if (Math.abs(x - r) < 1e-9 * Math.max(1, Math.abs(x)) + scale * 1e-9) return r;
  const r6 = Math.round(x * 1e6) / 1e6;
  return Math.abs(x - r6) < 1e-11 * Math.max(1, Math.abs(x)) ? r6 : x;
}

/**
 * Zeros of g on the range: sign changes (skipping jumps across asymptotes, where |g| grows
 * instead of shrinking) plus touching zeros such as the vertex of (x - 2)².
 */
export function roots(g: (x: number) => number, r: Range, jump: number): number[] {
  const out: number[] = [];
  const dx = (r.max - r.min) / SAMPLES;
  let px = r.min;
  let py = g(px);
  let ppy = NaN;
  for (let i = 1; i <= SAMPLES; i++) {
    const x = r.min + i * dx;
    const y = g(x);
    if (Number.isFinite(py) && Number.isFinite(y)) {
      if (py === 0) out.push(px);
      else if (Math.sign(py) !== Math.sign(y) && y !== 0) {
        const z = bisect(g, px, x);
        const gz = g(z);
        if (Number.isFinite(gz) && Math.abs(gz) <= Math.min(Math.abs(py), Math.abs(y)) + jump * 1e-6) out.push(z);
      } else if (Number.isFinite(ppy) && Math.abs(py) < Math.abs(ppy) && Math.abs(py) < Math.abs(y)) {
        // |g| has a local minimum near px: a zero where the curve only touches the axis?
        const m = golden((t) => Math.abs(g(t)), px - dx, x, false);
        if (Math.abs(g(m)) < 1e-7 * Math.max(1, jump)) out.push(m);
      }
    }
    ppy = py;
    px = x;
    py = y;
  }
  return dedupe(out, dx).map((x) => snap(x, dx));
}

function extrema(f: (x: number) => number, r: Range, span: number): { x: number; max: boolean }[] {
  const out: { x: number; max: boolean }[] = [];
  const dx = (r.max - r.min) / SAMPLES;
  let prev = f(r.min + dx) - f(r.min);
  for (let i = 1; i < SAMPLES; i++) {
    const x = r.min + i * dx;
    const d = f(x + dx) - f(x);
    if (Number.isFinite(prev) && Number.isFinite(d) && prev !== 0 && d !== 0 && Math.sign(d) !== Math.sign(prev)) {
      const max = prev > 0;
      const ex = golden(f, x - dx, x + dx, max);
      // Skip cusps at asymptotes where the "extremum" is really a jump.
      if (Number.isFinite(f(ex)) && Math.abs(f(ex) - f(x)) < span / 4) out.push({ x: snap(ex, dx), max });
    }
    if (d !== 0 && Number.isFinite(d)) prev = d;
  }
  return out;
}

const isCurve = (g: Graphable) => (g.kind === 'fx' || g.kind === 'fy' || g.kind === 'implicit') && !g.dashed;

/** Points of interest for one selected graph, against every other curve on screen. */
export function pointsOfInterest(sel: Graphable, all: Graphable[], xr: Range, yr: Range): Poi[] {
  const pois: Poi[] = [];
  const spanY = yr.max - yr.min;
  const spanX = xr.max - xr.min;
  const push = (x: number, y: number, kind: Poi['kind']) => {
    if (Number.isFinite(x) && Number.isFinite(y)) pois.push({ x, y, kind });
  };
  const others = all.filter((g) => g !== sel && isCurve(g));

  if (sel.kind === 'fx') {
    const f = sel.f;
    for (const x of roots(f, xr, spanY)) push(x, 0, 'zero');
    if (xr.min <= 0 && xr.max >= 0) push(0, f(0), 'yint');
    for (const e of extrema(f, xr, spanY)) push(e.x, f(e.x), e.max ? 'max' : 'min');
    for (const o of others) {
      if (o.kind === 'fx') for (const x of roots((t) => f(t) - o.f(t), xr, spanY)) push(x, f(x), 'intersection');
      if (o.kind === 'fy') for (const x of roots((t) => t - o.f(f(t)), xr, spanX)) push(x, f(x), 'intersection');
      if (o.kind === 'implicit') for (const x of roots((t) => o.F(t, f(t)), xr, spanY)) push(x, f(x), 'intersection');
    }
  } else if (sel.kind === 'fy') {
    const g = sel.f;
    for (const y of roots(g, yr, spanX)) push(0, y, 'yint');
    if (yr.min <= 0 && yr.max >= 0) push(g(0), 0, 'zero');
    for (const e of extrema(g, yr, spanX)) push(g(e.x), e.x, e.max ? 'max' : 'min');
    for (const o of others) {
      if (o.kind === 'fx') for (const x of roots((t) => t - g(o.f(t)), xr, spanX)) push(x, o.f(x), 'intersection');
      if (o.kind === 'fy') for (const y of roots((t) => g(t) - o.f(t), yr, spanX)) push(g(y), y, 'intersection');
      if (o.kind === 'implicit') for (const y of roots((t) => o.F(g(t), t), yr, spanX)) push(g(y), y, 'intersection');
    }
  } else if (sel.kind === 'implicit') {
    const F = sel.F;
    for (const x of roots((t) => F(t, 0), xr, spanY)) push(x, 0, 'zero');
    for (const y of roots((t) => F(0, t), yr, spanX)) push(0, y, 'yint');
    for (const o of others) {
      if (o.kind === 'fx') for (const x of roots((t) => F(t, o.f(t)), xr, spanY)) push(x, o.f(x), 'intersection');
      if (o.kind === 'fy') for (const y of roots((t) => F(o.f(t), t), yr, spanX)) push(o.f(y), y, 'intersection');
    }
  }
  // Keep each point once (an intercept can also be an intersection).
  const out: Poi[] = [];
  const tol = spanX / 2000;
  for (const p of pois) if (!out.some((q) => Math.abs(q.x - p.x) < tol && Math.abs(q.y - p.y) < (tol * spanY) / spanX)) out.push(p);
  return out;
}
