import { plainToLatex } from './engine/parse';
import { COLORS, emptyDoc, type CalcDoc, type CalcInit, type CalcMessage } from './types';
import { Calculator } from './ui';

declare global {
  interface Window {
    CALC_INIT?: CalcInit;
    ReactNativeWebView?: { postMessage: (s: string) => void };
  }
}

const init: CalcInit = window.CALC_INIT ?? { doc: null, dark: false };
let doc: CalcDoc = init.doc ?? emptyDoc();
if (init.preload?.length) {
  // Lesson "Try it": load the card's expressions, keeping the user's settings and view.
  doc = {
    ...doc,
    view: null,
    items: init.preload.map((text, i) => ({
      type: 'expr',
      id: `p${i}${Date.now().toString(36)}`,
      latex: plainToLatex(text),
      color: COLORS[i % COLORS.length],
      hidden: false,
      lineStyle: 'solid',
    })),
  };
}

const post = (d: CalcDoc) => {
  const msg: CalcMessage = { type: 'state', doc: d };
  window.ReactNativeWebView?.postMessage(JSON.stringify(msg));
};

const calc = new Calculator(document.getElementById('app')!, doc, post);
calc.setDark(init.dark);
// Save right away so a preload replaces the stored expressions even if nothing is edited.
post(calc.doc);
