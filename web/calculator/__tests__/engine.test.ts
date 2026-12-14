import { analyze, asFraction, formatNumber } from '../engine/analyze';
import { compile, num, type Env } from '../engine/evaluate';
import { parseExpr, plainToLatex } from '../engine/parse';
import { COLORS, emptyDoc, type CalcDoc, type Item } from '../types';

const env: Env = { degrees: false, global: () => undefined, fn: () => undefined };
const ev = (latex: string, scope = {}) => num(compile(parseExpr(latex), env)(scope));

let n = 0;
const expr = (latex: string, extra: Partial<Item> = {}): Item =>
  ({ type: 'expr', id: `e${n++}`, latex, color: COLORS[0], hidden: false, lineStyle: 'solid', ...extra }) as Item;
const docOf = (...items: Item[]): CalcDoc => ({ ...emptyDoc(), items });

describe('latex parsing and evaluation', () => {
  test.each([
    ['2+3\\cdot4', 14],
    ['\\frac{1}{2}+\\frac{3}{4}', 1.25],
    ['2^{10}', 1024],
    ['-3^2', -9],
    ['\\left(-3\\right)^2', 9],
    ['\\sqrt{16}', 4],
    ['\\sqrt[3]{-8}', -2],
    ['\\left|-5\\right|', 5],
    ['3!', 6],
    ['50\\%\\cdot 80', 40],
    ['\\log_{2}\\left(8\\right)', 3],
    ['\\log\\left(1000\\right)', 3],
    ['\\ln\\left(e\\right)', 1],
    ['2\\pi', 2 * Math.PI],
    ['\\operatorname{mean}\\left(1,2,3,10\\right)', 4],
    ['\\operatorname{median}\\left(\\left[5,1,3,2\\right]\\right)', 2.5],
    ['\\operatorname{nCr}\\left(5,2\\right)', 10],
    ['\\operatorname{total}\\left(\\left[1...4\\right]\\right)', 10],
    ['\\sin^{2}\\left(1\\right)+\\cos^{2}\\left(1\\right)', 1],
    ['\\sin^{-1}\\left(1\\right)', Math.PI / 2],
    ['\\left(-8\\right)^{\\frac{1}{3}}', -2],
  ])('%s = %d', (latex, want) => expect(ev(latex)).toBeCloseTo(want, 9));

  test('implicit multiplication and sin without parens', () => {
    expect(ev('2x^2+3x', { x: 2 })).toBe(14);
    expect(ev('x\\left(x+1\\right)', { x: 3 })).toBe(12);
    expect(ev('\\sin 2x', { x: Math.PI / 4 })).toBeCloseTo(1);
  });

  test('degree mode', () => {
    const d: Env = { ...env, degrees: true };
    expect(num(compile(parseExpr('\\sin\\left(30\\right)'), d)({}))).toBeCloseTo(0.5);
    expect(num(compile(parseExpr('\\arctan\\left(1\\right)'), d)({}))).toBeCloseTo(45);
  });

  test('plain text from lesson cards becomes LaTeX that parses the same', () => {
    for (const [plain, x, want] of [
      ['y = 2(x + 3)^2 - 5', 1, 27],
      ['y = (x + 4)^2 - (x^2 - 3x + 2)', 2, 36],
      ['y = sqrt(x) + abs(x - 9)', 4, 7],
    ] as const) {
      const latex = plainToLatex(plain);
      expect(ev(latex.split('=')[1], { x })).toBeCloseTo(want);
    }
    expect(plainToLatex('sin(30)')).toBe('\\sin\\left(30\\right)');
  });
});

