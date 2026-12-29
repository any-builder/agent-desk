// Content-addressed image storage: pasted/uploaded images are saved under
// data/uploads/<sha1-of-base64>.<ext>. Hashing the base64 string lets the
// live echo and later history parses (claude jsonl / codex rollout, which
// use different session ids) map the same bytes back to a URL without
// keeping multi-MB payloads in the event buffer.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DATA_DIR = process.env.MYCLAUDE_DATA_DIR || path.join(__dirname, 'data');
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
const IMAGE_TYPES = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' };
const MAX_IMAGES = 6;
const MAX_B64 = 8e6; // ~6MB binary per image, matching the API's vision limit

// Intrinsic dimensions from the image header, so the UI can reserve the
// exact box before load — unsized imgs in prepended history chunks grow
// after scroll compensation and visibly jump the viewport.
function imageDims(b) {
  if (b.length > 24 && b.readUInt32BE(0) === 0x89504e47) return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) };
  if (b.length > 10 && b.toString('latin1', 0, 3) === 'GIF') return { w: b.readUInt16LE(6), h: b.readUInt16LE(8) };
  if (b.length > 30 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') {
    const four = b.toString('latin1', 12, 16);
    if (four === 'VP8 ') return { w: b.readUInt16LE(26) & 0x3fff, h: b.readUInt16LE(28) & 0x3fff };
    if (four === 'VP8L') { const n = b.readUInt32LE(21); return { w: (n & 0x3fff) + 1, h: ((n >> 14) & 0x3fff) + 1 }; }
    if (four === 'VP8X') return { w: b.readUIntLE(24, 3) + 1, h: b.readUIntLE(27, 3) + 1 };
  }
  if (b.length > 4 && b[0] === 0xff && b[1] === 0xd8) {
    let i = 2;
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) { i++; continue; }
      const m = b[i + 1];
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { h: b.readUInt16BE(i + 5), w: b.readUInt16BE(i + 7) };
      i += 2 + b.readUInt16BE(i + 2);
    }
  }
  return null;
}

function fileFor(mediaType, b64) {
  const ext = IMAGE_TYPES[mediaType];
  if (!ext || typeof b64 !== 'string' || !b64 || b64.length > MAX_B64) return null;
  const hash = crypto.createHash('sha1').update(b64).digest('hex');
  return { file: path.join(UPLOAD_DIR, hash + '.' + ext), url: '/uploads/' + hash + '.' + ext };
}

// Validate and persist incoming WS images; returns what the engines need:
// base64 + mediaType for claude's stream-json blocks, file paths for codex -i.
function save(images) {
  if (!Array.isArray(images)) return [];
  const out = [];
  for (const im of images.slice(0, MAX_IMAGES)) {
    const f = im && fileFor(im.mediaType, im.data);
    if (!f) continue;
    fs.mkdirSync(UPLOAD_DIR, { recursive: true });
    const buf = Buffer.from(im.data, 'base64');
    if (!fs.existsSync(f.file)) fs.writeFileSync(f.file, buf);
    const d = imageDims(buf) || {};
    out.push({ name: String(im.name || 'image'), mediaType: im.mediaType, data: im.data, path: f.file, url: f.url, w: d.w, h: d.h });
  }
  return out;
}

function urlFor(mediaType, b64) {
  const f = fileFor(mediaType, b64);
  return f && fs.existsSync(f.file) ? f.url : null;
}

// The claude CLI may re-encode images before echoing them, so the echo's
// base64 can differ from what we sent. Live echoes therefore resolve URLs
// from a per-session send queue; an alias hardlink under the echo's hash
// lets later history parses (which see the transformed bytes) find the file.
function alias(url, mediaType, b64) {
  const f = fileFor(mediaType, b64);
  if (!f || fs.existsSync(f.file)) return;
  const src = path.join(UPLOAD_DIR, path.basename(url));
  try { fs.linkSync(src, f.file); } catch { try { fs.copyFileSync(src, f.file); } catch {} }
}

// User echoes/history carry full base64 image blocks; swap them for the
// stored URL (or a bare placeholder when the file is gone) before storing.
function slimContent(content, queue) {
  if (!Array.isArray(content)) return content;
  let changed = false;
  const out = content.map(b => {
    if (!b || b.type !== 'image' || !b.source || b.source.type !== 'base64') return b;
    changed = true;
    let url = queue && queue.length ? queue.shift() : null;
    if (url) alias(url, b.source.media_type, b.source.data);
    else url = urlFor(b.source.media_type, b.source.data);
    const d = imageDims(Buffer.from(b.source.data, 'base64')) || {};
    return url ? { type: 'image', url, name: 'image', w: d.w, h: d.h } : { type: 'image', w: d.w, h: d.h };
  });
  return changed ? out : content;
}

module.exports = { save, urlFor, slimContent, imageDims, UPLOAD_DIR };
