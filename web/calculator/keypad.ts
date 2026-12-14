/**
 * On-screen math keypad (the system keyboard never opens). Three pages: numbers and operators,
 * letters, and functions. Keys act on the focused MathQuill field through `run`.
 */
export type KeyAction =
  | { write: string }
  | { cmd: string }
  | { type: string }
  | { key: string }
  | { special: 'enter' | 'backspace' | 'hide' | 'shift' | 'page'; page?: Page };

type Page = '123' | 'abc' | 'func';
interface Key {
  label: string;
  act: KeyAction;
  span?: number;
  cls?: string;
}

const t = (label: string, type = label, cls?: string): Key => ({ label, act: { type }, cls });
const fn = (label: string, name: string): Key => ({ label, act: { type: name + '(' }, cls: 'fn' });
const BACK: Key = { label: '⌫', act: { special: 'backspace' }, cls: 'op' };
const ENTER: Key = { label: '↵', act: { special: 'enter' }, cls: 'enter' };

const NUM: Key[][] = [
  [t('x', 'x', 'var'), t('y', 'y', 'var'), { label: 'a<sup>2</sup>', act: { write: '^2' } }, { label: 'a<sup>b</sup>', act: { cmd: '^' } }, t('7', '7', 'num'), t('8', '8', 'num'), t('9', '9', 'num'), { label: '÷', act: { type: '/' }, cls: 'op' }],
  [t('('), t(')'), t('<'), t('>'), t('4', '4', 'num'), t('5', '5', 'num'), t('6', '6', 'num'), { label: '×', act: { cmd: '\\cdot' }, cls: 'op' }],
  [{ label: '|a|', act: { type: '|' } }, t(','), { label: '≤', act: { cmd: '\\le' } }, { label: '≥', act: { cmd: '\\ge' } }, t('1', '1', 'num'), t('2', '2', 'num'), t('3', '3', 'num'), { label: '−', act: { type: '-' }, cls: 'op' }],
  [{ label: 'a<sub>b</sub>', act: { cmd: '_' } }, { label: '√', act: { cmd: '\\sqrt' } }, { label: 'π', act: { cmd: '\\pi' } }, { label: '~', act: { cmd: '\\sim' } }, t('0', '0', 'num'), t('.', '.', 'num'), t('=', '=', 'op'), t('+', '+', 'op')],
  [{ label: '←', act: { key: 'Left' }, cls: 'op' }, { label: '→', act: { key: 'Right' }, cls: 'op' }, { label: 'θ', act: { cmd: '\\theta' } }, t('!'), { ...BACK, span: 2 }, { ...ENTER, span: 2 }],
];

const letters = (s: string) => [...s].map((c) => t(c, c, 'letter'));
const ABC: Key[][] = [
  letters('qwertyuiop'),
  [...letters('asdfghjkl'), { label: 'θ', act: { cmd: '\\theta' } }],
  [{ label: '⇧', act: { special: 'shift' }, cls: 'op shift' }, ...letters('zxcvbnm'), { ...BACK, span: 2 }],
  [{ label: 'a<sub>b</sub>', act: { cmd: '_' } }, t('['), t('{'), t(':'), t('%'), t('!'), t("'"), t('~', '~'), { ...ENTER, span: 2 }],
];

const FUNC: { title: string; keys: Key[] }[] = [
  { title: 'Trig', keys: [fn('sin', 'sin'), fn('cos', 'cos'), fn('tan', 'tan'), fn('csc', 'csc'), fn('sec', 'sec'), fn('cot', 'cot'), fn('sin<sup>−1</sup>', 'arcsin'), fn('cos<sup>−1</sup>', 'arccos'), fn('tan<sup>−1</sup>', 'arctan')] },
  {
    title: 'Statistics',
    keys: [fn('mean', 'mean'), fn('median', 'median'), fn('min', 'min'), fn('max', 'max'), fn('stdev', 'stdev'), fn('stdevp', 'stdevp'), fn('var', 'var'), fn('total', 'total'), fn('length', 'length'), fn('quantile', 'quantile'), fn('nCr', 'nCr'), fn('nPr', 'nPr')],
  },
  {
    title: 'Functions',
    keys: [
      fn('ln', 'ln'),
      fn('log', 'log'),
      { label: 'log<sub>a</sub>', act: { write: '\\log_{}' }, cls: 'fn' },
      { label: 'e<sup>x</sup>', act: { write: 'e^{}' }, cls: 'fn' },
      { label: '<sup>n</sup>√', act: { cmd: '\\nthroot' }, cls: 'fn' },
      fn('abs', 'abs'),
      fn('floor', 'floor'),
      fn('ceil', 'ceil'),
      fn('round', 'round'),
      fn('mod', 'mod'),
      fn('gcd', 'gcd'),
      fn('lcm', 'lcm'),
      { label: 'd/dx', act: { write: '\\frac{d}{dx}' }, cls: 'fn' },
      { label: "f′", act: { type: "'" }, cls: 'fn' },
      { label: 'x!', act: { type: '!' }, cls: 'fn' },
      { label: '%', act: { type: '%' }, cls: 'fn' },
    ],
  },
];

