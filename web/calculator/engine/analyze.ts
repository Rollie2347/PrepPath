import type { CalcDoc, ExprItem, LineStyle, TableItem } from '../types';
import { compile, display, EvalError, flat, num, Pt, type Compiled, type Env, type Scope, type V } from './evaluate';
import { freeVars, functionNames, parseExpr, parseStatement, ParseError, type Node, type RelOp, type Statement } from './parse';

// ---------------------------------------------------------------- results

/** Something drawn on the graph. Every graphable belongs to one expression or table column. */
export type Graphable = {
  itemId: string;
  color: string;
  lineStyle: LineStyle;
  /** Strict inequality boundaries are dashed. */
  dashed?: boolean;
} & (
  | { kind: 'fx'; f: (x: number) => number }
  | { kind: 'fy'; f: (y: number) => number }
  | { kind: 'polar'; r: (th: number) => number; min: number; max: number }
  | { kind: 'param'; p: (t: number) => [number, number]; min: number; max: number }
  | { kind: 'implicit'; F: (x: number, y: number) => number }
  | { kind: 'shadeY'; f: (x: number) => number; above: boolean }
  | { kind: 'shadeX'; f: (y: number) => number; right: boolean }
  | { kind: 'region'; test: (x: number, y: number) => boolean }
  | { kind: 'points'; pts: [number, number][] }
);

export interface RowResult {
  error?: string;
  /** Variables the row uses that nothing defines: offered as "add slider" buttons. */
  missing?: string[];
  /** The value of a constant expression, for the "= …" box. */
  value?: number;
  /** A list or point value, already formatted. */
  text?: string;
  /** `a = 3` rows: shown with a slider. */
  slider?: { name: string; value: number };
  regression?: { params: [string, number][]; r2: number };
  /** Parametric rows show their t range; polar rows their θ range. */
  domainVar?: 't' | 'theta';
  /** Table cells computed from a column formula, per column. */
  computed?: (string[] | null)[];
}

export interface Analysis {
  rows: Record<string, RowResult>;
  graphs: Graphable[];
}

const RESERVED = new Set(['x', 'y', 'r', 'theta']);
const CONSTANTS = new Set(['pi', 'e', 'tau']);

const isNum = (n: Node): n is Extract<Node, { t: 'num' }> => n.t === 'num';
const literal = (n: Node): number | null => (isNum(n) ? n.v : n.t === 'neg' && isNum(n.a) ? -n.a.v : null);

interface FnDef {
  params: string[];
  body: Node;
}

// ---------------------------------------------------------------- analysis

/**
 * Evaluates every expression and table together, the way a graphing calculator does: `a = 3`
 * rows are sliders, `f(x) = …` rows define functions, table columns define lists, `~` rows fit
 * regressions whose parameters other rows can use, and everything else is graphed or evaluated.
 */
