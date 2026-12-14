import type { CalcDoc } from '../../web/calculator/types';

/**
 * Calculator state lives for the app session, so expressions survive closing the sheet mid-lesson.
 * The calculator page (assets/web/calculator.html) owns the document and posts every change back.
 */
export interface CalcState {
  doc: CalcDoc | null;
  /** Plain-text expressions to load on the next open (a lesson card's "Try it"). */
  preload: string[] | null;
}

let state: CalcState = { doc: null, preload: null };

export const getCalc = (): CalcState => state;

export function saveCalcDoc(doc: CalcDoc) {
  state = { doc, preload: null };
}

export function preloadCalc(lines: string[]) {
  state = { ...state, preload: lines };
}
