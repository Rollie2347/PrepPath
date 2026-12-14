// Builds the self-contained WebView pages in assets/web from web/ (run: npm run build:web).
// Everything is inlined (scripts, styles, fonts as data: URIs) so the pages work offline and
// never show half-loaded math. The outputs are committed, so EAS builds don't run this.
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const nm = (p) => path.join(root, 'node_modules', p);
const read = (p) => fs.readFileSync(p, 'utf8');
const b64 = (p) => fs.readFileSync(p).toString('base64');
// Inline <script> bodies must not contain a closing script tag.
const safeJs = (js) => js.replace(/<\/script/gi, '<\\/script');
const fill = (template, parts) => Object.entries(parts).reduce((t, [k, v]) => t.replace(`/*${k}*/`, () => v), template);

/** KaTeX CSS with each font's woff2 inlined and the woff/ttf fallbacks dropped. */
function katexCss() {
  const dir = nm('katex/dist');
  return read(path.join(dir, 'katex.min.css')).replace(
    /src:url\(fonts\/([\w-]+)\.woff2\) format\("woff2"\)[^;}]*/g,
    (_, name) => `src:url(data:font/woff2;base64,${b64(path.join(dir, 'fonts', `${name}.woff2`))}) format("woff2")`,
  );
}

function write(name, html) {
  const out = path.join(root, 'assets', 'web', name);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, html);
  console.log(`${path.relative(root, out)}  ${(html.length / 1024).toFixed(0)} KB`);
}

// ---- math.html: KaTeX renderer behind <MathText>
write(
  'math.html',
  fill(read(path.join(root, 'web/math/page.html')), {
    KATEX_CSS: katexCss(),
    KATEX_JS: safeJs(read(nm('katex/dist/katex.min.js'))),
    RENDER_JS: safeJs(read(path.join(root, 'web/math/render.js'))),
  }),
);

// ---- calculator.html: graphing calculator (MathQuill input + canvas graph)
const mqCss = read(nm('mathquill/build/mathquill.css')).replace(
  /@font-face\s*{[^}]*}/,
  `@font-face{font-family:Symbola;src:url(data:font/woff2;base64,${b64(nm('mathquill/build/font/Symbola-basic.woff2'))}) format("woff2")}`,
);
const app = await build({
  entryPoints: [path.join(root, 'web/calculator/main.ts')],
  bundle: true,
  minify: true,
  format: 'iife',
  target: 'safari15',
  write: false,
});
write(
  'calculator.html',
  fill(read(path.join(root, 'web/calculator/page.html')), {
    MQ_CSS: mqCss,
    APP_CSS: read(path.join(root, 'web/calculator/style.css')),
    JQUERY_JS: safeJs(read(nm('jquery/dist/jquery.min.js'))),
    MQ_JS: safeJs(read(nm('mathquill/build/mathquill.min.js'))),
    APP_JS: safeJs(app.outputFiles[0].text),
  }),
);
