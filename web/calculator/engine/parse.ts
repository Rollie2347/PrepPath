/**
 * Parser for the LaTeX that MathQuill produces (and the plain text a person would type), into an
 * AST the evaluator compiles. Covers what students use on the SAT/ACT calculator: arithmetic with
 * implicit multiplication, fractions, roots, powers, abs, functions (built-in and f(x) = …),
 * derivatives (f'(x), d/dx), points, lists and ranges, piecewise {cond: value, …}, restrictions,
 * relations (= < > ≤ ≥) and regressions (~).
 */

export type Node =
  | { t: 'num'; v: number }
  | { t: 'var'; name: string }
  | { t: 'neg'; a: Node }
  | { t: 'bin'; op: '+' | '-' | '*' | '/' | '^'; a: Node; b: Node }
  | { t: 'call'; name: string; args: Node[]; primes?: number; base?: Node; power?: Node }
  | { t: 'point'; items: Node[] }
  | { t: 'list'; items: Node[] }
  | { t: 'range'; from: Node; next?: Node; to: Node }
  | { t: 'fact'; a: Node }
  | { t: 'pct'; a: Node }
  | { t: 'deriv'; v: string; a: Node }
  | { t: 'cmp'; ops: RelOp[]; items: Node[] }
  | { t: 'piece'; cases: { cond: Node; value: Node | null }[]; otherwise: Node | null }
  | { t: 'index'; a: Node; i: Node };

export type RelOp = '=' | '<' | '>' | '<=' | '>=';

/** A whole expression line: an expression or a relation between expressions. */
export interface Statement {
  items: Node[];
  ops: (RelOp | '~')[];
}

export class ParseError extends Error {}

/** Built-in functions. */
export const BUILTINS = new Set([
  'sin', 'cos', 'tan', 'sec', 'csc', 'cot', 'arcsin', 'arccos', 'arctan', 'arcsec', 'arccsc', 'arccot',
  'sinh', 'cosh', 'tanh', 'ln', 'log', 'exp', 'sqrt', 'nthroot', 'abs', 'floor', 'ceil', 'round', 'sign',
  'mod', 'gcd', 'lcm', 'nCr', 'nPr', 'min', 'max', 'mean', 'median', 'total', 'length', 'stdev', 'stdevp',
  'var', 'mad', 'sort', 'quantile', 'count',
]);
/** Names MathQuill turns into operator names as they are typed. */
export const OPERATOR_NAMES = [...BUILTINS].filter((n) => n.length > 1 && n !== 'sqrt' && n !== 'nthroot');

const GREEK = new Set(['alpha', 'beta', 'gamma', 'delta', 'epsilon', 'theta', 'lambda', 'mu', 'pi', 'rho', 'sigma', 'tau', 'phi', 'omega']);

type Tok =
  | { k: 'num'; v: number }
  | { k: 'id'; v: string }
  | { k: 'fn'; v: string }
  | { k: 'op'; v: string }
  | { k: 'frac' }
  | { k: 'sqrt' };

// ---------------------------------------------------------------- tokens

