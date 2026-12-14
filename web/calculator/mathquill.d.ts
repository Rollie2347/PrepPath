/** The parts of MathQuill 0.10's API the calculator uses (loaded as a global before the app). */
declare namespace MQ {
  interface MathField {
    latex(): string;
    latex(s: string): MathField;
    write(latex: string): MathField;
    cmd(latex: string): MathField;
    typedText(text: string): MathField;
    keystroke(keys: string): MathField;
    focus(): MathField;
    blur(): MathField;
    moveToRightEnd(): MathField;
    el(): HTMLElement;
    reflow(): void;
  }
  interface StaticMath {
    latex(s: string): StaticMath;
  }
  interface Handlers {
    edit?: (mf: MathField) => void;
    enter?: (mf: MathField) => void;
    upOutOf?: (mf: MathField) => void;
    downOutOf?: (mf: MathField) => void;
    moveOutOf?: (dir: number, mf: MathField) => void;
    deleteOutOf?: (dir: number, mf: MathField) => void;
  }
  interface Config {
    spaceBehavesLikeTab?: boolean;
    leftRightIntoCmdGoes?: 'up' | 'down';
    restrictMismatchedBrackets?: boolean;
    sumStartsWithNEquals?: boolean;
    supSubsRequireOperand?: boolean;
    charsThatBreakOutOfSupSub?: string;
    autoSubscriptNumerals?: boolean;
    autoCommands?: string;
    autoOperatorNames?: string;
    substituteTextarea?: () => HTMLElement;
    handlers?: Handlers;
  }
  interface API {
    MathField(el: HTMLElement, config?: Config): MathField;
    StaticMath(el: HTMLElement): StaticMath;
  }
}
declare const MathQuill: { getInterface(v: 2): MQ.API };
