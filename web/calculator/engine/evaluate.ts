import { BUILTINS, type Node, type RelOp } from './parse';

/** A point. Lists hold numbers or points; arithmetic broadcasts over lists. */
export class Pt {
  constructor(
    public x: number,
    public y: number,
  ) {}
}
export type V = number | Pt | V[];

export type Scope = Record<string, V>;
export type Compiled = (s: Scope) => V;

export interface Env {
  degrees: boolean;
  /** Resolves a global (defined variable or table column); undefined if not defined. */
  global: (name: string) => V | undefined;
  /** A user function's compiled body and parameter names. */
  fn: (name: string) => { params: string[]; body: Compiled } | undefined;
}

export class EvalError extends Error {}

const CONSTANTS: Record<string, number> = { pi: Math.PI, e: Math.E, tau: 2 * Math.PI };

// ---------------------------------------------------------------- broadcasting

function map1(a: V, f: (x: number) => number): V {
  if (typeof a === 'number') return f(a);
  if (Array.isArray(a)) return a.map((v) => map1(v, f));
  return NaN;
}

function map2(a: V, b: V, f: (x: number, y: number) => number, pt?: (a: V, b: V) => V): V {
  if (typeof a === 'number' && typeof b === 'number') return f(a, b);
  if (Array.isArray(a) || Array.isArray(b)) {
    const n = Array.isArray(a) && Array.isArray(b) ? Math.min(a.length, b.length) : Array.isArray(a) ? a.length : (b as V[]).length;
    const out: V[] = new Array(n);
    for (let i = 0; i < n; i++) out[i] = map2(Array.isArray(a) ? a[i] : a, Array.isArray(b) ? b[i] : b, f, pt);
    return out;
  }
  return pt ? pt(a, b) : NaN;
}

const ptOp = (op: '+' | '-' | '*' | '/') => (a: V, b: V): V => {
  if (a instanceof Pt && b instanceof Pt) {
    if (op === '+') return new Pt(a.x + b.x, a.y + b.y);
    if (op === '-') return new Pt(a.x - b.x, a.y - b.y);
    return NaN;
  }
  if (a instanceof Pt && typeof b === 'number') {
    if (op === '*') return new Pt(a.x * b, a.y * b);
    if (op === '/') return new Pt(a.x / b, a.y / b);
  }
  if (typeof a === 'number' && b instanceof Pt && op === '*') return new Pt(a * b.x, a * b.y);
  return NaN;
};

export const num = (v: V): number => (typeof v === 'number' ? v : NaN);
export const flat = (v: V): number[] => (Array.isArray(v) ? v.flatMap(flat) : typeof v === 'number' ? [v] : []);

function pow(a: number, b: number): number {
  // Odd roots of negatives: (-8)^(1/3) = -2, as students expect.
  if (a < 0 && !Number.isInteger(b)) {
    for (const q of [3, 5, 7, 9, 11]) {
      const p = Math.round(b * q);
      if (Math.abs(p / q - b) < 1e-12) return (Math.abs(p) % 2 === 1 ? -1 : 1) * Math.abs(a) ** b;
    }
    return NaN;
  }
  return a ** b;
}

function factorial(n: number): number {
  if (n < 0 || !Number.isInteger(n)) return gamma(n + 1);
  if (n > 170) return Infinity;
  let r = 1;
  for (let i = 2; i <= n; i++) r *= i;
  return r;
}

function gamma(z: number): number {
  if (z < 0.5) return Math.PI / (Math.sin(Math.PI * z) * gamma(1 - z));
  const g = 7;
  const c = [0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7];
  z -= 1;
  let x = c[0];
  for (let i = 1; i < g + 2; i++) x += c[i] / (z + i);
  const t = z + g + 0.5;
  return Math.sqrt(2 * Math.PI) * t ** (z + 0.5) * Math.exp(-t) * x;
}

const gcd2 = (a: number, b: number): number => {
  a = Math.abs(Math.round(a));
  b = Math.abs(Math.round(b));
  while (b) [a, b] = [b, a % b];
  return a;
};