function tokenize(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  const s = src;
  while (i < s.length) {
    const c = s[i];
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    if (/[0-9.]/.test(c)) {
      if (s.startsWith('...', i)) {
        out.push({ k: 'op', v: '...' });
        i += 3;
        continue;
      }
      const m = /^(\d+(?:\.(?!\.)\d*)?|\.\d+)/.exec(s.slice(i));
      if (!m) throw new ParseError('Bad number');
      out.push({ k: 'num', v: Number(m[1]) });
      i += m[1].length;
      continue;
    }
    if (c === '\\') {
      const m = /^\\([a-zA-Z]+|.)/.exec(s.slice(i));
      if (!m) throw new ParseError('Bad command');
      i += m[0].length;
      const cmd = m[1];
      switch (cmd) {
        case ' ': case ',': case ':': case ';': case '!': case 'quad': case 'qquad':
          continue;
        case 'left': case 'right': {
          // \left( \right| \left\{ … : the delimiter that follows is the real token.
          const d = /^\s*(\\\{|\\\}|\\\||\\langle|\\rangle|[()[\]|.])/.exec(s.slice(i));
          if (!d) throw new ParseError('Bad bracket');
          i += d[0].length;
          const v = d[1].replace(/^\\/, '');
          if (v === '.') continue;
          if (v === '|' || v === '||') out.push({ k: 'op', v: cmd === 'left' ? '|<' : '|>' });
          else out.push({ k: 'op', v: v === '{' ? '{{' : v === '}' ? '}}' : v });
          continue;
        }
        case '{': out.push({ k: 'op', v: '{{' }); continue;
        case '}': out.push({ k: 'op', v: '}}' }); continue;
        case '%': out.push({ k: 'op', v: '%' }); continue;
        case 'frac': case 'dfrac': case 'tfrac': out.push({ k: 'frac' }); continue;
        case 'sqrt': out.push({ k: 'sqrt' }); continue;
        case 'cdot': case 'times': case 'ast': out.push({ k: 'op', v: '*' }); continue;
        case 'div': out.push({ k: 'op', v: '/' }); continue;
        case 'le': case 'leq': case 'leqslant': out.push({ k: 'op', v: '<=' }); continue;
        case 'ge': case 'geq': case 'geqslant': out.push({ k: 'op', v: '>=' }); continue;
        case 'lt': out.push({ k: 'op', v: '<' }); continue;
        case 'gt': out.push({ k: 'op', v: '>' }); continue;
        case 'sim': out.push({ k: 'op', v: '~' }); continue;
        case 'ldots': case 'cdots': case 'dots': out.push({ k: 'op', v: '...' }); continue;
        case 'infty': out.push({ k: 'num', v: Infinity }); continue;
        case 'operatorname': case 'mathrm': case 'text': {
          const g = /^\s*\{([a-zA-Z]+)\}/.exec(s.slice(i));
          if (!g) throw new ParseError('Bad name');
          i += g[0].length;
          out.push(BUILTINS.has(g[1]) ? { k: 'fn', v: g[1] } : g[1].length === 1 ? { k: 'id', v: g[1] } : { k: 'fn', v: g[1] });
          continue;
        }
        default:
          if (BUILTINS.has(cmd)) out.push({ k: 'fn', v: cmd });
          else if (GREEK.has(cmd)) out.push({ k: 'id', v: cmd });
          else throw new ParseError(`Unknown command \\${cmd}`);
          continue;
      }
    }
    if (/[a-zA-Z]/.test(c)) {
      // Plain text: a known function name, then one letter at a time so "xy" is x·y.
      const rest = s.slice(i);
      const word =
        [...BUILTINS, ...GREEK].filter((w) => rest.startsWith(w)).sort((a, b) => b.length - a.length)[0] ?? null;
      if (word && word.length > 1) {
        out.push(BUILTINS.has(word) ? { k: 'fn', v: word } : { k: 'id', v: word });
        i += word.length;
      } else {
        out.push({ k: 'id', v: c });
        i++;
      }
      continue;
    }
    if (c === '<' || c === '>') {
      if (s[i + 1] === '=') {
        out.push({ k: 'op', v: c + '=' });
        i += 2;
      } else {
        out.push({ k: 'op', v: c });
        i++;
      }
      continue;
    }
    if ('≤≥'.includes(c)) {
      out.push({ k: 'op', v: c === '≤' ? '<=' : '>=' });
      i++;
      continue;
    }
    if (c === '×' || c === '·') { out.push({ k: 'op', v: '*' }); i++; continue; }
    if (c === '÷') { out.push({ k: 'op', v: '/' }); i++; continue; }
    if (c === '−' || c === '–') { out.push({ k: 'op', v: '-' }); i++; continue; }
    if (c === 'π') { out.push({ k: 'id', v: 'pi' }); i++; continue; }
    if (c === 'θ') { out.push({ k: 'id', v: 'theta' }); i++; continue; }
    if (c === '√') { out.push({ k: 'fn', v: 'sqrt' }); i++; continue; }
    if ('+-*/^_(),[]{}|=:!\'~%'.includes(c)) {
      out.push({ k: 'op', v: c });
      i++;
      continue;
    }
    throw new ParseError(`Unexpected "${c}"`);
  }
  return out;
}

