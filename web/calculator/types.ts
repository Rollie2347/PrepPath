/**
 * The calculator's saved state. The web page owns it; the app keeps the latest copy (posted on
 * every change) so expressions survive closing the calculator mid-lesson.
 */
export type LineStyle = 'solid' | 'dashed' | 'dotted';

export interface SliderSpec {
  min: number;
  max: number;
  step: number;
}

export interface ExprItem {
  type: 'expr';
  id: string;
  latex: string;
  color: string;
  hidden: boolean;
  lineStyle: LineStyle;
  slider?: SliderSpec;
  /** Parameter range for parametric curves (t) and polar curves (θ), as LaTeX. */
  domain?: { min: string; max: string };
}

export interface TableColumn {
  latex: string;
  values: string[];
  color: string;
  hidden: boolean;
}

export interface TableItem {
  type: 'table';
  id: string;
  columns: TableColumn[];
}

export type Item = ExprItem | TableItem;

/** Graph center and zoom: math units per CSS pixel (the same on both axes). */
export interface GraphView {
  cx: number;
  cy: number;
  scale: number;
}

export interface CalcDoc {
  items: Item[];
  degrees: boolean;
  /** null: the home view (x from -10 to 10 across the graph). */
  view: GraphView | null;
  grid: boolean;
  axisNumbers: boolean;
}

/** The colors new expressions cycle through. */
export const COLORS = ['#c74440', '#2d70b3', '#388c46', '#6042a6', '#fa7e19', '#000000'];

export function emptyDoc(): CalcDoc {
  return { items: [], degrees: false, view: null, grid: true, axisNumbers: true };
}

/** Messages the page posts to the app. */
export type CalcMessage = { type: 'state'; doc: CalcDoc };

/** What the app injects before the page loads (window.CALC_INIT). */
export interface CalcInit {
  doc: CalcDoc | null;
  /** Plain-text expressions to load instead of the saved ones (lesson "Try it" examples). */
  preload?: string[];
  dark: boolean;
}
