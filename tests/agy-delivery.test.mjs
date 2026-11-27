import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { root } from '../common.mjs';

test('使用独立 Windows 活动锁与本地接收器按原始 ID 投递中文消息', {timeout: 20000}, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'terminal-relay-test-'));
  const target = randomUUID(), source = randomUUID(), procs = [];
  const presence = join(dir, 'presence');
  await mkdir(presence);
  const lock = join(presence, target + '.lock');
  const message = '多行中文\n$() & <text> "完成"';
  const env = {...process.env, USERPROFILE:dir, HOME:dir, CODEX_HOME:dir, CLAUDE_CONFIG_DIR:dir,
    ANTIGRAVITY_APP_DATA_DIR:dir, ANTIGRAVITY_CONVERSATION_ID:target,
    ANTIGRAVITY_LS_ADDRESS:'test-only', ANTIGRAVITY_CSRF_TOKEN:'test-only',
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
    const receiver = launch(process.execPath, [join(root,'cli.mjs'),'connect']);
    assert.equal(JSON.parse(await receiver.next()).session_id, target);
    const mcp = launch(process.execPath, [join(root,'cli.mjs'),'mcp','codex']);
    const input = {jsonrpc:'2.0', id:1, method:'tools/call', params:{name:'send_message',
      _meta:{'codex/threadId':source}, arguments:{session_id:target, message}}};
    mcp.child.stdin.write(JSON.stringify(input)+'\n');
    const res = JSON.parse(await mcp.next());
    const receipt = JSON.parse(res.result.content[0].text);
    assert.deepEqual([receipt.status, receipt.from_session_id, receipt.to_session_id], ['submitted',source,target]);
    const [command, id, body] = JSON.parse(await readFile(join(dir,'received.json'),'utf8'));
    assert.equal(command, 'send-message');
    assert.equal(id, target);
    assert.equal(JSON.parse(body.slice(body.indexOf('\n')+1)).message, message);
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