// ---------------------------------------------------------------- parser

const REL = new Set(['=', '<', '>', '<=', '>=', '~']);

class Parser {
  i = 0;
  /** Depth of bare |…| groups, so a bare | inside one closes it. */
  bareAbs = 0;
  constructor(
    private toks: Tok[],
    private userFns: Set<string>,
  ) {}

  peek(o = 0): Tok | undefined {
    return this.toks[this.i + o];
  }
  isOp(v: string, o = 0) {
    const t = this.peek(o);
    return t?.k === 'op' && t.v === v;
  }
  eat(v: string) {
    if (!this.isOp(v)) throw new ParseError(this.peek() ? `Expected "${v}"` : 'Incomplete expression');
    this.i++;
  }
  done() {
    return this.i >= this.toks.length;
  }

  statement(): Statement {
    const items = [this.expr()];
    const ops: (RelOp | '~')[] = [];
    while (!this.done()) {
      const t = this.peek()!;
      if (t.k === 'op' && REL.has(t.v)) {
        this.i++;
        ops.push(t.v as RelOp | '~');
        items.push(this.expr());
      } else throw new ParseError(t.k === 'op' ? `Unexpected "${t.v}"` : 'Unexpected input');
    }
    return { items, ops };
  }

  /** A condition: a chain of comparisons (a < x < b) or a single expression. */
  condition(): Node {
    const items = [this.expr()];
    const ops: RelOp[] = [];
    while (true) {
      const t = this.peek();
      if (t?.k === 'op' && REL.has(t.v) && t.v !== '~') {
        this.i++;
        ops.push(t.v as RelOp);
        items.push(this.expr());
      } else break;
    }
    return ops.length ? { t: 'cmp', ops, items } : items[0];
  }

  expr(): Node {
    let a = this.term();
    while (this.isOp('+') || this.isOp('-')) {
      const op = (this.peek() as { v: '+' | '-' }).v;
      this.i++;
      a = { t: 'bin', op, a, b: this.term() };
    }
    return a;
  }

  term(): Node {
    let a = this.unary();
    while (true) {
      if (this.isOp('*') || this.isOp('/')) {
        const op = (this.peek() as { v: '*' | '/' }).v;
        this.i++;
        a = { t: 'bin', op, a, b: this.unary() };
      } else if (this.startsPrimary()) {
        a = { t: 'bin', op: '*', a, b: this.power() };
      } else return a;
    }
  }

  /** Implicit products only (the argument of "sin 2x"). */
  implicitProduct(): Node {
    let a = this.unary();
    while (this.startsPrimary()) a = { t: 'bin', op: '*', a, b: this.power() };
    return a;
  }

  startsPrimary(): boolean {
    const t = this.peek();
    if (!t) return false;
    if (t.k !== 'op') return true;
    return t.v === '(' || t.v === '[' || t.v === '{{' || t.v === '|<' || (t.v === '|' && this.bareAbs === 0);
  }

  unary(): Node {
    if (this.isOp('-')) {
      this.i++;
      return { t: 'neg', a: this.unary() };
    }
    if (this.isOp('+')) {
      this.i++;
      return this.unary();
    }
    return this.power();
  }

  power(): Node {
    const base = this.postfix();
    if (this.isOp('^')) {
      this.i++;
      const exp = this.script();
      return this.postfixOps({ t: 'bin', op: '^', a: base, b: exp });
    }
    return base;
  }

  /** The argument of ^ or _: a {group} or a single token (x^2, x^-1 in plain text). */
  script(): Node {
    if (this.isOp('{')) {
      this.i++;
      const e = this.condition();
      this.eat('}');
      return e;
    }
    if (this.isOp('-')) {
      this.i++;
      return { t: 'neg', a: this.script() };
    }
    if (this.isOp('(')) return this.primary();
    const t = this.peek();
    if (t?.k === 'num' || t?.k === 'id') {
      this.i++;
      return t.k === 'num' ? { t: 'num', v: t.v } : { t: 'var', name: t.v };
    }
    return this.primary();
  }

  postfix(): Node {
    return this.postfixOps(this.primary());
  }

