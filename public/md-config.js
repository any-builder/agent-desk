// Shared marked setup for the chat and the /doc viewer (load right after marked).
// Asset base follows this script's own URL so the public share page can load
// the same pipeline from /s/assets/ without touching whitelisted root paths.
const MD_BASE = ((document.currentScript && document.currentScript.src) || '').replace(/md-config\.js(\?.*)?$/, '') || '/';
marked.setOptions({ gfm: true, breaks: true });
// GFM single-tilde strikethrough mangles technical prose: the "~" in "~59×"
// pairs with the "~" in "444~468" and strikes everything between. Require ~~
// so approximations and ranges render literally; real ~~strikethrough~~ still works.
(function () {
  const origDel = marked.Tokenizer.prototype.del;
  marked.use({ tokenizer: {
    del(src, tokens, prevChar) {
      if (!src.startsWith('~~')) return; // undefined (not false): single ~ stays literal
      return origDel.call(this, src, tokens, prevChar);
    },
  }});
})();
// Mermaid diagrams: ```mermaid blocks render to SVG after sanitization.
// mermaid generates the SVG from plain text, so its output bypasses
// DOMPurify (which would strip SVG); the source text was sanitized upstream.
// The 3MB bundle is lazy-loaded on the first mermaid block, not at page load.
function initMermaid() {
  mermaid.initialize({
    startOnLoad: false,
    theme: 'base',
    securityLevel: 'strict',
    fontFamily: "'Space Grotesk', 'PingFang SC', 'Microsoft YaHei', sans-serif",
    themeVariables: {
      primaryColor: '#fffaef', primaryBorderColor: '#141111', primaryTextColor: '#141111',
      lineColor: '#141111', secondaryColor: '#ffd440', tertiaryColor: '#f5edda',
      noteBkgColor: '#ffd440', noteBorderColor: '#141111',
    },
  });
}
let mermaidPromise = null;
function ensureMermaid() {
  if (typeof mermaid !== 'undefined') return Promise.resolve();
  if (!mermaidPromise) {
    mermaidPromise = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = MD_BASE + 'vendor/mermaid.min.js';
      s.onload = () => { initMermaid(); resolve(); };
      s.onerror = () => { mermaidPromise = null; reject(new Error('mermaid load failed')); };
      document.head.appendChild(s);
    });
  }
  return mermaidPromise;
}
let mmdSeq = 0;
// Call on the LIVE node after markdown lands: async render replaces the
// code block in place. Invalid/incomplete diagrams keep the code fallback.
function renderMermaidIn(root) {
  if (!root) return;
  const codes = Array.from(root.querySelectorAll('pre > code.language-mermaid')).filter(c => !c._mmdRendered);
  if (!codes.length) return;
  codes.forEach(c => { c._mmdRendered = true; });
  ensureMermaid().then(() => {
    codes.forEach(code => {
      if (!code.isConnected) return;
      const pre = code.parentElement;
      const wrap = code.closest('.codeblock');
      const src = code.textContent;
      mermaid.render('mmd' + (mmdSeq++), src).then(r => {
        const diag = document.createElement('div');
        diag.className = 'mermaid-diagram';
        diag.innerHTML = r.svg;
        // keep the codeblock chrome (lang head + copy) in chat; copy the source
        const sc = document.getElementById('messages');
        const beforeH = sc ? sc.scrollHeight : 0;
        pre.replaceWith(diag);
        // async swap can grow content above the viewport; WebKit won't anchor
        if (sc) {
          const delta = sc.scrollHeight - beforeH;
          const base = sc.getBoundingClientRect().top;
          const top = diag.getBoundingClientRect().top - base + sc.scrollTop;
          if (delta && top + diag.offsetHeight <= sc.scrollTop + 1) {
            if (typeof anchorGrow === 'function') anchorGrow(delta);
            else sc.scrollTop += delta;
          }
        }
        const btn = wrap && wrap.querySelector('.codeblock-copy');
        if (btn && typeof copyText === 'function') btn.onclick = () => copyText(src, btn);
        diag.style.cursor = 'zoom-in';
        diag.title = '点击放大查看';
        diag.onclick = () => openDiagramViewer(diag.querySelector('svg'));
      }).catch(() => {});
    });
  }).catch(() => { codes.forEach(c => { c._mmdRendered = false; }); });
}
// Shared lightbox for images (chat attachments, markdown images, doc images).
// A new tab would land on a blank/portal page on mobile, so zoom in place.
let lbEl = null, lbImg = null;
function openLightbox(url) {
  if (!lbEl) {
    lbEl = document.createElement('div');
    lbEl.id = 'lightbox';
    lbImg = document.createElement('img');
    lbEl.appendChild(lbImg);
    lbEl.onclick = () => lbEl.classList.remove('show');
    document.addEventListener('keydown', e => { if (e.key === 'Escape') lbEl.classList.remove('show'); });
    document.body.appendChild(lbEl);
  }
  lbImg.src = url;
  lbEl.classList.add('show');
}
// markdown-embedded images in chat bodies and the doc viewer; attachment
// thumbnails (.msg-images) carry their own handler
document.addEventListener('click', e => {
  const img = e.target.closest && e.target.closest('img');
  if (!img || img.closest('.msg-images')) return;
  if (img.closest('.msg-content') || img.closest('#content')) openLightbox(img.src);
});
// Fullscreen diagram viewer: small graphs are unreadable inline, so click
// opens an overlay with zoom controls; overflow scrolling pans when zoomed.
let mmdViewer = null, mmdScale = 1, mmdW = 0, mmdH = 0;
function openDiagramViewer(svg) {
  if (!svg) return;
  if (!mmdViewer) {
    mmdViewer = document.createElement('div');
    mmdViewer.id = 'mmd-viewer';
    mmdViewer.innerHTML =
      '<div class="mmd-bar">' +
      '<button data-z="in" title="放大">＋</button>' +
      '<button data-z="out" title="缩小">－</button>' +
      '<button data-z="one" title="原始大小">1:1</button>' +
      '<button data-z="close" title="关闭 (Esc)">×</button>' +
      '</div><div class="mmd-scroll"><div class="mmd-stage"></div></div>';
    document.body.appendChild(mmdViewer);
    mmdViewer.querySelector('.mmd-bar').onclick = e => {
      const z = e.target.dataset && e.target.dataset.z;
      if (z === 'in') mmdZoom(1.25);
      else if (z === 'out') mmdZoom(0.8);
      else if (z === 'one') { mmdScale = 1; mmdApply(); }
      else if (z === 'close') mmdViewer.classList.remove('show');
    };
    const sc = mmdViewer.querySelector('.mmd-scroll');
    sc.addEventListener('wheel', e => {
      e.preventDefault();
      mmdZoom(Math.exp(-e.deltaY * 0.0015));
    }, { passive: false });
    // one pointer drags to pan; two pointers pinch-zoom about their midpoint
    // (touch-action is none, so all gestures come through pointer events)
    const pts = new Map();
    let pinchDist = 0, pinchMid = null;
    const midOf = () => {
      const [a, b] = [...pts.values()];
      return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    };
    sc.addEventListener('pointerdown', e => {
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      try { sc.setPointerCapture(e.pointerId); } catch {}
      if (pts.size === 2) {
        const [a, b] = [...pts.values()];
        pinchDist = Math.hypot(a.x - b.x, a.y - b.y);
        pinchMid = midOf();
      }
      sc.classList.add('dragging');
    });
    sc.addEventListener('pointermove', e => {
      const prev = pts.get(e.pointerId);
      if (!prev) return;
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pts.size === 2 && pinchDist > 0) {
        const [a, b] = [...pts.values()];
        const d = Math.hypot(a.x - b.x, a.y - b.y);
        const mid = midOf();
        // follow the midpoint, then zoom anchored on it
        sc.scrollLeft -= mid.x - pinchMid.x;
        sc.scrollTop -= mid.y - pinchMid.y;
        const rect = sc.getBoundingClientRect();
        const mx = mid.x - rect.left, my = mid.y - rect.top;
        const cx = sc.scrollLeft + mx, cy = sc.scrollTop + my;
        const old = mmdScale;
        mmdZoom(d / pinchDist);
        const f = mmdScale / old;
        sc.scrollLeft = cx * f - mx;
        sc.scrollTop = cy * f - my;
        pinchDist = d; pinchMid = mid;
      } else if (pts.size === 1) {
        sc.scrollLeft -= e.clientX - prev.x;
        sc.scrollTop -= e.clientY - prev.y;
      }
    });
    const ptrEnd = e => {
      pts.delete(e.pointerId);
      pinchDist = 0; pinchMid = null;
      if (!pts.size) sc.classList.remove('dragging');
    };
    sc.addEventListener('pointerup', ptrEnd);
    sc.addEventListener('pointercancel', ptrEnd);
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape' && mmdViewer.classList.contains('show')) mmdViewer.classList.remove('show');
    });
  }
  const stage = mmdViewer.querySelector('.mmd-stage');
  stage.innerHTML = '';
  const clone = svg.cloneNode(true);
  clone.removeAttribute('style');
  stage.appendChild(clone);
  const vb = svg.viewBox && svg.viewBox.baseVal;
  const r0 = svg.getBoundingClientRect();
  mmdW = (vb && vb.width) || r0.width || 600;
  mmdH = (vb && vb.height) || r0.height || 400;
  mmdScale = 1; // open at natural size; zoom/pan from there
  mmdApply();
  mmdViewer.classList.add('show');
}
function mmdZoom(f) {
  mmdScale = Math.min(12, Math.max(0.2, mmdScale * f));
  mmdApply();
}
function mmdApply() {
  const stage = mmdViewer.querySelector('.mmd-stage');
  stage.style.width = mmdW * mmdScale + 'px';
  stage.style.height = mmdH * mmdScale + 'px';
}
// LaTeX math via KaTeX: $$…$$ and \[…\] display blocks, $…$ and \(…\) inline.
// Inline $ delimiters must not hug whitespace so currency like "$5 和 $10"
// stays literal. \[ \] \( \) must be caught here BEFORE marked's escape
// tokenizer, which would otherwise strip the backslashes (\[ → [).
if (typeof katex !== 'undefined') {
  marked.use({
    extensions: [
      {
        name: 'mathBlock', level: 'block',
        start(src) {
          const i = src.indexOf('$$'), j = src.indexOf('\\[');
          const arr = [i, j].filter(x => x >= 0);
          return arr.length ? Math.min(...arr) : -1;
        },
        tokenizer(src) {
          // block-level capture: lines starting with "+ " inside \[…\] would
          // otherwise be torn off as markdown lists before inline math runs.
          // Reject blank-line-spanning matches so an unclosed delimiter can't
          // swallow the rest of the message.
          let m = /^\$\$([\s\S]+?)\$\$/.exec(src);
          if (m && !m[1].includes('\n\n')) return { type: 'mathBlock', raw: m[0], text: m[1].trim() };
          m = /^\\\[([\s\S]+?)\\\]/.exec(src);
          if (m && !m[1].includes('\n\n')) return { type: 'mathBlock', raw: m[0], text: m[1].trim() };
        },
        renderer(token) {
          return katex.renderToString(token.text, { displayMode: true, throwOnError: false });
        },
      },
      {
        name: 'mathInline', level: 'inline',
        start(src) {
          const i = src.indexOf('$'), j = src.indexOf('\\['), k = src.indexOf('\\(');
          const arr = [i, j, k].filter(x => x >= 0);
          return arr.length ? Math.min(...arr) : -1;
        },
        tokenizer(src) {
          let m = /^\\\[([\s\S]+?)\\\]/.exec(src);
          if (m) return { type: 'mathInline', raw: m[0], text: m[1].trim(), display: true };
          m = /^\\\(([\s\S]+?)\\\)/.exec(src);
          if (m) return { type: 'mathInline', raw: m[0], text: m[1].trim(), display: false };
          m = /^\$(?!\s)((?:\\.|[^$\\\n])*?[^\s$])\$/.exec(src);
          if (m) return { type: 'mathInline', raw: m[0], text: m[1], display: false };
        },
        renderer(token) {
          return katex.renderToString(token.text, { displayMode: !!token.display, throwOnError: false });
        },
      },
    ],
  });
}
// CJK prose writes **标题：**正文 with no space after the closing delimiter.
// Strict CommonMark flanking rules reject that closer (preceded by punctuation
// ：, followed by a non-punctuation CJK char), leaving literal asterisks.
// Accept the closer when a CJK character follows; inner markup still parses.
(function () {
  const CJK = '\\u2e80-\\u9fff\\uf900-\\ufaff\\uff00-\\uffef';
  const mk = (name, star, tag) => ({
    name, level: 'inline',
    start(src) { return src.indexOf(star); },
    tokenizer(src) {
      const re = new RegExp('^' + (star === '**' ? '\\*\\*' : '\\*') + '(?!\\s)([^\\n*]*?[^\\s*])' + (star === '**' ? '\\*\\*' : '\\*') + '(?=[' + CJK + '])');
      const m = re.exec(src);
      if (m) return { type: name, raw: m[0], text: m[1], tokens: this.lexer.inlineTokens(m[1]) };
    },
    renderer(token) { return '<' + tag + '>' + this.parser.parseInline(token.tokens) + '</' + tag + '>'; },
  });
  marked.use({ extensions: [mk('cjkEm', '*', 'em'), mk('cjkStrong', '**', 'strong')] });
})();
