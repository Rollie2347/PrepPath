import { useState } from 'react';
import { Text, type TextStyle } from 'react-native';
import { WebView } from 'react-native-webview';

import { splitMath, splitTables } from '@shared/math-segments';

import mathPage from '../../assets/web/math.html';
import { useTheme } from '@/hooks/use-theme';
import { useWebAsset } from '@/hooks/use-web-asset';

/**
 * `__text__` marks the underlined portion of an ACT English passage. The text must start and end
 * with a non-underscore, so a fill-in blank such as `______` stays a blank.
 */
const UNDERLINE = /__([^_\n](?:[^\n]*?[^_\n])?)__/g;

const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Prose and math of one run of text as HTML; math becomes spans that KaTeX renders. */
const inlineHtml = (s: string) =>
  splitMath(s)
    .map((g) =>
      g.kind === 'text'
        ? escapeHtml(g.value).replace(UNDERLINE, '<u><b>$1</b></u>')
        : `<span class="m" data-display="${g.kind === 'display'}">${escapeHtml(g.value)}</span>`,
    )
    .join('');

/**
 * Renders question text. Plain strings stay native Text (fast, accessible); strings with
 * $...$ / $$...$$ math or tables go through a WebView running the bundled KaTeX page
 * (assets/web/math.html, offline) that reports its height back. Splitting happens here (not
 * KaTeX auto-render) so a money $ in prose is not taken as math.
 */
export function MathText({ children, style }: { children: string; style?: TextStyle }) {
  const theme = useTheme();
  const page = useWebAsset(mathPage);
  const [height, setHeight] = useState<number | null>(null);
  const size = style?.fontSize ?? 17;
  const color = typeof style?.color === 'string' ? style.color : theme.text;

  const segments = splitMath(children);
  const blocks = splitTables(children);

  if (segments.every((g) => g.kind === 'text') && blocks.every((b) => typeof b === 'string')) {
    const parts = segments.map((g) => g.value).join('').split(UNDERLINE);
    return (
      <Text style={[{ color: theme.text, fontSize: size, lineHeight: size * 1.45 }, style]}>
        {parts.map((p, i) =>
          i % 2 ? (
            <Text key={i} style={{ textDecorationLine: 'underline', fontWeight: '700' }}>
              {p}
            </Text>
          ) : (
            p
          ),
        )}
      </Text>
    );
  }

  const html = blocks
    .map((b) =>
      typeof b === 'string'
        ? inlineHtml(b)
        : `<div class="tw"><table><thead><tr>${b.head.map((c) => `<th>${inlineHtml(c)}</th>`).join('')}</tr></thead><tbody>${b.rows
            .map((r) => `<tr>${r.map((c) => `<td>${inlineHtml(c)}</td>`).join('')}</tr>`)
            .join('')}</tbody></table></div>`,
    )
    .join('');
  const payload = JSON.stringify({ html, color, size, weight: String(style?.fontWeight ?? '500'), line: theme.backgroundSelected });

  // Hidden until the page reports its real height, so a half-laid-out box never shows.
  const box = { height: height ?? Math.round(size * 1.45), opacity: height === null ? 0 : 1, backgroundColor: 'transparent' };
  if (!page) return <Text style={box} />;
  return (
    <WebView
      // A new payload reloads the page (the payload is injected before the page's scripts run).
      key={payload}
      originWhitelist={['*']}
      source={{ uri: page }}
      injectedJavaScriptBeforeContentLoaded={`window.PP=${payload};true;`}
      style={box}
      scrollEnabled={false}
      showsHorizontalScrollIndicator={false}
      showsVerticalScrollIndicator={false}
      onMessage={(e) => {
        const h = Number(e.nativeEvent.data);
        if (h > 0) setHeight(h);
      }}
    />
  );
}