  postfixOps(a: Node): Node {
    while (true) {
      if (this.isOp('!')) {
        this.i++;
        a = { t: 'fact', a };
      } else if (this.isOp('%')) {
        this.i++;
        a = { t: 'pct', a };
      } else if (this.isOp('[') && (a.t === 'var' || a.t === 'list')) {
        this.i++;
        const idx = this.expr();
        this.eat(']');
        a = { t: 'index', a, i: idx };
      } else return a;
    }
  }

  /** A subscript after a name: x_1, a_{12}. */
  subscript(): string {
    if (!this.isOp('_')) return '';
    this.i++;
    if (this.isOp('{')) {
      this.i++;
      let s = '';
      while (!this.isOp('}')) {
        const t = this.peek();
        if (!t) throw new ParseError('Incomplete subscript');
        if (t.k === 'num') s += String(t.v);
        else if (t.k === 'id' || t.k === 'fn') s += t.v;
        else throw new ParseError('Subscripts can only hold letters and digits');
        this.i++;
      }
      this.i++;
      return '_' + s;
    }
    const t = this.peek();
    if (t?.k === 'num' || t?.k === 'id') {
      this.i++;
      return '_' + String(t.v);
    }
    throw new ParseError('Incomplete subscript');
  }

  args(): Node[] {
    this.eat('(');
    if (this.isOp(')')) {
      this.i++;
      return [];
    }
    const out = [this.condition()];
    while (this.isOp(',')) {
      this.i++;
      out.push(this.condition());
    }
    this.eat(')');
    return out;
  }

  group(): Node {
    this.eat('{');
    const e = this.condition();
    this.eat('}');
    return e;
  }

  primary(): Node {
    const t = this.peek();
    if (!t) throw new ParseError('Incomplete expression');
    this.i++;
    if (t.k === 'num') return { t: 'num', v: t.v };
    if (t.k === 'frac') {
      // d/dx as an operator: \frac{d}{dx}(…)
      if (this.isOp('{') && this.peek(1)?.k === 'id' && (this.peek(1) as { v: string }).v === 'd' && this.isOp('}', 2) &&
        this.isOp('{', 3) && (this.peek(4) as { v?: string })?.v === 'd' && this.peek(5)?.k === 'id' && this.isOp('}', 6)) {
        const v = (this.peek(5) as { v: string }).v;
        this.i += 7;
        return { t: 'deriv', v, a: this.implicitProduct() };
      }
      const a = this.group();
      const b = this.group();
      return { t: 'bin', op: '/', a, b };
    }
    if (t.k === 'sqrt') {
      if (this.isOp('[')) {
        this.i++;
        const n = this.expr();
        this.eat(']');
        return { t: 'call', name: 'nthroot', args: [this.group(), n] };
      }
      return { t: 'call', name: 'sqrt', args: [this.isOp('{') ? this.group() : this.isOp('(') ? this.args()[0] : this.power()] };
    }
    if (t.k === 'fn') return this.builtinCall(t.v);
    if (t.k === 'id') {
      const name = t.v + this.subscript();
      if (this.userFns.has(name)) {
        let primes = 0;
        while (this.isOp("'")) {
          this.i++;
          primes++;
        }
        if (this.isOp('(')) return { t: 'call', name, args: this.args(), primes };
        if (primes) throw new ParseError(`Use ${name}'(x)`);
      }
      return { t: 'var', name };
    }
    // operators that open something
    switch (t.v) {
      case '(': {
        const items = [this.condition()];
        while (this.isOp(',')) {
          this.i++;
          items.push(this.condition());
        }
        this.eat(')');
        if (items.length === 1) return items[0];
        if (items.length === 2) return { t: 'point', items };
        throw new ParseError('Points have two coordinates');
      }
      case '[': {
        if (this.isOp(']')) {
          this.i++;
          return { t: 'list', items: [] };
        }
        const items = [this.expr()];
        while (this.isOp(',')) {
          this.i++;
          if (this.isOp('...')) {
            this.i++;
            if (this.isOp(',')) this.i++;
            const to = this.expr();
            this.eat(']');
            if (items.length > 2) throw new ParseError('Write ranges as [1...10] or [1,3,...,11]');
            return { t: 'range', from: items[0], next: items[1], to };
          }
          items.push(this.expr());
        }
        if (this.isOp('...')) {
          this.i++;
          const to = this.expr();
          this.eat(']');
          return { t: 'range', from: items[0], to };
        }
        this.eat(']');
        return { t: 'list', items };
      }
      case '{{': {
        const cases: { cond: Node; value: Node | null }[] = [];
        let otherwise: Node | null = null;
        if (this.isOp('}}')) {
          this.i++;
          return { t: 'piece', cases, otherwise: { t: 'num', v: 1 } };
        }
        while (true) {
          const cond = this.condition();
          if (this.isOp(':')) {
            this.i++;
            cases.push({ cond, value: this.expr() });
          } else if (cond.t === 'cmp') cases.push({ cond, value: null });
          else {
            otherwise = cond;
            if (!this.isOp('}}')) throw new ParseError('The "otherwise" value goes last');
          }
          if (this.isOp(',')) {
            this.i++;
            continue;
          }
          this.eat('}}');
          return { t: 'piece', cases, otherwise };
        }
      }
      case '|<': {
        const e = this.expr();
        this.eat('|>');
        return { t: 'call', name: 'abs', args: [e] };
      }
      case '|': {
        this.bareAbs++;
        const e = this.expr();
        this.bareAbs--;
        this.eat('|');
        return { t: 'call', name: 'abs', args: [e] };
      }
      case '{': {
        const e = this.condition();
        this.eat('}');
        return e;
      }
    }
    throw new ParseError(t.v === ')' || t.v === '}}' || t.v === ']' ? 'Unbalanced brackets' : `Unexpected "${t.v}"`);
  }

