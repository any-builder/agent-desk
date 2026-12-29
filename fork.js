// Fork a session at a reply: copy the transcript up to the END of that
// reply's turn under a new session/thread id. Validated against both CLIs:
// claude --resume and codex exec resume accept the rewritten copies.
const fs = require('fs');
const path = require('path');

const textOf = c => typeof c === 'string' ? c : Array.isArray(c) ? c.map(b => (b && b.type === 'text' && b.text) || '').join('\n') : '';
const isHumanClaude = d => d.type === 'user' && !d.isMeta && !d.isSidechain &&
  textOf(d.message && d.message.content).trim() && !/^<(command-|local-command)/.test(textOf(d.message.content).trim());
const isHumanCodex = d => d.type === 'response_item' && d.payload.type === 'message' && d.payload.role === 'user' &&
  (d.payload.content || []).some(c => c.type === 'input_text' && c.text && c.text.trim() && !c.text.trim().startsWith('<'));
const normType = t => String(t || '').toLowerCase().replace(/_/g, '');

// Cut after the target's turn: the next human user message starts the part
// we drop, so tool_use/tool_result loops stay complete. Sidechains kept.
function truncateClaude(src, newId, uuid) {
  const lines = fs.readFileSync(src, 'utf8').split('\n').filter(Boolean).map(JSON.parse);
  const mIdx = lines.findIndex(d => d.uuid === uuid);
  if (mIdx < 0) throw new Error('fork: 源转录中找不到该消息');
  let cut = lines.length;
  for (let i = mIdx + 1; i < lines.length; i++) if (isHumanClaude(lines[i])) { cut = i; break; }
  const kept = lines.slice(0, cut).map(d => ({ ...d, sessionId: newId }));
  const dst = path.join(path.dirname(src), newId + '.jsonl');
  fs.writeFileSync(dst, kept.map(d => JSON.stringify(d)).join('\n') + '\n');
  return { dst, kept: kept.length, total: lines.length };
}

function truncateCodex(src, newId, uuid) {
  const lines = fs.readFileSync(src, 'utf8').split('\n').filter(Boolean).map(JSON.parse);
  const meta = lines.find(d => d.type === 'session_meta');
  if (!meta) throw new Error('fork: rollout 缺少 session_meta');
  const oldId = meta.payload.id;
  // assistant rows carry two uuid schemes: history-seeded 'cx<item.id>' and
  // live 'cx<turn>_item_<k>'; accept both when locating the cut point
  let turn = 0, k = 0, mIdx = -1;
  for (let i = 0; i < lines.length; i++) {
    const d = lines[i];
    if (d.type === 'event_msg' && d.payload.type === 'task_started') { turn++; k = 0; }
    if (d.type === 'event_msg' && d.payload.type === 'item_completed') {
      const it = d.payload.item || {};
      if (normType(it.type) === 'agentmessage' && (uuid === 'cx' + it.id || uuid === 'cx' + turn + '_item_' + k)) mIdx = i;
      k++;
    }
  }
  if (mIdx < 0) throw new Error('fork: rollout 中找不到该回复');
  let cut = lines.length;
  for (let i = mIdx + 1; i < lines.length; i++) if (isHumanCodex(lines[i])) { cut = i; break; }
  const keptRaw = lines.slice(0, cut).map(d => JSON.stringify(d)).join('\n').split(oldId).join(newId);
  const dst = path.join(path.dirname(src), path.basename(src).replace(oldId, newId));
  fs.writeFileSync(dst, keptRaw + '\n');
  return { dst, kept: cut, total: lines.length };
}

module.exports = { truncateClaude, truncateCodex };
