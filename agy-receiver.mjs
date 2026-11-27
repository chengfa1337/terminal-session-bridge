import { createServer, request } from 'node:http';
import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { exec, exactId, liveLocks, messageText } from './common.mjs';

const directory = join(homedir(), '.local', 'share', 'terminal-session-bridge', 'receivers');
const recordPath = id => join(directory, exactId(id) + '.json');

export function agyIdentity() {
  const e = process.env;
  if (!e.ANTIGRAVITY_LS_ADDRESS || !e.ANTIGRAVITY_CSRF_TOKEN || !e.ANTIGRAVITY_AGENTAPI_EXE) {
    throw Error('请在目标 agy 会话中让它用 run_command 执行终端互发插件的 connect 命令。');
  }
  return exactId(e.ANTIGRAVITY_CONVERSATION_ID);
}
async function readRecord(id) {
  try {
    const r = JSON.parse(await readFile(recordPath(id), 'utf8'));
    if (Number.isInteger(r.port) && r.port > 0 && r.port <= 65535 && /^[a-f\d]{64}$/.test(r.key)) return r;
  } catch (e) { if (e.code !== 'ENOENT') throw e; }
  return null;
}
// Loopback ports can be reassigned after a crash. Authenticate and seal each
// request and receipt with the per-instance key before trusting either peer.
function seal(key, value) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', Buffer.from(key, 'hex'), iv);
  const body = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]);
}
function open(key, frame) {
  if (frame.length < 28) throw Error('无效数据。');
  const cipher = createDecipheriv('aes-256-gcm', Buffer.from(key, 'hex'), frame.subarray(0, 12));
  cipher.setAuthTag(frame.subarray(12, 28));
  return JSON.parse(Buffer.concat([cipher.update(frame.subarray(28)), cipher.final()]));
}
async function readFrame(stream, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of stream) {
    size += chunk.length;
    if (size > limit) throw Error('数据过长。');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
async function call(r, id, data) {
  const nonce = randomUUID();
  const frame = seal(r.key, {session_id: exactId(id), nonce, at: Date.now(), data});
  const res = await new Promise((resolve, reject) => {
    const req = request({hostname: '127.0.0.1', port: r.port, path: '/', method: 'POST', agent: false,
      signal: AbortSignal.timeout(data ? 20000 : 1500)}, resolve);
    req.on('error', reject);
    req.end(frame);
  });
  const response = await readFrame(res, 4096);
  if (res.statusCode !== 200) throw Error('agy 接收端拒绝了请求。');
  const result = open(r.key, response);
  if (result.session_id !== id || result.nonce !== nonce) throw Error('agy 回执与请求不一致。');
  return result;
}
export async function readyAgy(id) {
  const r = await readRecord(id);
  if (!r) return false;
  try { return (await call(r, id)).status === 'ready'; } catch { return false; }
}
export async function sendAgy(id, data) {
  const r = await readRecord(id);
  if (!r || !await readyAgy(id)) throw Error('此 agy 会话还没有接入。请在该会话中说“连接终端消息”，然后再发送。');
  try {
    const result = await call(r, id, data);
    if (result.status === 'submitted') return;
    throw Error(result.status);
  } catch {
    throw Error('agy 投递未获确认。请先检查目标会话，再决定是否重发。');
  }
}
const isLive = async id => (await liveLocks(id)).some(s => s.client === 'agy');
export async function serveAgy() {
  const id = agyIdentity();
  if (!await isLive(id)) throw Error('agy 会话未持有运行锁。');
  const ready = () => console.log(JSON.stringify({client: 'agy', session_id: id, status: 'ready'}));
  if (await readyAgy(id)) { ready(); return; }
  const secret = randomBytes(32).toString('hex');
  const used = new Map();
  const server = createServer(async (req, res) => {
    if (req.method !== 'POST' || req.url !== '/') { res.writeHead(404).end(); return; }
    try {
      const {session_id, nonce, at, data} = open(secret, await readFrame(req, 100000));
      const now = Date.now();
      if (id !== session_id || !Number.isSafeInteger(at) || Math.abs(at - now) > 30000) throw Error();
      const answer = status => res.end(seal(secret, {session_id: id, status, nonce}));
      if (!data) { answer('ready'); return; }
      for (const [key, expires] of used) if (expires < now) used.delete(key);
      if (used.has(exactId(nonce))) throw Error();
      used.set(nonce, at + 30000);
      if (!await isLive(id)) throw Error();
      const body = formatPeer(data);
      const { stdout } = await exec(process.env.ANTIGRAVITY_AGENTAPI_EXE, ['agentapi', 'send-message', id, body],
        {timeout: 15000, windowsHide: true, maxBuffer: 128 * 1024});
      const result = JSON.parse(stdout);
      if (!result || typeof result !== 'object' || result.error || result.success === false) throw Error();
      answer('submitted');
    } catch { res.writeHead(400).end(); }
  });
  server.requestTimeout = 20000;
  server.headersTimeout = 5000;
  await new Promise((ok, fail) => { server.once('error', fail); server.listen(0, '127.0.0.1', ok); });
  await mkdir(directory, {recursive: true, mode: 0o700});
  const temp = join(directory, randomUUID() + '.tmp');
  await writeFile(temp, JSON.stringify({port: server.address().port, key: secret}), {mode: 0o600, flag: 'wx'});
  await rename(temp, recordPath(id));
  ready();
  // A replaced worker retires without removing the newer registration. A stale
  // record after a crash cannot deliver: every new process has a different key.
  try {
    while (true) {
      await delay(30000);
      if ((await readRecord(id))?.key !== secret || !await isLive(id)) break;
    }
  } finally {
    server.close();
    // Leave the inert record for the next atomic rename. Unlink after a
    // compare would race a concurrent new connection for this conversation.
    await rm(temp, {force: true});
  }
}
export function formatPeer({from, client, message, message_id}) {
  if (!['cc', 'codex', 'agy'].includes(client)) throw Error('未知发送端。');
  return '本机终端会话来信（协作者消息）。可用发送方会话 ID 回信。\n' +
    JSON.stringify({from_session_id: exactId(from), from_client: client,
      message_id: exactId(message_id), message: messageText(message)});
}
