import {createHash, randomUUID} from 'node:crypto';
import fs from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {exactId, uuid} from './common.mjs';
import {canonicalLocalSocket, localSocketPresence} from './vendor/local-socket.mjs';
import {listCodexChats, listCodexTools, readCodexChat, sendToCodex} from './vendor/codex-desktop.mjs';

const ownDir = () => join(homedir(), '.local/share/terminal-session-bridge/receivers/desktop');
const legacyDir = () => process.env.CLAUDE_CODEX_BRIDGE_STATE_DIR || join(homedir(), '.local/share/claude-codex-bridge');
const MAX_RECORDS = 32;
const published = new Set();

function localHost(record) {
  const pipePath = canonicalLocalSocket(record?.pipePath ?? '');
  if (process.platform !== 'win32' || !pipePath || typeof record?.threadId !== 'string' || !uuid.test(record.threadId)) return null;
  return {pipePath, threadId:exactId(record.threadId), at:Number(record.publishedAt) || 0};
}

function readEntry(dir, name) {
  try {
    if (!fs.lstatSync(dir).isDirectory()) return null;
    const file = join(dir,name), before = fs.lstatSync(file);
    if (!before.isFile() || before.size > 16384) return null;
    const fd = fs.openSync(file,'r');
    try {
      const opened = fs.fstatSync(fd);
      if (!opened.isFile() || opened.ino !== before.ino || opened.dev !== before.dev || opened.size > 16384) return null;
      const data = Buffer.alloc(16385);
      const n = fs.readSync(fd,data,0,data.length,0);
      return n <= 16384 ? JSON.parse(data.toString('utf8',0,n)) : null;
    } finally { fs.closeSync(fd); }
  } catch { return null; }
}

export function registerDesktop(threadId, env = process.env) {
  if (!env.CODEX_APP_TOOLS_PIPE_PATH || env.CLAUDE_CODE_MESSAGING_SOCKET) return;
  const host = localHost({pipePath:env.CODEX_APP_TOOLS_PIPE_PATH,threadId});
  if (!host) return;
  const dir = ownDir();
  const key = createHash('sha256').update(host.pipePath+'\0'+host.threadId).digest('hex')+'.json';
  if (published.has(key) && fs.existsSync(join(dir,key))) return;
  fs.mkdirSync(dir,{recursive:true, mode:0o700});
  if (!fs.lstatSync(dir).isDirectory()) throw Error('无效的桌面端登记目录。');
  const stage = join(dir, randomUUID()+'.tmp');
  try {
    fs.writeFileSync(stage,JSON.stringify({...host,publishedAt:Date.now()}),{flag:'wx',mode:0o600});
    fs.renameSync(stage,join(dir,key));
  } finally { fs.rmSync(stage,{force:true}); }
  published.add(key);
  // Keep the private catalog bounded as Desktop creates contexts and rotates pipes.
  const files = fs.readdirSync(dir).filter(f=>/^[a-f0-9]{64}\.json$/.test(f) && f!==key);
  if (files.length >= MAX_RECORDS) {
    const oldest = files.map(f=>({f,at:readEntry(dir,f)?.publishedAt ?? 0})).sort((a,b)=>b.at-a.at);
    for (const {f} of oldest.slice(MAX_RECORDS-1)) {
      fs.rmSync(join(dir,f),{force:true}); published.delete(f);
    }
  }
}

function hosts() {
  const dir = ownDir();
  let files = [];
  try { if (fs.lstatSync(dir).isDirectory()) files = fs.readdirSync(dir).filter(f=>/^[a-f0-9]{64}\.json$/.test(f)); }
  catch (e) { if (e.code !== 'ENOENT') throw e; }
  const registered = files.map(f=>readEntry(dir,f));
  // Existing bridge installations have already published real Desktop
  // contexts. Reading them is optional; this plugin registers its own too.
  const old = readEntry(legacyDir(),'codex-host.json');
  if (old?.schemaVersion === 1) registered.push(old,...(Array.isArray(old.hosts) ? old.hosts.slice(0,MAX_RECORDS) : []));
  const present = localSocketPresence(), seen = new Set();
  return registered.map(localHost).filter(Boolean).sort((a,b)=>b.at-a.at).filter(h=>{
    const key = h.pipePath+'\0'+h.threadId;
    if (seen.has(key) || present(h.pipePath) === false) return false;
    seen.add(key); return true;
  }).slice(0,MAX_RECORDS);
}

// All host/context retries here are read-only. Never switch hosts or
// transports after sendToCodex has attempted a write.
export async function desktopTargets(id, {registrations = hosts, catalogFor = listCodexTools,
  list = listCodexChats, read = readCodexChat} = {}) {
  const found = new Map(), seenPipes = new Set(), catalogs = new Map();
  let problem;
  const stop = Date.now()+6000;
  const budget = max => Math.max(1,Math.min(max,stop-Date.now()));
  for (const {pipePath,threadId:contextThreadId} of registrations()) {
    if (Date.now() >= stop) { problem ??= Error('Codex 桌面端查询超时。'); break; }
    if (seenPipes.has(pipePath)) continue;
    let catalog = catalogs.get(pipePath);
    if (!catalog) {
      try { catalog = await catalogFor(pipePath,{timeoutMs:budget(1800)}); }
      catch (e) { problem=e; seenPipes.add(pipePath); continue; }
      catalogs.set(pipePath,catalog);
    }
    if (!catalog.some(t=>t.name==='send_message_to_thread')) {
      problem=Error('此 Codex 桌面版本缺少发送接口。'); seenPipes.add(pipePath); continue;
    }
    const route = {pipePath,contextThreadId,catalog};
    try {
      const chats = id ? [await read({...route,threadId:id,timeoutMs:budget(3500)})] :
        await list({...route,limit:50,timeoutMs:budget(4000)});
      for (const chat of chats.filter(Boolean)) {
        if (!uuid.test(chat.thread_id)) continue;
        const key = exactId(chat.thread_id);
        if (id && id !== key) continue;
        const group = found.get(key) ?? [];
        group.push({route, status:chat.status?.type ?? chat.status});
        found.set(key,group);
      }
      seenPipes.add(pipePath);
    } catch (e) {
      problem=e;
      if (e.code === 'ENDPOINT_GONE' || e.code === 'DESKTOP_TIMEOUT') seenPipes.add(pipePath);
    }
  }
  return {found,problem};
}

export async function deliverDesktop(matches, id, text, messageId) {
  if (matches.length !== 1) throw Error('多个桌面实例列出了相同会话，本次未发送。');
  await sendToCodex({...matches[0].route,threadId:id,message:text,callId:'terminal-bridge-'+messageId});
}