  builtinCall(name: string): Node {
    let base: Node | undefined;
    let power: Node | undefined;
    if (name === 'log' && this.isOp('_')) {
      this.i++;
      base = this.script();
    }
    if (this.isOp('^')) {
      this.i++;
      power = this.script();
    }
    // sin^{-1} is arcsin
    if (power && power.t === 'neg' && power.a.t === 'num' && power.a.v === 1 && /^(sin|cos|tan|sec|csc|cot)$/.test(name)) {
      name = 'arc' + name;
      power = undefined;
    }
    const args = this.isOp('(') ? this.args() : [this.implicitProduct()];
    return { t: 'call', name, args, base, power };
  }
}

/** Names that the lines define as functions: f(x) = …, g(a, b) = …. */
export function functionNames(latexLines: string[]): Set<string> {
  const out = new Set<string>();
  for (const l of latexLines) {
    const m = /^\s*([a-zA-Z](?:_(?:\{[a-zA-Z0-9]+\}|[a-zA-Z0-9]))?)\s*(?:\\left)?\(([^=]*?)(?:\\right)?\)\s*=/.exec(l);
    if (!m) continue;
    const name = m[1].replace(/[{}]/g, '');
    if (name === 'x' || name === 'y') continue;
    const params = m[2].split(',').map((p) => p.trim());
    if (params.every((p) => /^[a-zA-Z](?:_\{?[a-zA-Z0-9]+\}?)?$|^\\theta$/.test(p))) out.add(name);
  }
  return out;
}

export function parseStatement(src: string, userFns: Set<string> = new Set()): Statement {
  const toks = tokenize(src);
  if (!toks.length) return { items: [], ops: [] };
  const p = new Parser(toks, userFns);
  return p.statement();
}

export function parseExpr(src: string, userFns: Set<string> = new Set()): Node {
  const s = parseStatement(src, userFns);
  if (s.ops.length || !s.items.length) throw new ParseError('Expected an expression');
  return s.items[0];
}