function median(xs: number[]): number {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN);
function variance(xs: number[], sample: boolean): number {
  const n = xs.length;
  if (n < (sample ? 2 : 1)) return NaN;
  const m = mean(xs);
  return xs.reduce((a, x) => a + (x - m) ** 2, 0) / (sample ? n - 1 : n);
}
function quantile(xs: number[], p: number): number {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  const h = (s.length - 1) * p;
  const lo = Math.floor(h);
  return s[lo] + (h - lo) * ((s[Math.min(lo + 1, s.length - 1)] ?? s[lo]) - s[lo]);
}

/** Functions of whole lists (or of several arguments, treated as one list). */
const LIST_FNS: Record<string, (xs: number[], args: V[]) => V> = {
  mean,
  median,
  total: (xs) => xs.reduce((a, b) => a + b, 0),
  length: (xs) => xs.length,
  count: (xs) => xs.length,
  min: (xs) => (xs.length ? Math.min(...xs) : NaN),
  max: (xs) => (xs.length ? Math.max(...xs) : NaN),
  stdev: (xs) => Math.sqrt(variance(xs, true)),
  stdevp: (xs) => Math.sqrt(variance(xs, false)),
  var: (xs) => variance(xs, true),
  mad: (xs) => {
    const m = mean(xs);
    return mean(xs.map((x) => Math.abs(x - m)));
  },
  sort: (xs) => [...xs].sort((a, b) => a - b),
};

// ---------------------------------------------------------------- compile

export function compile(n: Node, env: Env): Compiled {
  const toRad = (x: number) => (env.degrees ? (x * Math.PI) / 180 : x);
  const fromRad = (x: number) => (env.degrees ? (x * 180) / Math.PI : x);

  switch (n.t) {
    case 'num': {
      const v = n.v;
      return () => v;
    }
    case 'var': {
      const name = n.name;
      return (s) => {
        const local = s[name];
        if (local !== undefined) return local;
        const g = env.global(name);
        if (g !== undefined) return g;
        if (name in CONSTANTS) return CONSTANTS[name];
        throw new EvalError(`Undefined: ${display(name)}`);
      };
    }
    case 'neg': {
      const a = compile(n.a, env);
      return (s) => {
        const v = a(s);
        return v instanceof Pt ? new Pt(-v.x, -v.y) : map1(v, (x) => -x);
      };
    }
    case 'fact': {
      const a = compile(n.a, env);
      return (s) => map1(a(s), factorial);
    }
    case 'pct': {
      const a = compile(n.a, env);
      return (s) => map1(a(s), (x) => x / 100);
    }
    case 'bin': {
      const a = compile(n.a, env);
      const b = compile(n.b, env);
      switch (n.op) {
        case '+': {
          const p = ptOp('+');
          return (s) => {
            const x = a(s), y = b(s);
            return typeof x === 'number' && typeof y === 'number' ? x + y : map2(x, y, (u, v) => u + v, p);
          };
        }
        case '-': {
          const p = ptOp('-');
          return (s) => {
            const x = a(s), y = b(s);
            return typeof x === 'number' && typeof y === 'number' ? x - y : map2(x, y, (u, v) => u - v, p);
          };
        }
        case '*': {
          const p = ptOp('*');
          return (s) => {
            const x = a(s), y = b(s);
            return typeof x === 'number' && typeof y === 'number' ? x * y : map2(x, y, (u, v) => u * v, p);
          };
        }
        case '/': {
          const p = ptOp('/');
          return (s) => {
            const x = a(s), y = b(s);
            return typeof x === 'number' && typeof y === 'number' ? x / y : map2(x, y, (u, v) => u / v, p);
          };
        }
        case '^':
          return (s) => {
            const x = a(s), y = b(s);
            return typeof x === 'number' && typeof y === 'number' ? pow(x, y) : map2(x, y, pow);
          };
      }
      break;
    }
    case 'point': {
      const [a, b] = n.items.map((m) => compile(m, env));
      return (s) => {
        const x = a(s), y = b(s);
        if (typeof x === 'number' && typeof y === 'number') return new Pt(x, y);
        return map2(x, y, () => NaN, (u, v) => (typeof u === 'number' && typeof v === 'number' ? new Pt(u, v) : NaN)) as V;
      };
    }
    case 'list': {
      const items = n.items.map((m) => compile(m, env));
      return (s) => items.map((f) => f(s));
    }
    case 'range': {
      const from = compile(n.from, env);
      const next = n.next ? compile(n.next, env) : null;
      const to = compile(n.to, env);
      return (s) => {
        const a = num(from(s));
        const b = num(to(s));
        const step = next ? num(next(s)) - a : b >= a ? 1 : -1;
        if (!Number.isFinite(a) || !Number.isFinite(b) || !step || Math.abs((b - a) / step) > 10000) throw new EvalError('Range is too long');
        const out: number[] = [];
        for (let x = a; step > 0 ? x <= b + 1e-9 : x >= b - 1e-9; x += step) out.push(Math.round(x * 1e10) / 1e10);
        return out;
      };
    }
    case 'index': {
      const a = compile(n.a, env);
      const i = compile(n.i, env);
      return (s) => {
        const l = a(s);
        const k = num(i(s));
        return Array.isArray(l) ? (l[Math.round(k) - 1] ?? NaN) : NaN;
      };
    }
    case 'cmp': {
      const items = n.items.map((m) => compile(m, env));
      const ops = n.ops;
      return (s) => {
        let prev = items[0](s);
        let ok: V = 1;
        for (let k = 0; k < ops.length; k++) {
          const cur = items[k + 1](s);
          const op = ops[k];
          const r = map2(prev, cur, (u, v) => (relHolds(op, u, v) ? 1 : 0));
          ok = map2(ok, r, (u, v) => (u && v ? 1 : 0));
          prev = cur;
        }
        return ok;
      };
    }
    case 'piece': {
      const cases = n.cases.map((c) => ({ cond: compile(c.cond, env), value: c.value ? compile(c.value, env) : null }));
      const otherwise = n.otherwise ? compile(n.otherwise, env) : null;
      return (s) => {
        for (const c of cases) {
          const ok = c.cond(s);
          if (typeof ok === 'number' ? ok : false) return c.value ? c.value(s) : 1;
        }
        return otherwise ? otherwise(s) : NaN;
      };
    }
    case 'deriv': {
      const a = compile(n.a, env);
      const v = n.v;
      return (s) => {
        const x0 = num(s[v] ?? env.global(v) ?? NaN);
        const h = 1e-5 * Math.max(1, Math.abs(x0));
        return (num(a({ ...s, [v]: x0 + h })) - num(a({ ...s, [v]: x0 - h }))) / (2 * h);
      };
    }
    case 'call':
      return compileCall(n, env, toRad, fromRad);
  }
  throw new EvalError('Unsupported expression');
}