export function analyze(doc: CalcDoc): Analysis {
  const rows: Record<string, RowResult> = {};
  const graphs: Graphable[] = [];
  const exprs = doc.items.filter((i): i is ExprItem => i.type === 'expr');
  const tables = doc.items.filter((i): i is TableItem => i.type === 'table');
  const userFns = functionNames(exprs.map((e) => e.latex));

  // Parse every expression row.
  const parsed = new Map<string, Statement>();
  for (const e of exprs) {
    if (!e.latex.trim()) continue;
    try {
      parsed.set(e.id, parseStatement(e.latex, userFns));
    } catch (err) {
      rows[e.id] = { error: err instanceof Error ? err.message : String(err) };
    }
  }

  // Definitions: variables, functions, table columns, regression parameters.
  const varDefs = new Map<string, { node: Node; itemId: string }>();
  const fnDefs = new Map<string, FnDef & { itemId: string }>();
  const defCount = new Map<string, number>();
  const regressions: { itemId: string; st: Statement; params: string[] }[] = [];
  for (const e of exprs) {
    const st = parsed.get(e.id);
    if (!st || st.ops.length !== 1 || st.ops[0] !== '=') continue;
    const [lhs, rhs] = st.items;
    if (lhs.t === 'var' && !RESERVED.has(lhs.name)) {
      varDefs.set(lhs.name, { node: rhs, itemId: e.id });
      defCount.set(lhs.name, (defCount.get(lhs.name) ?? 0) + 1);
    } else if (lhs.t === 'call' && userFns.has(lhs.name) && lhs.args.every((a) => a.t === 'var')) {
      fnDefs.set(lhs.name, { params: lhs.args.map((a) => (a as { name: string }).name), body: rhs, itemId: e.id });
      defCount.set(lhs.name, (defCount.get(lhs.name) ?? 0) + 1);
    }
  }
  for (const [name, n] of defCount)
    if (n > 1)
      for (const e of exprs) {
        const d = varDefs.get(name)?.itemId === e.id || fnDefs.get(name)?.itemId === e.id;
        const st = parsed.get(e.id);
        const lhs = st?.items[0];
        if (d || (st?.ops[0] === '=' && lhs && ((lhs.t === 'var' && lhs.name === name) || (lhs.t === 'call' && lhs.name === name))))
          rows[e.id] = { error: `${display(name)} is defined more than once` };
      }

  // Table data columns define lists.
  const lists = new Map<string, number[]>();
  const tableCols: { table: TableItem; names: (string | null)[]; formulas: (Node | null)[] }[] = [];
  for (const t of tables) {
    const names: (string | null)[] = [];
    const formulas: (Node | null)[] = [];
    t.columns.forEach((c) => {
      let node: Node | null = null;
      try {
        node = c.latex.trim() ? parseExpr(c.latex, userFns) : null;
      } catch {
        node = null;
      }
      if (node?.t === 'var' && !varDefs.has(node.name) && node.name !== 'y') {
        names.push(node.name);
        formulas.push(null);
      } else {
        names.push(null);
        formulas.push(node);
      }
    });
    tableCols.push({ table: t, names, formulas });
  }

  const env: Env = { degrees: doc.degrees, global: () => undefined, fn: () => undefined };
  const cellValue = (s: string): number => {
    if (!s.trim()) return NaN;
    try {
      return num(compile(parseExpr(s, userFns), env)({}));
    } catch {
      return NaN;
    }
  };

  // Globals resolve lazily, in dependency order, with cycle detection.
  const cache = new Map<string, V>();
  const computing = new Set<string>();
  const regressionParams = new Map<string, number>();
  let regressionsDone = false;
  const fitAll = () => {
    if (regressionsDone) return;
    regressionsDone = true;
    for (const r of regressions) {
      try {
        const res = fitRegression(r.st, r.params, env);
        res.params.forEach(([n, v]) => regressionParams.set(n, v));
        rows[r.itemId] = { regression: res };
      } catch (err) {
        rows[r.itemId] = { error: err instanceof Error ? err.message : String(err) };
      }
    }
  };
  env.global = (name) => {
    if (cache.has(name)) return cache.get(name);
    const def = varDefs.get(name);
    if (def && (defCount.get(name) ?? 0) === 1) {
      if (computing.has(name)) throw new EvalError(`${display(name)} depends on itself`);
      computing.add(name);
      try {
        const v = compile(def.node, env)({});
        cache.set(name, v);
        return v;
      } finally {
        computing.delete(name);
      }
    }
    for (const { table, names } of tableCols) {
      const k = names.indexOf(name);
      if (k >= 0) {
        const v = table.columns[k].values.map(cellValue);
        // Trailing blank rows are not data.
        while (v.length && Number.isNaN(v[v.length - 1])) v.pop();
        lists.set(name, v);
        cache.set(name, v);
        return v;
      }
    }
    if (regressions.some((r) => r.params.includes(name))) {
      fitAll();
      if (regressionParams.has(name)) return regressionParams.get(name);
    }
    return undefined;
  };
  const compiledFns = new Map<string, { params: string[]; body: Compiled }>();
  env.fn = (name) => {
    const d = fnDefs.get(name);
    if (!d || (defCount.get(name) ?? 0) > 1) return undefined;
    let c = compiledFns.get(name);
    if (!c) {
      c = { params: d.params, body: compile(d.body, env) };
      compiledFns.set(name, c);
    }
    return c;
  };

  const isDefined = (name: string) =>
    varDefs.has(name) || CONSTANTS.has(name) || tableCols.some((t) => t.names.includes(name)) || regressions.some((r) => r.params.includes(name));
  const missingIn = (nodes: Node[], bound: string[]) => {
    const out = new Set<string>();
    for (const n of nodes) for (const v of freeVars(n)) if (!bound.includes(v) && !isDefined(v) && !RESERVED.has(v) && v !== 't') out.add(v);
    return [...out];
  };

  // Regressions: parameters are the free variables that nothing else defines.
  for (const e of exprs) {
    const st = parsed.get(e.id);
    if (!st || st.ops.length !== 1 || st.ops[0] !== '~') continue;
    const vars = new Set<string>();
    st.items.forEach((n) => freeVars(n, vars));
    const params = [...vars].filter((v) => !varDefs.has(v) && !CONSTANTS.has(v) && !tableCols.some((t) => t.names.includes(v)) && !RESERVED.has(v));
    regressions.push({ itemId: e.id, st, params });
  }
  fitAll();

  // Rows.
  for (const e of exprs) {
    const st = parsed.get(e.id);
    if (!st || rows[e.id]?.error) continue;
    try {
      const res = classify(e, st);
      rows[e.id] = { ...res, ...rows[e.id] };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      rows[e.id] = { error: msg, missing: missingIn(st.items, [...(fnParams(e) ?? [])]) };
    }
  }

  // Tables: computed columns and points.
  for (const { table, names, formulas } of tableCols) {
    const xName = names[0];
    const xs: number[] = table.columns[0].values.map(cellValue);
    const computed: (string[] | null)[] = table.columns.map(() => null);
    const res: RowResult = { computed };
    table.columns.forEach((col, k) => {
      if (k === 0) return;
      let ys: number[];
      if (names[k]) ys = col.values.map(cellValue);
      else if (formulas[k]) {
        try {
          const f = compile(formulas[k]!, env);
          ys = xs.map((x) => (Number.isNaN(x) ? NaN : num(f(xName ? { [xName]: x, x } : { x }))));
          computed[k] = ys.map((y) => (Number.isFinite(y) ? formatNumber(y) : ''));
        } catch (err) {
          res.error = err instanceof Error ? err.message : String(err);
          return;
        }
      } else return;
      if (col.hidden) return;
      const pts: [number, number][] = [];
      xs.forEach((x, i) => Number.isFinite(x) && Number.isFinite(ys[i]) && pts.push([x, ys[i]]));
      if (pts.length) graphs.push({ itemId: `${table.id}:${k}`, color: col.color, lineStyle: 'solid', kind: 'points', pts });
    });
    rows[table.id] = res;
  }

  return { rows, graphs };

  function fnParams(e: ExprItem): string[] | null {
    const st = parsed.get(e.id);
    const lhs = st?.items[0];
    return st?.ops[0] === '=' && lhs?.t === 'call' && fnDefs.get(lhs.name)?.itemId === e.id ? fnDefs.get(lhs.name)!.params : null;
  }

  function classify(e: ExprItem, st: Statement): RowResult {
    const base = { itemId: e.id, color: e.color, lineStyle: e.lineStyle };
    const show = !e.hidden;
    const add = (g: Graphable) => show && graphs.push(g);
    const { items, ops } = st;
    if (!items.length) return {};

    if (ops.length === 1 && ops[0] === '~') {
      const r = regressions.find((x) => x.itemId === e.id)!;
      fitAll();
      const res = rows[e.id];
      if (res?.error) return {};
      // Graph the model with the list variable swapped for x.
      const [lhs, rhs] = items;
      const listVar = [...freeVars(rhs)].find((v) => lists.has(v) || Array.isArray(env.global(v)));
      if (lhs.t === 'var' && listVar && show) {
        const R = compile(rhs, env);
        const scope: Scope = Object.fromEntries(r.params.map((p) => [p, regressionParams.get(p) ?? NaN]));
        graphs.push({ ...base, kind: 'fx', f: (x) => num(R({ ...scope, [listVar]: x })) });
      }
      return {};
    }

    // Function definitions graph when they take x.
    const params = fnParams(e);
    if (params) {
      const missing = missingIn([items[1]], params);
      if (missing.length) return { error: `Undefined: ${missing.map(display).join(', ')}`, missing };
      if (params.length === 1 && params[0] === 'x') {
        const f = env.fn((items[0] as { name: string }).name)!;
        addFx(base, (x) => f.body({ x }), add);
      }
      return {};
    }

    // Variable definitions.
    if (ops.length === 1 && ops[0] === '=' && items[0].t === 'var' && !RESERVED.has(items[0].name)) {
      const name = items[0].name;
      const lit = literal(items[1]);
      const v = env.global(name);
      if (v === undefined) return {};
      if (lit !== null) return { slider: { name, value: lit } };
      return valueRow(v, add, base);
    }

    const missing = missingIn(items, ['t', 'theta']);
    if (missing.length) return { error: `Undefined: ${missing.map(display).join(', ')}`, missing };

    const vars = new Set<string>();
    items.forEach((n) => freeVars(n, vars));
    const unbound = (n: Node, v: string) => !freeVars(n).has(v) || isDefined(v);
    const hasX = vars.has('x') && !isDefined('x');
    const hasY = vars.has('y') && !isDefined('y');

    // A bare expression.
    if (!ops.length) {
      const n = items[0];
      if (vars.has('t') && !isDefined('t') && n.t === 'point') {
        const P = compile(n, env);
        const d = domain(e, 0, 1);
        add({ ...base, kind: 'param', p: (t) => { const p = P({ t }); return p instanceof Pt ? [p.x, p.y] : [NaN, NaN]; }, ...d });
        return { domainVar: 't' };
      }
      if (hasX && hasY) throw new EvalError('Add an equals sign to graph this');
      if (hasX) {
        const f = compile(n, env);
        addFx(base, (x) => f({ x }), add);
        return {};
      }
      if (hasY) {
        const f = compile(n, env);
        add({ ...base, kind: 'fy', f: (y) => num(f({ y })) });
        return {};
      }
      return valueRow(compile(n, env)({}), add, base);
    }

    // Equations.
    if (ops.length === 1 && ops[0] === '=') {
      const [l, r] = items;
      const L = compile(l, env);
      const R = compile(r, env);
      if (l.t === 'var' && l.name === 'y' && unbound(r, 'y')) return addFx(base, (x) => R({ x }), add), {};
      if (r.t === 'var' && r.name === 'y' && unbound(l, 'y')) return addFx(base, (x) => L({ x }), add), {};
      if (l.t === 'var' && l.name === 'x' && unbound(r, 'x')) return add({ ...base, kind: 'fy', f: (y) => num(R({ y })) }), {};
      if (r.t === 'var' && r.name === 'x' && unbound(l, 'x')) return add({ ...base, kind: 'fy', f: (y) => num(L({ y })) }), {};
      if (l.t === 'var' && l.name === 'r' && !freeVars(r).has('x') && !freeVars(r).has('y')) {
        const d = domain(e, 0, 12 * Math.PI);
        add({ ...base, kind: 'polar', r: (th) => num(R({ theta: th })), ...d });
        return { domainVar: 'theta' };
      }
      if (!hasX && !hasY) {
        // An equation in constants: report whether it holds, like a check.
        const lv = num(L({}));
        const rv = num(R({}));
        return { text: Math.abs(lv - rv) < 1e-9 * Math.max(1, Math.abs(lv)) ? 'true' : 'false' };
      }
      add({ ...base, kind: 'implicit', F: (x, y) => num(L({ x, y })) - num(R({ x, y })) });
      return {};
    }

    // Inequalities.
    if (ops.every((o) => o !== '=' && o !== '~')) {
      const fs = items.map((n) => compile(n, env));
      const strict = (o: RelOp | '~') => o === '<' || o === '>';
      if (items.length === 2) {
        const [l, r] = items;
        const op = ops[0];
        const less = op === '<' || op === '<=';
        if ((l.t === 'var' && l.name === 'y' && unbound(r, 'y')) || (r.t === 'var' && r.name === 'y' && unbound(l, 'y'))) {
          const yLeft = l.t === 'var' && l.name === 'y';
          const g = yLeft ? fs[1] : fs[0];
          const f = (x: number) => num(g({ x }));
          // y < f: shade below; f < y: shade above.
          const above = yLeft ? !less : less;
          add({ ...base, kind: 'shadeY', f, above });
          add({ ...base, kind: 'fx', f, dashed: strict(op) });
          return {};
        }
        if ((l.t === 'var' && l.name === 'x' && unbound(r, 'x')) || (r.t === 'var' && r.name === 'x' && unbound(l, 'x'))) {
          const xLeft = l.t === 'var' && l.name === 'x';
          const g = xLeft ? fs[1] : fs[0];
          const f = (y: number) => num(g({ y }));
          const right = xLeft ? !less : less;
          add({ ...base, kind: 'shadeX', f, right });
          add({ ...base, kind: 'fy', f, dashed: strict(op) });
          return {};
        }
      }
      if (!hasX && !hasY) {
        const ok = ops.every((o, k) => relHolds(o as RelOp, num(fs[k]({})), num(fs[k + 1]({}))));
        return { text: ok ? 'true' : 'false' };
      }
      add({
        ...base,
        kind: 'region',
        test: (x, y) => {
          let prev = num(fs[0]({ x, y }));
          for (let k = 0; k < ops.length; k++) {
            const cur = num(fs[k + 1]({ x, y }));
            if (!relHolds(ops[k] as RelOp, prev, cur)) return false;
            prev = cur;
          }
          return true;
        },
      });
      ops.forEach((o, k) => add({ ...base, kind: 'implicit', dashed: strict(o), F: (x, y) => num(fs[k]({ x, y })) - num(fs[k + 1]({ x, y })) }));
      return {};
    }
    throw new ParseError('Use one "=" per expression');
  }

  function domain(e: ExprItem, min: number, max: number) {
    const ev = (s: string | undefined, d: number) => {
      if (!s?.trim()) return d;
      try {
        const v = num(compile(parseExpr(s, userFns), env)({}));
        return Number.isFinite(v) ? v : d;
      } catch {
        return d;
      }
    };
    return { min: ev(e.domain?.min, min), max: ev(e.domain?.max, max) };
  }

  /** y = f(x), one curve per list element when f returns a list. */
  function addFx(base: { itemId: string; color: string; lineStyle: LineStyle }, f: (x: number) => V, add: (g: Graphable) => void) {
    let probe: V = NaN;
    for (const x of [0.123, 1.37, -2.71]) {
      try {
        probe = f(x);
        break;
      } catch (err) {
        if (err instanceof EvalError) throw err;
      }
    }
    if (Array.isArray(probe)) {
      probe.forEach((_, i) => add({ ...base, kind: 'fx', f: (x) => { const v = f(x); return Array.isArray(v) ? num(v[i]) : NaN; } }));
    } else add({ ...base, kind: 'fx', f: (x) => num(f(x)) });
  }

  function valueRow(v: V, add: (g: Graphable) => void, base: { itemId: string; color: string; lineStyle: LineStyle }): RowResult {
    if (typeof v === 'number') return { value: v };
    if (v instanceof Pt) {
      add({ ...base, kind: 'points', pts: [[v.x, v.y]] });
      return {};
    }
    const pts = v.filter((p): p is Pt => p instanceof Pt);
    if (pts.length) {
      add({ ...base, kind: 'points', pts: pts.map((p) => [p.x, p.y]) });
      return {};
    }
    return { text: formatValue(v) };
  }
}