/** Free variable names in an AST (not bound function parameters). */
export function freeVars(n: Node, out = new Set<string>()): Set<string> {
  switch (n.t) {
    case 'var': out.add(n.name); break;
    case 'neg': case 'fact': case 'pct': freeVars(n.a, out); break;
    case 'bin': freeVars(n.a, out); freeVars(n.b, out); break;
    case 'call': n.args.forEach((a) => freeVars(a, out)); if (n.base) freeVars(n.base, out); if (n.power) freeVars(n.power, out); break;
    case 'point': case 'list': n.items.forEach((a) => freeVars(a, out)); break;
    case 'range': freeVars(n.from, out); if (n.next) freeVars(n.next, out); freeVars(n.to, out); break;
    case 'deriv': freeVars(n.a, out); out.add(n.v); break;
    case 'cmp': n.items.forEach((a) => freeVars(a, out)); break;
    case 'piece': n.cases.forEach((c) => { freeVars(c.cond, out); if (c.value) freeVars(c.value, out); }); if (n.otherwise) freeVars(n.otherwise, out); break;
    case 'index': freeVars(n.a, out); freeVars(n.i, out); break;
  }
  return out;
}

/** User functions an AST calls. */
export function calledFns(n: Node, out = new Set<string>()): Set<string> {
  const walk = (m: Node) => {
    if (m.t === 'call' && !BUILTINS.has(m.name)) out.add(m.name);
    for (const c of children(m)) walk(c);
  };
  walk(n);
  return out;
}

function children(n: Node): Node[] {
  switch (n.t) {
    case 'num': case 'var': return [];
    case 'neg': case 'fact': case 'pct': case 'deriv': return [n.a];
    case 'bin': return [n.a, n.b];
    case 'call': return [...n.args, ...(n.base ? [n.base] : []), ...(n.power ? [n.power] : [])];
    case 'point': case 'list': return n.items;
    case 'range': return [n.from, ...(n.next ? [n.next] : []), n.to];
    case 'cmp': return n.items;
    case 'piece': return [...n.cases.flatMap((c) => (c.value ? [c.cond, c.value] : [c.cond])), ...(n.otherwise ? [n.otherwise] : [])];
    case 'index': return [n.a, n.i];
  }
}

/**
 * Plain typed text (y = x^2 - 6x, sin(30), sqrt(x+1)) as LaTeX MathQuill displays properly.
 * Used for expressions preloaded from lesson cards.
 */
export function plainToLatex(s: string): string {
  let out = '';
  let i = 0;
  const readGroup = (): string => {
    // after ^ : a (…) group, a number, or one letter
    if (s[i] === '(') {
      let depth = 0;
      const start = i;
      for (; i < s.length; i++) {
        if (s[i] === '(') depth++;
        else if (s[i] === ')' && --depth === 0) break;
      }
      const inner = s.slice(start + 1, i);
      i++;
      return plainToLatex(inner);
    }
    const m = /^-?(\d+\.?\d*|[a-zA-Z])/.exec(s.slice(i));
    if (!m) return '';
    i += m[0].length;
    return m[0];
  };
  while (i < s.length) {
    const rest = s.slice(i);
    const fn = /^(sqrt|arcsin|arccos|arctan|sin|cos|tan|ln|log|abs)\s*\(/.exec(rest);
    if (fn) {
      i += fn[0].length - 1;
      const inner = readGroupParen();
      if (fn[1] === 'sqrt') out += `\\sqrt{${inner}}`;
      else if (fn[1] === 'abs') out += `\\left|${inner}\\right|`;
      else out += `\\${fn[1]}\\left(${inner}\\right)`;
      continue;
    }
    if (rest.startsWith('pi')) {
      out += '\\pi ';
      i += 2;
      continue;
    }
    const c = s[i];
    if (c === '^') {
      i++;
      out += `^{${readGroup()}}`;
      continue;
    }
    if (c === '(') {
      const inner = readGroupParen();
      out += `\\left(${inner}\\right)`;
      continue;
    }
    if (c === '*') out += '\\cdot ';
    else if (c === '<' && s[i + 1] === '=') {
      out += '\\le ';
      i++;
    } else if (c === '>' && s[i + 1] === '=') {
      out += '\\ge ';
      i++;
    } else if (c !== ' ') out += c;
    i++;
  }
  return out;

  function readGroupParen(): string {
    let depth = 0;
    const start = i;
    for (; i < s.length; i++) {
      if (s[i] === '(') depth++;
      else if (s[i] === ')' && --depth === 0) break;
    }
    const inner = s.slice(start + 1, i);
    i++;
    return plainToLatex(inner);
  }
}
