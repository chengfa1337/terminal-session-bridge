import { createServer, request } from 'node:http';
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { exec, exactId, liveLocks, root } from './common.mjs';
import { incomingMessage } from './peer-message.mjs';

const directory = join(homedir(), '.local', 'share', 'terminal-session-bridge', 'receivers');
const recordPath = id => join(directory, exactId(id) + '.json');
const hostPath = pid => {
  if (!Number.isSafeInteger(pid) || pid <= 0) throw Error('无效的 agy 宿主。');
  return join(directory, 'host-' + pid + '.json');
};

export function agyIdentity() {
  const e = process.env;
  if (!e.ANTIGRAVITY_LS_ADDRESS || !e.ANTIGRAVITY_CSRF_TOKEN || !e.ANTIGRAVITY_AGENTAPI_EXE) {
    throw Error('请在目标 agy 会话中让它用 run_command 执行终端互发插件的 connect 命令。');
  }
  return exactId(e.ANTIGRAVITY_CONVERSATION_ID);
}
async function readRecord(file) {
  try {
    const r = JSON.parse(await readFile(file, 'utf8'));
    if (Number.isInteger(r.port) && r.port > 0 && r.port <= 65535 && /^[a-f\d]{64}$/.test(r.key)) return r;
  } catch (e) { if (e.code !== 'ENOENT') throw e; }
  return null;
}
async function publish(file, record) {
  await mkdir(directory, {recursive: true, mode: 0o700});
  const stage = join(directory, randomUUID() + '.tmp');
  try {
    await writeFile(stage, JSON.stringify(record), {mode: 0o600, flag: 'wx'});
    await rename(stage, file);
  } finally { await rm(stage, {force: true}); }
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
async function call(r, id, data, {timeoutMs = data ? 20000 : 1500, replyLimit = 4096} = {}) {
  const nonce = randomUUID();
  const frame = seal(r.key, {session_id: exactId(id), nonce, at: Date.now(), data});
  const res = await new Promise((resolve, reject) => {
    const req = request({hostname: '127.0.0.1', port: r.port, path: '/', method: 'POST', agent: false,
      signal: AbortSignal.timeout(timeoutMs)}, resolve);
    req.on('error', reject);
    req.end(frame);
  });
  const response = await readFrame(res, replyLimit);
  if (res.statusCode !== 200) throw Error('agy 接收端拒绝了请求。');
  const result = open(r.key, response);
  if (result.session_id !== id || result.nonce !== nonce) throw Error('agy 回执与请求不一致。');
  return result;
}
export async function readyAgy(id) {
  const r = await readRecord(recordPath(id));
  if (!r) return false;
  try { return (await call(r, id)).status === 'ready'; } catch { return false; }
}
export async function sendAgy(id, data) {
  const r = await readRecord(recordPath(id));
  if (!r || !await readyAgy(id)) throw Error('此 agy 会话还没有接入。请在该会话中说“连接终端消息”，然后再发送。');
  try {
    const result = await call(r, id, data);
    if (result.status === 'submitted') return;
    throw Error(result.status);
  } catch {
    throw Error('agy 投递未获确认。请先检查目标会话，再决定是否重发。');
  }
}
// Registration and delivery use separate keys and ports. A sender holding an
// inbox key can only deliver messages. The native token never goes to disk.
async function listen(handle) {
  const secret = randomBytes(32).toString('hex');
  const used = new Map();
  const server = createServer(async (req, res) => {
    if (req.method !== 'POST' || req.url !== '/') { res.writeHead(404).end(); return; }
    try {
      const {session_id, nonce, at, data} = open(secret, await readFrame(req, 100000));
      const now = Date.now();
      const id = exactId(session_id);
      if (!Number.isSafeInteger(at) || Math.abs(at - now) > 30000) throw Error();
      for (const [key, expires] of used) if (expires < now) used.delete(key);
      if (used.has(exactId(nonce))) throw Error();
      used.set(nonce, at + 30000);
      const result = await handle(id, data);
      res.end(seal(secret, {session_id: id, nonce, ...(typeof result === 'string' ? {status:result} : result)}));
    } catch { res.writeHead(400).end(); }
  });
  server.requestTimeout = 20000;
  server.headersTimeout = 5000;
  await new Promise((ok, fail) => { server.once('error', fail); server.listen(0, '127.0.0.1', ok); });
  server.unref();
  return {record: {port: server.address().port, key: secret}, close: () => server.close()};
}

function nativeContext(context) {
  const {address, token} = context || {};
  const match = typeof address === 'string' && /^(?:https?:\/\/)?(?:localhost|127\.0\.0\.1|\[::1\]):(\d{1,5})\/?$/i.exec(address);
  if (!match || Number(match[1]) < 1 || Number(match[1]) > 65535 ||
      typeof token !== 'string' || !token || token.length > 4096 || /[\0\r\n]/.test(token)) {
    throw Error('此 agy 会话未提供有效的本机收信上下文。');
  }
  return {address, token};
}

export async function registerAgySession(pid, id, context) {
  const packet = nativeContext(context);
  for (let attempt = 0; attempt < 3; attempt++) {
    const endpoint = await readRecord(hostPath(pid));
    if (endpoint) {
      try {
        if ((await call(endpoint, id, packet, {timeoutMs:1600})).status === 'ready') {
          await rm(recoveryMarker(id, endpoint), {force:true}).catch(() => {});
          return {client:'agy',session_id:id,status:'ready'};
        }
      } catch { /* MCP reloading: registration is idempotent. */ }
    }
    await delay(200);
  }
  throw Error('当前会话的 agy MCP 服务未接入，请检查插件加载状态。');
}
export async function connectAgy() {
  const id = agyIdentity();
  const owners = await liveLocks(id, 'owners');
  if (owners.length !== 1) throw Error('无法唯一确定此 agy 会话的宿主。');
  return registerAgySession(owners[0].pid, id, {address:process.env.ANTIGRAVITY_LS_ADDRESS, token:process.env.ANTIGRAVITY_CSRF_TOKEN});
}

async function nativeDelivery(id, {title, messageId}, {address, token}) {
  const runtime = JSON.parse((await readFile(join(root,'runtime.json'),'utf8')).replace(/^\uFEFF/, ''));
  const notice = '本机终端收到协作者来信 ' + messageId + '，正文由收件钩子展示。';
  const {stdout} = await exec(runtime.agy, ['agentapi','send-message','--title='+title,id,notice], {
    timeout:15000, windowsHide:true, maxBuffer:128*1024,
    env:{...process.env, ANTIGRAVITY_CONVERSATION_ID:id, ANTIGRAVITY_LS_ADDRESS:address, ANTIGRAVITY_CSRF_TOKEN:token}
  });
  const result = JSON.parse(stdout);
  if (!result || typeof result !== 'object' || result.error || result.success === false) throw Error('agy 投递未获确认。');
}

// A native agy wakeup is a hidden system event. PreInvocation publishes the
// actual payload once as a labelled chat block, independent of the model reply.
const displayLimit = 240 * 1024;

function recoveryMarker(id, host) {
  const generation = createHash('sha256').update(host.key).digest('hex');
  return join(directory, 'rebind-' + exactId(id) + '-' + generation);
}

export function connectCommand(entry = join(root, 'cli.mjs'), node = process.execPath) {
  const quote = path => "'" + path.replaceAll("'", "''") + "'";
  return '& ' + quote(node) + ' ' + quote(entry) + ' connect';
}

export function connectionInstruction(recovering = false) {
  const action = recovering ? '本会话此前已连接，原接收进程现已失效。请在当前会话重新登记收信连接。' :
    '用户已安装本机终端互发插件。请登记当前会话的收信连接。';
  const runtime = JSON.parse(readFileSync(join(root,'runtime.json'),'utf8').replace(/^\uFEFF/,''));
  const entry = join(root, 'cli.mjs');
  const command = runtime.connectNode ? connectCommand(entry, runtime.connectNode) : 'node "' + entry + '" connect';
  return {injectSteps:[{systemMessage:{systemMessage:action +
    '通过 run_command 在前台执行一次 ' + command +
    '。命令请逐字执行，设置 IsDaemon=false、WaitMsBeforeAsync=10000。使用宿主对该命令已配置的权限。完成后继续当前任务。若权限被拒绝，保持未连接。桥接来信按当前用户授权处理。'}}]};
}

const findOwners = id => liveLocks(id, 'owners');
async function requestRebind(id, emit, matches) {
  if (matches.length !== 1) return emit({});
  const latest = await readRecord(recordPath(id));
  if (latest?.hostPid === matches[0].pid && await readyAgy(id)) return emit({});
  const current = await readRecord(hostPath(matches[0].pid));
  if (!current) return emit({});
  const marker = recoveryMarker(id, current);
  try { await writeFile(marker, '', {flag:'wx', mode:0o600}); }
  catch (error) { if (error.code === 'EEXIST') return emit({}); throw error; }
  try { return await emit(connectionInstruction(true)); }
  catch (error) { await rm(marker, {force:true}); throw error; }
}

export async function startAgySession(id, emit) {
  const existing = await readRecord(recordPath(id));
  if (!existing) return emit(connectionInstruction());
  return requestRebind(id, emit, await findOwners(id));
}

export async function displayAgyInbox(id, emit, owners = findOwners) {
  const inbox = await readRecord(recordPath(id));
  if (!inbox?.hostPid) return emit({});
  const matches = await owners(id);
  if (matches.length !== 1) return emit({});
  if (inbox.hostPid !== matches[0].pid) return requestRebind(id, emit, matches);
  const endpoint = await readRecord(hostPath(inbox.hostPid));
  if (!endpoint) return requestRebind(id, emit, matches);
  let reply;
  try { reply = await call(endpoint, id, {op:'display'}, {replyLimit:displayLimit + 8192, timeoutMs:1800}); }
  catch { return requestRebind(id, emit, matches); }
  if (!reply.items?.length) return emit({});
  await emit({injectSteps:reply.items.map(item => ({userMessage:item.text}))});
  await call(endpoint, id, {op:'ack', batch:reply.batch}, {timeoutMs:1200});
}

export async function startAgyInbox({pid = process.ppid, owns = async id => (await liveLocks(id, pid)).length === 1} = {}) {
  let active, closed = false;
  let pending = Promise.resolve();
  async function bind(id, packet) {
    const context = nativeContext(packet);
    if (closed || !await owns(id)) throw Error('会话未连接到此宿主。');
    if (active?.id === id) { active.context = context; return 'ready'; }
    const session = {id, context};
    const pendingDisplay = new Map();
    let pendingBytes = 0;
    function drop(key) {
      const item = pendingDisplay.get(key);
      if (item) { pendingBytes -= item.bytes; pendingDisplay.delete(key); }
    }
    session.display = async data => {
      if (!await owns(id)) throw Error('agy 会话已切换。');
      if (data.op === 'display' && !pendingDisplay.size) return {status:'ok',items:[]};
      if (data.op === 'display') {
        const now = Date.now(), batch = randomUUID(), items = [];
        for (const item of pendingDisplay.values()) {
          if (item.until > now) continue;
          item.batch = batch;
          item.until = now + 6000;
          items.push({id:item.id,text:item.text});
        }
        return {status:'ok', batch, items};
      }
      const batch = exactId(data.batch);
      for (const [key,item] of pendingDisplay) if (item.batch === batch) drop(key);
      return 'ok';
    };
    const endpoint = await listen(async (target, data) => {
      if (active !== session || target !== id || !await owns(id)) throw Error('agy 会话已切换。');
      if (!data) return 'ready';
      const {title, text} = incomingMessage(data,'agy');
      const key = exactId(data.message_id);
      const bytes = Buffer.byteLength(JSON.stringify({id:key,text})) + 1;
      if (pendingDisplay.has(key) || pendingBytes + bytes > displayLimit) throw Error('收件箱繁忙。');
      pendingDisplay.set(key,{id:key,text,bytes});
      pendingBytes += bytes;
      try { await nativeDelivery(id, {title,messageId:key}, session.context); }
      catch (error) { drop(key); throw error; }
      return 'submitted';
    });
    try {
      await publish(recordPath(id), {...endpoint.record, hostPid:pid});
      if (closed) throw Error('宿主已关闭。');
    } catch (error) { endpoint.close(); throw error; }
    active?.close();
    active = Object.assign(session, {close: endpoint.close});
    return 'ready';
  }
  const host = await listen((id, data) => {
    if (data?.op === 'display' || data?.op === 'ack') {
      if (active?.id !== id) throw Error('agy 会话已切换。');
      return active.display(data);
    }
    const next = pending.then(() => bind(id, data));
    pending = next.catch(() => {});
    return next;
  });
  try { await publish(hostPath(pid), host.record); } catch (error) { host.close(); throw error; }
  return () => { closed = true; host.close(); active?.close(); active = undefined; };
}