describe('analysis', () => {
  test('sliders, definitions and values', () => {
    const a = expr('a=3');
    const b = expr('b=2a');
    const c = expr('a+b');
    const r = analyze(docOf(a, b, c));
    expect(r.rows[a.id].slider).toEqual({ name: 'a', value: 3 });
    expect(r.rows[b.id].value).toBe(6);
    expect(r.rows[c.id].value).toBe(9);
  });

  test('undefined variables offer sliders', () => {
    const l = expr('y=mx+b');
    expect(analyze(docOf(l)).rows[l.id].missing?.sort()).toEqual(['b', 'm']);
  });

  test('graph kinds', () => {
    const kinds = (latex: string) => analyze(docOf(expr(latex))).graphs.map((g) => g.kind);
    expect(kinds('y=x^2')).toEqual(['fx']);
    expect(kinds('x^2')).toEqual(['fx']);
    expect(kinds('x=3')).toEqual(['fy']);
    expect(kinds('x=y^2')).toEqual(['fy']);
    expect(kinds('x^2+y^2=25')).toEqual(['implicit']);
    expect(kinds('y>2x+1')).toEqual(['shadeY', 'fx']);
    expect(kinds('x^2+y^2<4')).toEqual(['region', 'implicit']);
    expect(kinds('\\left(1,2\\right)')).toEqual(['points']);
    expect(kinds('\\left(\\cos t,\\sin t\\right)')).toEqual(['param']);
    expect(kinds('r=2\\theta')).toEqual(['polar']);
    expect(kinds('y=\\left[1,2,3\\right]x')).toEqual(['fx', 'fx', 'fx']);
  });

  test('functions, derivatives and restrictions', () => {
    const f = expr('f\\left(x\\right)=x^{2}-6x-16');
    const v = expr("f'\\left(5\\right)");
    const w = expr('f\\left(8\\right)');
    const res = analyze(docOf(f, v, w, expr('y=x\\left\\{0<x<3\\right\\}')));
    expect(res.rows[v.id].value).toBeCloseTo(4, 6);
    expect(res.rows[w.id].value).toBe(0);
    const restricted = res.graphs[1] as { f: (x: number) => number };
    expect(restricted.f(1)).toBe(1);
    expect(restricted.f(5)).toBeNaN();
  });

  test('table data and linear regression', () => {
    const table: Item = {
      type: 'table',
      id: 't1',
      columns: [
        { latex: 'x_1', values: ['1', '2', '3', '4', ''], color: COLORS[0], hidden: false },
        { latex: 'y_1', values: ['3', '5', '7', '9', ''], color: COLORS[1], hidden: false },
      ],
    };
    const reg = expr('y_1\\sim mx_1+b');
    const use = expr('m+b');
    const res = analyze(docOf(table, reg, use));
    const params = Object.fromEntries(res.rows[reg.id].regression!.params);
    expect(params.m).toBeCloseTo(2, 6);
    expect(params.b).toBeCloseTo(1, 6);
    expect(res.rows[reg.id].regression!.r2).toBeCloseTo(1, 6);
    expect(res.rows[use.id].value).toBeCloseTo(3, 6);
    expect(res.graphs.find((g) => g.kind === 'points')).toBeTruthy();
  });

  test('exponential regression', () => {
    const xs = [0, 1, 2, 3, 4];
    const table: Item = {
      type: 'table',
      id: 't2',
      columns: [
        { latex: 'x_1', values: xs.map(String), color: COLORS[0], hidden: false },
        { latex: 'y_1', values: xs.map((x) => String(5 * 1.5 ** x)), color: COLORS[1], hidden: false },
      ],
    };
    const reg = expr('y_1\\sim ab^{x_1}');
    const p = Object.fromEntries(analyze(docOf(table, reg)).rows[reg.id].regression!.params);
    expect(p.a).toBeCloseTo(5, 4);
    expect(p.b).toBeCloseTo(1.5, 4);
  });

  test('errors are per row', () => {
    const bad = expr('2+');
    const twice1 = expr('a=1');
    const twice2 = expr('a=2');
    const res = analyze(docOf(bad, twice1, twice2));
    expect(res.rows[bad.id].error).toBeTruthy();
    expect(res.rows[twice1.id].error).toMatch(/more than once/);
  });
});

test('formatting', () => {
  expect(formatNumber(1 / 3)).toBe('0.3333333333');
  expect(formatNumber(2.5)).toBe('2.5');
  expect(formatNumber(1e15)).toBe('1×10^15');
  expect(asFraction(0.375)).toEqual([3, 8]);
  expect(asFraction(Math.PI)).toBeNull();
});