function relHolds(op: RelOp, u: number, v: number): boolean {
  switch (op) {
    case '<': return u < v;
    case '>': return u > v;
    case '<=': return u <= v;
    case '>=': return u >= v;
    case '=': return u === v;
  }
}

// ---------------------------------------------------------------- regression

/** Least-squares fit (Levenberg–Marquardt) of lhs ~ rhs over list data. */
function fitRegression(st: Statement, params: string[], env: Env): { params: [string, number][]; r2: number } {
  const [lhs, rhs] = st.items;
  const L = compile(lhs, env);
  const R = compile(rhs, env);
  const residuals = (p: number[]): number[] => {
    const scope: Scope = Object.fromEntries(params.map((n, i) => [n, p[i]]));
    const l = L(scope);
    const r = R(scope);
    const ls = Array.isArray(l) ? flat(l) : null;
    const rs = Array.isArray(r) ? flat(r) : null;
    const n = Math.max(ls?.length ?? 0, rs?.length ?? 0);
    if (!n) throw new EvalError('A regression needs list data, e.g. y₁ ~ mx₁ + b');
    const out: number[] = [];
    for (let i = 0; i < n; i++) {
      const a = ls ? ls[i] : num(l);
      const b = rs ? rs[i] : num(r);
      if (Number.isFinite(a) && Number.isFinite(b)) out.push(a - b);
      else if (Number.isFinite(a)) out.push(NaN);
    }
    return out;
  };
  const sse = (p: number[]) => {
    const r = residuals(p);
    return r.some((x) => !Number.isFinite(x)) ? Infinity : r.reduce((a, x) => a + x * x, 0);
  };

  let best: number[] = params.map(() => 1);
  let bestErr = sse(best);
  for (const start of [params.map(() => 1), params.map(() => 0.5), params.map((_, i) => (i === 0 ? 1 : 1.1))]) {
    const p = lm(start);
    const err = sse(p);
    if (err < bestErr) [best, bestErr] = [p, err];
  }
  if (!Number.isFinite(bestErr)) throw new EvalError('The regression could not be fit to this data');

  // R² against the lhs data.
  const lv = L(Object.fromEntries(params.map((n, i) => [n, best[i]])));
  const ys = Array.isArray(lv) ? flat(lv).filter(Number.isFinite) : [];
  const m = ys.reduce((a, b) => a + b, 0) / ys.length;
  const sst = ys.reduce((a, y) => a + (y - m) ** 2, 0);
  return { params: params.map((n, i) => [n, best[i]]), r2: sst > 0 ? 1 - bestErr / sst : 1 };

  function lm(p0: number[]): number[] {
    let p = [...p0];
    let lambda = 1e-3;
    let err = sse(p);
    for (let iter = 0; iter < 200 && Number.isFinite(err); iter++) {
      const r = residuals(p);
      const J = params.map((_, j) => {
        const h = 1e-6 * Math.max(1, Math.abs(p[j]));
        const q = [...p];
        q[j] += h;
        const r2 = residuals(q);
        return r.map((ri, i) => (r2[i] - ri) / h);
      });
      // Normal equations: (JᵀJ + λ diag) δ = -Jᵀr  (J here is d(residual)/dp)
      const k = params.length;
      const A = Array.from({ length: k }, (_, a) => Array.from({ length: k }, (_, b) => J[a].reduce((s, v, i) => s + v * J[b][i], 0)));
      const g = Array.from({ length: k }, (_, a) => -J[a].reduce((s, v, i) => s + v * r[i], 0));
      let improved = false;
      for (let tries = 0; tries < 10; tries++) {
        const M = A.map((row, a) => row.map((v, b) => (a === b ? v * (1 + lambda) + 1e-12 : v)));
        const d = solve(M, g);
        if (!d) break;
        const q = p.map((v, j) => v + d[j]);
        const e2 = sse(q);
        if (e2 < err) {
          const rel = (err - e2) / (err || 1);
          p = q;
          err = e2;
          lambda = Math.max(lambda / 10, 1e-12);
          improved = true;
          if (rel < 1e-14) return p;
          break;
        }
        lambda *= 10;
      }
      if (!improved) break;
    }
    return p;
  }
}

