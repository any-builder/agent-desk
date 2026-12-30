// Public message-export snapshots: selected messages frozen into a share
// page that needs no login and expires (default 12h). Stored as JSON under
// data/shares/<token>.json; the page inlines the snapshot so no data API
// has to be public.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DATA_DIR = process.env.MYCLAUDE_DATA_DIR || path.join(__dirname, 'data');
const SHARE_DIR = path.join(DATA_DIR, 'shares');
const DEFAULT_TTL_H = 12;
const MAX_TTL_H = 24 * 7;

function fileFor(id) {
  if (!/^[0-9a-f]{24}$/.test(id)) return null;
  return path.join(SHARE_DIR, id + '.json');
}

function create({ title, source, events, ttlHours }) {
  const ttl = Math.min(MAX_TTL_H, Math.max(1, Number(ttlHours) || DEFAULT_TTL_H));
  const id = crypto.randomBytes(12).toString('hex');
  const now = Date.now();
  const snap = { id, title: title || '分享会话', source: source || null, createdAt: now, expiresAt: now + ttl * 3600e3, events };
  fs.mkdirSync(SHARE_DIR, { recursive: true });
  fs.writeFileSync(fileFor(id), JSON.stringify(snap));
  purge();
  return snap;
}

function get(id) {
  const f = fileFor(id);
  if (!f) return null;
  let snap;
  try { snap = JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; }
  if (Date.now() > snap.expiresAt) { try { fs.unlinkSync(f); } catch {} return null; }
  return snap;
}

function purge() {
  let es;
  try { es = fs.readdirSync(SHARE_DIR); } catch { return; }
  for (const name of es) {
    if (!name.endsWith('.json')) continue;
    const f = path.join(SHARE_DIR, name);
    try {
      const s = JSON.parse(fs.readFileSync(f, 'utf8'));
      if (Date.now() > s.expiresAt) fs.unlinkSync(f);
    } catch { try { fs.unlinkSync(f); } catch {} }
  }
}

module.exports = { create, get, purge, SHARE_DIR, DEFAULT_TTL_H };
