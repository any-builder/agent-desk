// agent-desk — web workspace for Claude Code & Codex (LAN accessible, PC + mobile)
const express = require('express');
const http = require('http');
const path = require('path');
const os = require('os');
const fs = require('fs');
const { WebSocketServer } = require('ws');
const { Manager, listSettings, slimEvent } = require('./manager');
const history = require('./history');
const shares = require('./shares');

const PORT = process.env.PORT || 7801;
const BUILD = String(Date.now()); // lets long-lived tabs detect a server/code restart
const app = express();
const server = http.createServer(app);
const manager = new Manager();

app.use(require('compression')()); // gzip static assets & API responses (mermaid 3.2MB -> ~1MB, katex 280KB -> ~90KB)
app.use('/doc', require('./doc')); // before static: /doc/<name>.md is a viewer, not a raw file
app.use(express.static(path.join(__dirname, 'public')));
app.use('/uploads', express.static(require('./uploads').UPLOAD_DIR));
app.use(express.json());

app.get('/api/settings', (req, res) => res.json(listSettings()));

app.get('/api/info', (req, res) => res.json({ hostname: os.hostname() }));

app.get('/api/codex-profiles', (req, res) => res.json(require('./codex').listProfiles()));

// user-set titles override the transcript-derived ones; codex history is
// keyed by thread id while the rename landed on the myclaude uuid
function customTitleMap() {
  const out = {};
  for (const [k, m] of Object.entries(manager.meta)) {
    if (!m.customTitle || !m.title) continue;
    out[k] = m.title;
    if (m.codexThreadId) out[m.codexThreadId] = m.title;
  }
  return out;
}

app.get('/api/search', async (req, res) => {
  const q = String(req.query.q || '').trim();
  if (q.length < 2) return res.json({ q, results: [] });
  try {
    const titles = customTitleMap();
    const results = (await history.searchSessions(q, 50, titles))
      .map(r => ({ ...r, title: titles[r.id] || r.title }));
    res.json({ q, results });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/healthz', (req, res) => res.json({ ok: true }));

// ---------------- public message exports ----------------
// Selected messages frozen into a login-free page (/s/<token>, 12h default).
// The portal whitelists /s/, /uploads/ and /fonts/ for these pages.
const SHARE_ASSETS = new Set([
  'style.css', 'md-config.js', 'share-view.js',
  'vendor/marked.min.js', 'vendor/purify.min.js', 'vendor/highlight.min.js', 'vendor/hljs.css',
  'vendor/katex/katex.min.js', 'vendor/katex/katex.min.css', 'vendor/mermaid.min.js',
]);
app.get('/s/assets/*splat', (req, res) => {
  const p = (req.params.splat || []).join('/');
  if (!SHARE_ASSETS.has(p)) return res.status(404).end();
  res.sendFile(path.join(__dirname, 'public', p));
});

function shareBaseUrl() {
  try { return JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'deploy.json'), 'utf8')).baseUrl || ''; }
  catch { return ''; }
}

app.post('/api/share', (req, res) => {
  const { sessionId, uuids, ttlHours } = req.body || {};
  if (!sessionId || !Array.isArray(uuids) || !uuids.length) return res.status(400).json({ error: '缺少 sessionId/uuids' });
  if (uuids.length > 200) return res.status(400).json({ error: '一次最多 200 条消息' });
  const live = manager.sessions.get(sessionId);
  let events = live ? live.events : null;
  let title = live ? live.title : '';
  if (!events) {
    const meta = manager.meta[sessionId] || {};
    const data = history.getMessages(sessionId) || (meta.codexThreadId ? history.getMessages(meta.codexThreadId) : null);
    if (!data) return res.status(404).json({ error: '会话不存在' });
    events = data.events;
    title = data.title;
  }
  title = customTitleMap()[sessionId] || title;
  const want = new Set(uuids);
  // one UI reply row can span several assistant events (thinking / text /
  // tool_use) sharing a messageId but carrying distinct uuids; the row is
  // keyed by the first one, so expand the selection to the whole reply
  const first = events.filter(e => want.has(e.uuid));
  const mids = new Set(first.filter(e => e.k === 'assistant' && e.messageId).map(e => e.messageId));
  const picked = events.filter(e => want.has(e.uuid) || (e.k === 'assistant' && mids.has(e.messageId))).map(slimEvent);
  if (!picked.length) return res.status(400).json({ error: '未选中任何可分享的消息' });
  const snap = shares.create({ title, source: { id: sessionId, title }, events: picked, ttlHours });
  res.json({ id: snap.id, url: shareBaseUrl() + '/s/' + snap.id, expiresAt: snap.expiresAt });
});

