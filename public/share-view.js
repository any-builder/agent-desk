// Public share snapshot renderer: same visual language as the chat (shared
// style.css + md-config pipeline), read-only, no WS. Renders the inlined
// snapshot: user text/images, assistant markdown/thinking/tool cards.
(function () {
  const snapEl = document.getElementById('snap');
  if (!snapEl) return;
  const snap = JSON.parse(snapEl.textContent);
  const box = document.getElementById('msg-container');
  const exp = document.getElementById('share-expiry');
  if (exp) exp.textContent = '有效期至 ' + new Date(snap.expiresAt).toLocaleString('zh-CN', { hour12: false });

  const el = (tag, cls, html) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (html != null) n.innerHTML = html;
    return n;
  };
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmtTime = ts => new Date(ts).toLocaleString('zh-CN', { hour12: false, month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });

  function renderMarkdown(text) {
    const clean = DOMPurify.sanitize(marked.parse(text || ''), { ADD_ATTR: ['target'] });
    const div = el('div', 'md', clean);
    div.querySelectorAll('pre > code').forEach(code => {
      const pre = code.parentElement;
      const lang = (code.className.match(/language-([\w+-]+)/) || [])[1] || '';
      try { hljs.highlightElement(code); } catch {}
      const wrap = el('div', 'codeblock');
      const head = el('div', 'codeblock-head');
      head.appendChild(el('span', 'codeblock-lang', esc(lang || 'code')));
      const btn = el('button', 'codeblock-copy', '复制');
      btn.type = 'button';
      btn.onclick = () => {
        const done = () => { btn.textContent = '已复制 ✓'; setTimeout(() => btn.textContent = '复制', 1200); };
        if (navigator.clipboard) navigator.clipboard.writeText(code.textContent).then(done).catch(done);
        else done();
      };
      head.appendChild(btn);
      pre.replaceWith(wrap);
      wrap.appendChild(head);
      wrap.appendChild(pre);
    });
    div.querySelectorAll('a').forEach(a => { a.target = '_blank'; a.rel = 'noopener noreferrer'; });
    return div;
  }

  function row(kind, ts) {
    const r = el('div', 'msg msg-' + kind);
    r.appendChild(el('div', 'msg-avatar', kind === 'user' ? 'U' : 'C'));
    const body = el('div', 'msg-body');
    const head = el('div', 'msg-head');
    head.appendChild(el('span', 'msg-name', kind === 'user' ? 'You' : 'Claude'));
    head.appendChild(el('span', 'msg-time', esc(fmtTime(ts))));
    body.appendChild(head);
    const content = el('div', 'msg-content');
    body.appendChild(content);
    r.appendChild(body);
    box.appendChild(r);
    return content;
  }

  const textOf = c => typeof c === 'string' ? c : Array.isArray(c) ? c.map(b => (b && b.type === 'text' && b.text) || '').join('\n') : '';

  for (const ev of snap.events) {
    if (ev.k === 'user') {
      const content = row('user', ev.ts);
      const text = textOf(ev.content);
      if (text.trim()) content.appendChild(document.createTextNode(text));
      const imgs = Array.isArray(ev.content) ? ev.content.filter(b => b.type === 'image') : (ev.images || []);
      if (imgs.length) {
        const wrap = el('div', 'msg-images');
        for (const im of imgs) {
          if (!im.url) { wrap.appendChild(el('span', 'img-missing', '[图片]')); continue; }
          const img = el('img');
          if (im.w && im.h) {
            const s = Math.min(1, 220 / im.w, 220 / im.h);
            img.style.width = Math.round(im.w * s) + 'px';
            img.style.height = Math.round(im.h * s) + 'px';
          }
          img.src = im.url; img.alt = im.name || 'image'; img.loading = 'lazy';
          img.onclick = () => openLightbox(im.url);
          wrap.appendChild(img);
        }
        content.appendChild(wrap);
      }
    } else if (ev.k === 'assistant') {
      const content = row('assistant', ev.ts);
      for (const b of ev.content || []) {
        if (b.type === 'text' && b.text) {
          const md = renderMarkdown(b.text);
          content.appendChild(md);
          renderMermaidIn(md);
        } else if (b.type === 'thinking' && b.thinking) {
          const d = el('details', 'thinking');
          d.appendChild(el('summary', '', '思考过程'));
          d.appendChild(el('div', 'thinking-body', esc(b.thinking)));
          content.appendChild(d);
        } else if (b.type === 'tool_use') {
          const card = el('div', 'toolcard is-done');
          const head = el('div', 'toolcard-head');
          head.appendChild(el('span', 'toolcard-icon chip-yellow', '⚙'));
          head.appendChild(el('span', 'toolcard-name', esc(b.name || 'tool')));
          head.appendChild(el('span', 'toolcard-summary', esc(JSON.stringify(b.input || {}).slice(0, 120))));
          head.appendChild(el('span', 'toolcard-chevron', '▸'));
          card.appendChild(head);
          const body = el('div', 'toolcard-body');
          body.appendChild(el('div', 'toolcard-label', '输入'));
          body.appendChild(el('pre', '', esc(JSON.stringify(b.input || {}, null, 2))));
          card.appendChild(body);
          head.onclick = () => card.classList.toggle('open');
          content.appendChild(card);
        }
      }
    }
  }
  if (!snap.events.length) box.appendChild(el('div', 'empty-note', '快照为空'));
})();
