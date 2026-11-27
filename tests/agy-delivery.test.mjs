import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { root } from '../common.mjs';

test('前台登记退出后由 MCP 宿主收信，验证归属、原生标题和退出清理', {timeout: 20000}, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'terminal-relay-test-'));
  const target = randomUUID(), source = randomUUID(), procs = [];
  const presence = join(dir, 'presence');
  await mkdir(presence);
  const lock = join(presence, target + '.lock');
  const message = '多行中文\n$() & <text> "完成"';
  const env = {...process.env, USERPROFILE:dir, HOME:dir, CODEX_HOME:dir, CLAUDE_CONFIG_DIR:dir,
    ANTIGRAVITY_APP_DATA_DIR:dir, ANTIGRAVITY_CONVERSATION_ID:target,
    ANTIGRAVITY_LS_ADDRESS:'127.0.0.1:12345', ANTIGRAVITY_CSRF_TOKEN:'test-only',
    ANTIGRAVITY_AGENTAPI_EXE:process.execPath, CLAUDE_CODEX_BRIDGE_DAEMON:'off'};
  function launch(command, args) {
    const child = spawn(command, args, {cwd:dir, env, stdio:'pipe', windowsHide:true});
    let errorText = '';
    child.stderr.on('data', chunk => { errorText += chunk; });
    const lines = createInterface({input:child.stdout})[Symbol.asyncIterator]();
    const closed = once(child, 'close');
    procs.push({child, closed});
    return {child, next: async () => {
      const result = await lines.next();
      if (result.done) throw Error('进程在返回数据前退出。' + errorText);
      return result.value;
    }};
  }
  try {
    const holder = launch('python.exe', ['-I','-c',
      "import msvcrt,sys; f=open(sys.argv[1],'w+b'); msvcrt.locking(f.fileno(),msvcrt.LK_NBLCK,1); print('ready',flush=True); sys.stdin.read()",lock]);
    assert.equal(await holder.next(), 'ready');
    await writeFile(join(dir,'agentapi'),
      "const fs=require('node:fs'); fs.writeFileSync('received.json',JSON.stringify(process.argv.slice(2))); console.log(JSON.stringify({success:true}));");
    for (const file of ['agy-receiver.mjs','common.mjs','live_sessions.py','peer-message.mjs']) {
      await copyFile(join(root,file), join(dir,file));
    }
    await writeFile(join(dir,'runtime.json'), JSON.stringify({python:'python.exe',agy:process.execPath}));
    const host = launch(process.execPath, ['--input-type=module','-e', `
      import {startAgyInbox} from './agy-receiver.mjs';
      import {liveLocks} from './common.mjs';
      const close = await startAgyInbox({pid:1001, owns:async id => (await liveLocks(id)).some(s=>s.client==='agy')});
      process.stdin.resume(); process.stdin.on('end', close); console.log('listening');`]);
    assert.equal(await host.next(), 'listening');
    const setup = launch(process.execPath, ['--input-type=module','-e', `
      import {registerAgySession} from './agy-receiver.mjs';
      const receipt = await registerAgySession(1001, process.env.ANTIGRAVITY_CONVERSATION_ID,
        {address:process.env.ANTIGRAVITY_LS_ADDRESS, token:process.env.ANTIGRAVITY_CSRF_TOKEN});
      console.log(JSON.stringify(receipt));`]);
    assert.equal(JSON.parse(await setup.next()).session_id, target);
    assert.equal((await procs[2].closed)[0], 0);
    const mcp = launch(process.execPath, [join(root,'cli.mjs'),'mcp','codex']);
    const input = {jsonrpc:'2.0', id:1, method:'tools/call', params:{name:'send_message',
      _meta:{'codex/threadId':source}, arguments:{session_id:target, message}}};
    mcp.child.stdin.write(JSON.stringify(input)+'\n');
    const res = JSON.parse(await mcp.next());
    const receipt = JSON.parse(res.result.content[0].text);
    assert.deepEqual([receipt.status, receipt.from_session_id, receipt.to_session_id], ['submitted',source,target]);
    const [command, title, id, wake] = JSON.parse(await readFile(join(dir,'received.json'),'utf8'));
    assert.equal(command, 'send-message');
    assert.equal(id, target);
    assert.equal(title, '--title=来自 Codex 的消息');
    assert.ok(wake.includes(receipt.message_id));
    assert.ok(!wake.includes(message));
    const display = launch(process.execPath, ['--input-type=module','-e', `
      import {displayAgyInbox} from './agy-receiver.mjs';
      for(let i=0;i<2;i++) await displayAgyInbox(process.env.ANTIGRAVITY_CONVERSATION_ID,
        async output => console.log(JSON.stringify(output)), async()=>[{pid:1001}]);`]);
    assert.deepEqual(JSON.parse(await display.next()), {injectSteps:[
      {userMessage:title.slice('--title='.length)+'\n\n'+message+'\n\n回信会话 '+source}
    ]});
    assert.deepEqual(JSON.parse(await display.next()), {});
    const registry = join(dir,'.local/share/terminal-session-bridge/receivers');
    for (const entry of await readdir(registry)) {
      const record = JSON.parse(await readFile(join(registry,entry),'utf8'));
      assert.deepEqual(Object.keys(record).sort(), entry.startsWith('host-') ? ['key','port'] : ['hostPid','key','port']);
    }
    host.child.stdin.end(); await procs[1].closed;
    mcp.child.stdin.write(JSON.stringify({...input,id:3})+'\n');
    assert.match(JSON.parse(await mcp.next()).result.content[0].text, /没有接入/);
    // The same native UUID is now owned by a new CLI/MCP process. Neither the
    // old port nor the native token should be reused for the new registration.
    const replacement = launch(process.execPath, ['--input-type=module','-e', `
      import {startAgyInbox} from './agy-receiver.mjs';
      const close=await startAgyInbox({pid:1002,owns:async id=>id===process.env.ANTIGRAVITY_CONVERSATION_ID});
      process.stdin.resume(); process.stdin.on('end', close); console.log('listening');`]);
    assert.equal(await replacement.next(), 'listening');
    const recovery = launch(process.execPath, ['--input-type=module','-e', `
      import {displayAgyInbox,registerAgySession} from './agy-receiver.mjs';
      const id=process.env.ANTIGRAVITY_CONVERSATION_ID;
      const display=()=>displayAgyInbox(id, v=>console.log(JSON.stringify(v)),async()=>[{pid:1002}]);
      await Promise.all([display(),display()]);
      await registerAgySession(1002,id,{address:'127.0.0.1:12345',token:'replacement-test-only'});
      await display();`]);
    const attempts=[JSON.parse(await recovery.next()),JSON.parse(await recovery.next())];
    assert.equal(attempts.filter(v => v.injectSteps).length, 1);
    assert.match(attempts.find(v=>v.injectSteps).injectSteps[0].systemMessage.systemMessage, /connect/);
    assert.deepEqual(JSON.parse(await recovery.next()), {});
    mcp.child.stdin.write(JSON.stringify({...input,id:4})+'\n');
    const rebound=JSON.parse(await mcp.next()).result;
    assert.equal(JSON.parse(rebound.content[0].text).status, 'submitted');
    holder.child.stdin.end();
    await procs[0].closed;
    mcp.child.stdin.write(JSON.stringify({...input, id:2})+'\n');
    assert.match(JSON.parse(await mcp.next()).result.content[0].text, /没有找到/);
  } finally {
    for (const {child} of procs) if (child.exitCode === null) child.kill();
    await Promise.allSettled(procs.map(p => p.closed));
    if (dirname(resolve(dir)) !== resolve(tmpdir()) || !basename(dir).startsWith('terminal-relay-test-')) {
      throw Error('测试清理路径不匹配。');
    }
    await rm(dir, {recursive:true, force:true, maxRetries:3});
  }
});