function shareShell(title, bodyHtml, snapJson) {
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${title} · agent-desk 分享</title>
<link rel="icon" href="data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'><rect x='1' y='1' width='14' height='14' rx='2' fill='%2327ccf3' stroke='%23141111' stroke-width='2'/><rect x='5' y='5' width='2' height='2' fill='%23141111'/><rect x='9' y='5' width='2' height='2' fill='%23141111'/><rect x='5' y='10' width='6' height='2' fill='%23141111'/></svg>">
<link rel="stylesheet" href="/s/assets/style.css">
<link rel="stylesheet" href="/s/assets/vendor/hljs.css">
<link rel="stylesheet" href="/s/assets/vendor/katex/katex.min.css">
</head>
<body class="share-page">
${bodyHtml}
${snapJson ? '<script id="snap" type="application/json">' + snapJson.replace(/</g, '\\u003c') + '</script>' : ''}
<script src="/s/assets/vendor/marked.min.js"></script>
<script src="/s/assets/vendor/katex/katex.min.js"></script>
<script src="/s/assets/md-config.js"></script>
<script src="/s/assets/vendor/purify.min.js"></script>
<script src="/s/assets/vendor/highlight.min.js"></script>
<script src="/s/assets/share-view.js"></script>
</body>
</html>`;
}

app.get('/s/:id', (req, res) => {
  const snap = shares.get(req.params.id);
  if (!snap) {
    return res.status(410).type('html').send(shareShell('链接已过期',
      '<div class="container"><div class="empty-note">分享链接已过期或不存在（默认有效期 12 小时）。</div></div>', null));
  }
  const body = `
<header id="app-header">
  <div class="logo"><svg class="logo-pixel" viewBox="0 0 16 16"><rect x="1" y="1" width="14" height="14" rx="2" fill="#27ccf3" stroke="#141111" stroke-width="2"/><rect x="5" y="5" width="2" height="2" fill="#141111"/><rect x="9" y="5" width="2" height="2" fill="#141111"/><rect x="5" y="10" width="6" height="2" fill="#141111"/></svg>
  AGENT-DESK <small>分享快照</small></div>
  <div id="header-spacer"></div>
  <span id="share-expiry" class="chip chip-plain"></span>
</header>
<main id="view-home" style="display:block">
  <div class="container">
    <div class="section-title">${snap.title.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))}</div>
    <div id="msg-container"></div>
  </div>
