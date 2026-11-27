import { execFile, spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { exactId, root } from './common.mjs';
import { resolveCodexExecutable } from './vendor/codex-binary.mjs';

// Query the native store read-only. A lock exists even before a standalone
// TUI's first turn. Do not infer readiness from a particular SQLite schema
// or rollout directory layout.
export async function storedThreads(ids) {
  const states = new Map();
  if (!ids.length) return states;
  const exe = resolveCodexExecutable();
  if (!exe) return states;
  const child = spawn(exe, ['app-server','--listen','stdio://'], {windowsHide:true, stdio:['pipe','pipe','ignore']});
  const send = value => child.stdin.write(JSON.stringify(value)+'\n');
  return new Promise(resolve => {
    const timer = setTimeout(finish, 5000);
    let pending = ids.length;
    let finished = false;
    function finish() {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      child.kill();
      resolve(states);
    }
    child.once('error',finish); child.once('close',finish); child.stdin.on('error',finish);
    createInterface({input:child.stdout}).on('line', line => {
      let m;
      try { m = JSON.parse(line); } catch { return; }
      if (finished) return;
      if (m.id === 0 && m.result) {
        send({method:'initialized',params:{}});
        ids.forEach((threadId,i) => send({id:i+1,method:'thread/read',params:{threadId,includeTurns:false}}));
      } else if (Number.isInteger(m.id) && m.id > 0 && m.id <= ids.length && !m.method) {
        const id = ids[m.id-1];
        if (m.result?.thread?.id === id) states.set(id, 'stored');
        else if (m.error?.message?.includes(id) && /thread not (?:found|loaded)|no rollout found/i.test(m.error.message)) states.set(id, 'missing');
        if (--pending === 0) finish();
      } else if (m.id === 0 && m.error) finish();
    });
    send({id:0,method:'initialize',params:{clientInfo:{name:'terminal-session-bridge',version:'1'}}});
  });
}

export async function firstContact(client, id, text = null) {
  if (client === 'init-agy') {
    if (!Number.isSafeInteger(id) || id !== process.ppid || text !== null) return 'unavailable';
  } else exactId(id);
  let config;
  try { config = JSON.parse(readFileSync(join(root,'runtime.json'),'utf8').replace(/^\uFEFF/,'')); }
  catch (error) { if (error.code === 'ENOENT') return 'unavailable'; throw error; }
  if (!config.xiaRoot && !config.xia && !process.env.XIA_CTL) return 'unavailable';
  return new Promise(resolve => {
    const child = execFile(config.python, ['-I','-B',join(root,'xia_first_contact.py'),client,String(id)],
      {windowsHide:true,timeout:15000,maxBuffer:4096}, (error, stdout) => {
        if (!error) {
          try { const state = JSON.parse(stdout); if (['ready','initialized','existing','submitted','unavailable','unconfirmed','incompatible'].includes(state)) return resolve(state); }
          catch { /* Unknown after a possible write. */ }
        }
        resolve((text === null && client !== 'init-agy') || error?.code === 'ENOENT' ? 'unavailable' : 'unconfirmed');
      });
    child.stdin.on('error', () => {});
    child.stdin.end(JSON.stringify(text));
  });
}
