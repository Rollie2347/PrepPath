// Renders the payload RN injects as window.PP (see src/components/math-text.tsx) and reports
// the content height back. KaTeX and its fonts are inlined in this page, so nothing loads from
// the network and no glyph waits on a font download.
(function () {
  var P = window.PP || {};
  var c = document.getElementById('c');
  var s = document.body.style;
  s.color = P.color || '#000';
  s.fontSize = (P.size || 17) + 'px';
  s.fontWeight = P.weight || '500';
  document.documentElement.style.setProperty('--line', P.line || '#ccc');
  c.innerHTML = P.html || '';

  var ms = c.querySelectorAll('.m');
  for (var i = 0; i < ms.length; i++) {
    try {
      katex.render(ms[i].textContent, ms[i], { displayMode: ms[i].getAttribute('data-display') === 'true', throwOnError: false });
    } catch (e) {}
    // Keep punctuation right after the math on the same line as it.
    var next = ms[i].nextSibling;
    var punct = next && next.nodeType === 3 && /^[.,;:!?)]+/.exec(next.data);
    if (punct) {
      var wrap = document.createElement('span');
      wrap.style.whiteSpace = 'nowrap';
      ms[i].parentNode.insertBefore(wrap, ms[i]);
      wrap.appendChild(ms[i]);
      wrap.appendChild(document.createTextNode(punct[0]));
      next.data = next.data.slice(punct[0].length);
    }
  }

  // Inline math only breaks after = + - etc. A run that still does not fit the width is
  // scaled down to fit instead of being cut off at the WebView's edge.
  function fit() {
    var w = c.clientWidth;
    if (w < 40) return;
    var ks = c.querySelectorAll('.katex');
    for (var i = 0; i < ks.length; i++) ks[i].style.fontSize = '';
    for (var j = 0; j < ks.length; j++) {
      var k = ks[j];
      if (k.closest('td,th')) continue;
      var kw = k.getBoundingClientRect().width;
      if (kw > w) {
        var fs = parseFloat(getComputedStyle(k).fontSize);
        k.style.fontSize = Math.max(9, (fs * w) / kw - 0.5) + 'px';
      }
    }
  }

  var lastHeight = -1;
  function post() {
    fit();
    var h = Math.ceil(c.getBoundingClientRect().height);
    if (h !== lastHeight && window.ReactNativeWebView) {
      lastHeight = h;
      window.ReactNativeWebView.postMessage(String(h));
    }
  }
  new ResizeObserver(post).observe(c);
  window.addEventListener('resize', post);
  if (document.fonts) document.fonts.ready.then(post);
  post();
})();
