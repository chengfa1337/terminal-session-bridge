import { randomUUID } from 'node:crypto';
import { discoverClaudeSessions, resolveClaudeSession, sendToClaude } from './vendor/claude-sessions.mjs';
import { openDaemon, DaemonUnavailableError, queueToTerminalThread, sendToTerminalThread } from './vendor/codex-daemon.mjs';
import { exactId, liveLocks, messageText, uuid } from './common.mjs';
import { readyAgy, sendAgy } from './agy-receiver.mjs';
import { incomingMessage } from './peer-message.mjs';

async function loadedCodex(id) {
  let daemon;
  try { daemon = await openDaemon({timeoutMs: 2000}); }
  catch (e) { if (e instanceof DaemonUnavailableError) return []; throw e; }
  try {
    const found = [];
    let cursor;
    do {
      const page = await daemon.request('thread/loaded/list', {limit: 100, ...(cursor ? {cursor} : {})});
      for (const entry of page.data) {
        if (typeof entry === 'string' && uuid.test(entry) && (!id || entry.toLowerCase() === id)) {
          found.push({client: 'codex', session_id: exactId(entry), daemon: true});
        }
      }
      cursor = page.nextCursor;
    } while (cursor && !(id && found.length));
    return found;
  } finally { daemon.close(); }
}
export async function discover(id) {
  if (id) id = exactId(id);
  const claude = discoverClaudeSessions().filter(s => ['cli', 'sdk-cli'].includes(s.entrypoint) &&
    uuid.test(s.sessionId) && (!id || s.sessionId.toLowerCase() === id))
    .map(s => ({client: 'cc', session_id: exactId(s.sessionId)}));
  const [locks, loaded] = await Promise.all([liveLocks(id), loadedCodex(id)]);
  const records = new Map();
  for (const s of [...claude, ...locks, ...loaded]) {
    records.set(s.client + '/' + s.session_id, s);
  }
  return [...records.values()];
}
export async function listSessions() {
  return Promise.all((await discover()).map(async ({client, session_id}) => ({
    client, session_id, status: client === 'agy' && !await readyAgy(session_id) ? 'needs_connection' : 'available'
  })));
}
export async function sendMessage(sender, target, message) {
  const id = exactId(target);
  const from = exactId(sender.session_id);
  messageText(message);
  if (from === id) throw Error('目标会话与当前会话相同。');
  const matches = await discover(id);
  if (!matches.length) throw Error('本机没有找到持有该 ID 的运行中会话。');
  if (matches.length !== 1) throw Error('多个运行客户端持有同一个 ID，本次未投递。');
  const [peer] = matches;
  const data = {from, client: sender.client, message, message_id: randomUUID()};
  const {text} = incomingMessage(data, peer.client);
  let status = 'submitted';
  if (peer.client === 'cc') {
    const endpoint = resolveClaudeSession(id);
    if (!['cli','sdk-cli'].includes(endpoint.entrypoint)) throw Error('目标已切换客户端。');
    await sendToClaude({...endpoint, message: text, senderName: sender.client + ' ' + from});
    status = 'written';
  } else if (peer.client === 'agy') {
    await sendAgy(id, data);
  } else if (peer.daemon) {
    const daemon = await openDaemon();
    try { await sendToTerminalThread(daemon, {threadId: id, text, messageId: data.message_id}); }
    finally { daemon.close(); }
  } else {
    await queueToTerminalThread({threadId: id, text});
    status = 'queued';
  }
  return {status, message_id: data.message_id, from_session_id: from, to_session_id: id, to_client: peer.client};
}