export class Keypad {
  readonly el: HTMLElement;
  private body: HTMLElement;
  private page: Page = '123';
  private shift = false;
  private tabs = new Map<Page, HTMLElement>();

  constructor(private run: (a: KeyAction) => void) {
    this.el = document.createElement('div');
    this.el.className = 'keypad';
    const bar = document.createElement('div');
    bar.className = 'kp-bar';
    for (const [p, label] of [['123', '123'], ['abc', 'ABC'], ['func', 'functions']] as [Page, string][]) {
      const b = document.createElement('button');
      b.className = 'kp-tab';
      b.textContent = label;
      this.press(b, () => this.show(p));
      this.tabs.set(p, b);
      bar.appendChild(b);
    }
    const spacer = document.createElement('div');
    spacer.style.flex = '1';
    bar.appendChild(spacer);
    const hide = document.createElement('button');
    hide.className = 'kp-hide';
    hide.setAttribute('aria-label', 'Hide keypad');
    hide.innerHTML = '<svg width="22" height="22" viewBox="0 0 24 24"><path d="M6 9l6 6 6-6" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>';
    this.press(hide, () => this.run({ special: 'hide' }));
    bar.appendChild(hide);
    this.el.appendChild(bar);
    this.body = document.createElement('div');
    this.body.className = 'kp-body';
    this.el.appendChild(this.body);
    this.show('123');
  }

  /** Acts on touch down and keeps focus in the math field (no blur, no delay). */
  private press(b: HTMLElement, f: () => void, repeat = false) {
    let timer = 0;
    const stop = () => {
      clearTimeout(timer);
      clearInterval(timer);
      b.classList.remove('down');
    };
    b.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      b.classList.add('down');
      f();
      if (repeat) timer = window.setTimeout(() => (timer = window.setInterval(f, 70)), 420);
    });
    b.addEventListener('pointerup', stop);
    b.addEventListener('pointercancel', stop);
    b.addEventListener('pointerleave', stop);
    b.addEventListener('mousedown', (e) => e.preventDefault());
  }

  private show(p: Page) {
    this.page = p;
    for (const [k, b] of this.tabs) b.classList.toggle('on', k === p);
    this.body.innerHTML = '';
    if (p === 'func') {
      const wrap = document.createElement('div');
      wrap.className = 'kp-func';
      for (const g of FUNC) {
        const h = document.createElement('div');
        h.className = 'kp-group';
        h.textContent = g.title;
        wrap.appendChild(h);
        const grid = document.createElement('div');
        grid.className = 'kp-grid';
        grid.style.gridTemplateColumns = 'repeat(4, 1fr)';
        for (const k of g.keys) grid.appendChild(this.key(k));
        wrap.appendChild(grid);
      }
      this.body.appendChild(wrap);
      const foot = document.createElement('div');
      foot.className = 'kp-grid';
      foot.style.gridTemplateColumns = 'repeat(4, 1fr)';
      for (const k of [{ label: '←', act: { key: 'Left' }, cls: 'op' }, { label: '→', act: { key: 'Right' }, cls: 'op' }, BACK, ENTER] as Key[]) foot.appendChild(this.key(k));
      this.body.appendChild(foot);
      return;
    }
    const rows = p === '123' ? NUM : ABC;
    const cols = p === '123' ? 8 : 10;
    const grid = document.createElement('div');
    grid.className = 'kp-grid' + (p === '123' ? ' kp-num' : '');
    grid.style.gridTemplateColumns = `repeat(${cols}, 1fr)`;
    for (const row of rows) for (const k of row) grid.appendChild(this.key(k));
    this.body.appendChild(grid);
  }

  private key(k: Key): HTMLElement {
    const b = document.createElement('button');
    b.className = 'key ' + (k.cls ?? '');
    if (k.span) b.style.gridColumn = `span ${k.span}`;
    const upper = this.shift && k.cls === 'letter';
    b.innerHTML = upper ? k.label.toUpperCase() : k.label;
    if ('special' in k.act && k.act.special === 'shift' && this.shift) b.classList.add('on');
    const act = k.act;
    this.press(
      b,
      () => {
        if ('special' in act && act.special === 'shift') {
          this.shift = !this.shift;
          this.show(this.page);
          return;
        }
        if (upper && 'type' in act) {
          this.run({ type: act.type.toUpperCase() });
          this.shift = false;
          this.show(this.page);
          return;
        }
        this.run(act);
      },
      'special' in act && act.special === 'backspace',
    );
    return b;
  }
}