function relHolds(op: RelOp, u: number, v: number): boolean {
  switch (op) {
    case '<': return u < v;
    case '>': return u > v;
    case '<=': return u <= v + 1e-12;
    case '>=': return u >= v - 1e-12;
    case '=': return Math.abs(u - v) < 1e-12;
  }
}

function compileCall(n: Extract<Node, { t: 'call' }>, env: Env, toRad: (x: number) => number, fromRad: (x: number) => number): Compiled {
  const args = n.args.map((a) => compile(a, env));
  const power = n.power ? compile(n.power, env) : null;
  const withPower = (f: Compiled): Compiled => (power ? (s) => map2(f(s), power(s), pow) : f);

  if (!BUILTINS.has(n.name)) {
    const name = n.name;
    const primes = n.primes ?? 0;
    const call = (s: Scope, xs: V[]): V => {
      const def = env.fn(name);
      if (!def) throw new EvalError(`Undefined function ${display(name)}`);
      if (def.params.length !== xs.length) throw new EvalError(`${display(name)} takes ${def.params.length} argument${def.params.length === 1 ? '' : 's'}`);
      const local: Scope = { ...s };
      def.params.forEach((p, i) => (local[p] = xs[i]));
      return def.body(local);
    };
    if (!primes) return withPower((s) => call(s, args.map((a) => a(s))));
    // f'(x), f''(x): central differences in the first argument.
    return withPower((s) => {
      const xs = args.map((a) => a(s));
      const d = (k: number, x: number): number => {
        const h = 1e-3 * Math.max(1, Math.abs(x));
        if (k === 0) return num(call(s, [x, ...xs.slice(1)]));
        return (d(k - 1, x + h) - d(k - 1, x - h)) / (2 * h);
      };
      return map1(xs[0], (x) => d(primes, x));
    });
  }

  const one = (f: (x: number) => number): Compiled => withPower((s) => map1(args[0](s), f));
  const listFn = LIST_FNS[n.name];
  if (listFn) {
    return withPower((s) => {
      const vs = args.map((a) => a(s));
      if (n.name === 'quantile') return quantile(flat(vs[0]), num(vs[1]));
      return listFn(vs.flatMap(flat), vs);
    });
  }
  if (n.name === 'quantile') return withPower((s) => quantile(flat(args[0](s)), num(args[1](s))));

  switch (n.name) {
    case 'sin': return one((x) => Math.sin(toRad(x)));
    case 'cos': return one((x) => Math.cos(toRad(x)));
    case 'tan': return one((x) => Math.tan(toRad(x)));
    case 'sec': return one((x) => 1 / Math.cos(toRad(x)));
    case 'csc': return one((x) => 1 / Math.sin(toRad(x)));
    case 'cot': return one((x) => 1 / Math.tan(toRad(x)));
    case 'arcsin': return one((x) => fromRad(Math.asin(x)));
    case 'arccos': return one((x) => fromRad(Math.acos(x)));
    case 'arctan':
      if (args.length === 2) return withPower((s) => map2(args[0](s), args[1](s), (y, x) => fromRad(Math.atan2(y, x))));
      return one((x) => fromRad(Math.atan(x)));
    case 'arcsec': return one((x) => fromRad(Math.acos(1 / x)));
    case 'arccsc': return one((x) => fromRad(Math.asin(1 / x)));
    case 'arccot': return one((x) => fromRad(Math.atan(1 / x)));
    case 'sinh': return one(Math.sinh);
    case 'cosh': return one(Math.cosh);
    case 'tanh': return one(Math.tanh);
    case 'ln': return one(Math.log);
    case 'exp': return one(Math.exp);
    case 'sqrt': return one(Math.sqrt);
    case 'abs': return withPower((s) => {
      const v = args[0](s);
      return v instanceof Pt ? Math.hypot(v.x, v.y) : map1(v, Math.abs);
    });
    case 'floor': return one(Math.floor);
    case 'ceil': return one(Math.ceil);
    case 'sign': return one(Math.sign);
    case 'log': {
      const base = n.base ? compile(n.base, env) : null;
      if (base) return withPower((s) => map2(args[0](s), base(s), (x, b) => Math.log(x) / Math.log(b)));
      return one(Math.log10);
    }
    case 'round':
      if (args.length === 2) return withPower((s) => map2(args[0](s), args[1](s), (x, d) => Math.round(x * 10 ** d) / 10 ** d));
      return one(Math.round);
    case 'nthroot':
      return withPower((s) => map2(args[0](s), args[1](s), (x, k) => (x < 0 && Math.round(k) % 2 === 1 ? -((-x) ** (1 / k)) : x ** (1 / k))));
    case 'mod': return withPower((s) => map2(args[0](s), args[1](s), (a, b) => ((a % b) + b) % b));
    case 'gcd': return withPower((s) => args.map((a) => a(s)).flatMap(flat).reduce(gcd2));
    case 'lcm': return withPower((s) => args.map((a) => a(s)).flatMap(flat).reduce((a, b) => Math.abs(a * b) / gcd2(a, b)));
    case 'nCr': return withPower((s) => map2(args[0](s), args[1](s), (a, b) => (b < 0 || b > a ? 0 : Math.round(factorial(a) / (factorial(b) * factorial(a - b))))));
    case 'nPr': return withPower((s) => map2(args[0](s), args[1](s), (a, b) => (b < 0 || b > a ? 0 : Math.round(factorial(a) / factorial(a - b)))));
  }
  throw new EvalError(`Unknown function ${n.name}`);
}

/** How a variable name reads in messages: x_1 → x₁. */
export function display(name: string): string {
  const sub = '₀₁₂₃₄₅₆₇₈₉';
  const [base, s] = name.split('_');
  const greek: Record<string, string> = { theta: 'θ', pi: 'π', alpha: 'α', beta: 'β', lambda: 'λ', mu: 'μ', sigma: 'σ', tau: 'τ', phi: 'φ', omega: 'ω', rho: 'ρ', delta: 'δ', gamma: 'γ', epsilon: 'ε' };
  return (greek[base] ?? base) + (s ? (/^\d+$/.test(s) ? [...s].map((d) => sub[Number(d)]).join('') : '_' + s) : '');
}