</main>`;
  res.type('html').send(shareShell(snap.title, body, JSON.stringify(snap)));
});

setInterval(() => shares.purge(), 3600e3).unref();

app.get('/api/sessions', (req, res) => {
  const active = manager.activeInfos();
  const activeIds = new Set(active.map(s => s.id));
  // a live codex session uses a myclaude uuid while its rollout is keyed by
  // thread id — hide the history duplicate of the same conversation
  const threadIds = new Set(active.map(s => s.codexThreadId).filter(Boolean));
  // user-set titles override the transcript-derived ones; codex history is
  // keyed by thread id while the rename landed on the myclaude uuid
  const customTitles = customTitleMap();
  const hist = history.listSessions()
    .filter(h => !threadIds.has(h.id))
    .map(h => ({ ...h, title: customTitles[h.id] || h.title, active: activeIds.has(h.id) }));
  res.json({ active, history: hist });
});

app.get('/api/sessions/:id/messages', (req, res) => {
  const live = manager.sessions.get(req.params.id);
  // An active session's buffer is the source of truth (claude seeds it from the
  // transcript on resume, codex from the rollout): serving the file too would
  // duplicate codex rows and ship multi-MB of full tool output for claude that
  // the client only renders the tail of. Exited sessions fall through to the
  // file so read-only history views still work.
  if (live && live.status !== 'exited' && live.status !== 'error' && live.events.length) {
    return res.json({ id: live.id, engine: live.engine || 'claude', title: live.title || '', cwd: live.cwd, model: live.model || '', permMode: live.permissionMode, events: [] });
  }
  // read-only views must show the user-renamed title, not the transcript's
  const customTitle = customTitleMap()[req.params.id];
  const data = history.getMessages(req.params.id);
  // same slimming as live attach: tool outputs ship as capped previews,
  // full text fetched on expand — a 23MB transcript must not ship whole
  if (data) return res.json({ ...data, title: customTitle || data.title, forkedFrom: (manager.meta[req.params.id] || {}).forkedFrom || null, events: data.events.map(slimEvent) });
  const meta = manager.meta[req.params.id];
  if (meta && meta.codexThreadId) {
    const byThread = history.getMessages(meta.codexThreadId);
    if (byThread) return res.json({ ...byThread, id: req.params.id, title: customTitle || byThread.title, forkedFrom: (manager.meta[req.params.id] || {}).forkedFrom || null });
  }
  // Freshly created sessions have no transcript file yet (the CLI writes it
  // after the first turn): serve empty history, the live attach replay covers it.
  const s = manager.sessions.get(req.params.id);
  if (s) return res.json({ id: s.id, engine: s.engine || 'claude', title: s.title || '', cwd: s.cwd, model: s.model || '', permMode: s.permissionMode, events: [] });
  res.status(404).json({ error: 'session not found' });
});

app.get('/api/dirs', (req, res) => {
  const dirs = new Set([os.homedir()]);
  const freeman = path.join(os.homedir(), 'freeman');
  try {
    for (const d of fs.readdirSync(freeman)) {
      const full = path.join(freeman, d);
      try { if (fs.statSync(full).isDirectory()) dirs.add(full); } catch {}
    }
  } catch {}
  for (const h of history.listSessions(200)) if (h.cwd) dirs.add(h.cwd);
  res.json([...dirs].sort());
});

const wss = new WebSocketServer({ server, path: '/ws', perMessageDeflate: { threshold: 1024 } });
wss.on('connection', ws => {
  manager.addClient(ws);
  ws.send(JSON.stringify({ t: 'hello', active: manager.activeInfos(), build: BUILD }));
  ws.on('message', raw => {
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch { return; }
    try {
      switch (msg.t) {
        case 'create': {
          const s = manager.create({ settings: msg.settings, cwd: msg.cwd || os.homedir(), mode: msg.mode || 'bypassPermissions', engine: msg.engine });
          s.subscribers.add(ws);
          ws.send(JSON.stringify({ t: 'created', session: manager.info(s) }));
          break;
        }
        case 'resume': {
          const s = manager.resume({ id: msg.id, settings: msg.settings, mode: msg.mode, cwd: msg.cwd, force: msg.force });
          s.subscribers.add(ws);
          ws.send(JSON.stringify({ t: 'created', session: manager.info(s) }));
          break;
        }
        case 'attach': {
          const s = manager.attach(ws, msg.id);
          if (!s) ws.send(JSON.stringify({ t: 'detached', id: msg.id }));
          break;
        }
        case 'older': {
          const r = manager.older(msg.id, msg.beforeSeq, msg.count);
          ws.send(JSON.stringify({ t: 'older', id: msg.id, ...r }));
          break;
        }
        case 'toolout': {
          const content = manager.toolOutput(msg.id, msg.uuid, msg.toolId) ?? history.toolOutput(msg.id, msg.uuid, msg.toolId);
          ws.send(JSON.stringify({ t: 'toolout', id: msg.id, uuid: msg.uuid, toolId: msg.toolId, content }));
          break;
        }
        case 'detach':
          manager.detach(ws, msg.id);
          break;
        case 'send':
          manager.send(msg.id, String(msg.text || ''), msg.images);
          break;
        case 'fork': {
          const s = manager.fork(msg.id, msg.uuid);
          s.subscribers.add(ws);
          ws.send(JSON.stringify({ t: 'created', session: manager.info(s) }));
          break;
        }
        case 'interrupt':
          manager.interrupt(msg.id);
          break;
        case 'mode':
          manager.setMode(msg.id, msg.mode);
          break;
        case 'rename':
          manager.rename(msg.id, msg.title);
          break;
        case 'setmodel':
          manager.setModel(msg.id, msg.file);
          break;
        case 'perm':
          manager.permission(msg.id, msg.requestId, !!msg.allow, msg.updatedInput);
          break;
        case 'exit':
          manager.exit(msg.id);
          break;
        default:
          break;
      }
    } catch (err) {
      ws.send(JSON.stringify({ t: 'error', id: msg.id, message: err.message }));
    }
  });
});

server.listen(PORT, '0.0.0.0', () => {
  const ips = Object.values(os.networkInterfaces()).flat()
    .filter(i => i && i.family === 'IPv4' && !i.internal).map(i => i.address);
  console.log(`agent-desk listening on:`);
  console.log(`  http://localhost:${PORT}`);
  for (const ip of ips) console.log(`  http://${ip}:${PORT}`);
});

process.on('SIGTERM', () => { for (const s of manager.sessions.values()) manager.exit(s.id); setTimeout(() => process.exit(0), 500); });
process.on('SIGINT', () => { for (const s of manager.sessions.values()) manager.exit(s.id); setTimeout(() => process.exit(0), 500); });