function solve(A: number[][], b: number[]): number[] | null {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let piv = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[piv][c])) piv = r;
    if (Math.abs(M[piv][c]) < 1e-300) return null;
    [M[c], M[piv]] = [M[piv], M[c]];
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r][c] / M[c][c];
      for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  return M.map((row, i) => row[n] / M[i][i]);
}

// ---------------------------------------------------------------- formatting

/** Up to 10 significant digits, no trailing zeros; scientific outside 1e-6…1e12. */
export function formatNumber(n: number): string {
  if (Number.isNaN(n)) return 'undefined';
  if (!Number.isFinite(n)) return n > 0 ? '∞' : '-∞';
  if (n === 0 || Object.is(n, -0)) return '0';
  const a = Math.abs(n);
  if (a >= 1e12 || a < 1e-6) {
    const [m, e] = n.toExponential(6).split('e');
    return `${String(Number(m))}×10^${Number(e)}`;
  }
  const s = Number(n.toPrecision(10)).toString();
  return s.includes('e') ? n.toFixed(10).replace(/\.?0+$/, '') : s;
}

export function formatValue(v: V): string {
  if (typeof v === 'number') return formatNumber(v);
  if (v instanceof Pt) return `(${formatNumber(v.x)}, ${formatNumber(v.y)})`;
  const shown = v.slice(0, 50).map(formatValue).join(', ');
  return `[${shown}${v.length > 50 ? ', …' : ''}]`;
}

/** A fraction p/q close to n (|q| ≤ 10000), for the fraction toggle; null if none. */
export function asFraction(n: number): [number, number] | null {
  if (!Number.isFinite(n) || Number.isInteger(n)) return null;
  let [h0, h1, k0, k1] = [0, 1, 1, 0];
  let x = n;
  for (let i = 0; i < 20; i++) {
    const a = Math.floor(x);
    [h0, h1] = [h1, a * h1 + h0];
    [k0, k1] = [k1, a * k1 + k0];
    if (k1 > 10000) return null;
    if (Math.abs(h1 / k1 - n) < 1e-9 * Math.max(1, Math.abs(n))) return k1 === 1 ? null : [h1, k1];
    x = 1 / (x - a);
    if (!Number.isFinite(x)) break;
  }
  return null;
}
