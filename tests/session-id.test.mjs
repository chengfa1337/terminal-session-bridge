import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { codexCaller, exactId, messageText, root } from '../common.mjs';
import { incomingMessage } from '../peer-message.mjs';
import { sendMessage } from '../router.mjs';

test('只接受完整 UUID，保留正文并携带可回信的原生 ID', () => {
  const id = randomUUID();
  assert.equal(exactId(id.toUpperCase()), id);
  for (const bad of ['latest', id.slice(0, 8), id + '\n', null]) assert.throws(() => exactId(bad));
  const message = '中文\n"引号" & $(echo test)\n';
  for (const client of ['cc', 'codex', 'agy']) {
    const data = {from:id, client, message, message_id:randomUUID()};
    for (const recipient of ['cc', 'codex', 'agy']) {
      const {title, text} = incomingMessage(data, recipient);
      assert.ok(title.includes({cc:'Claude Code', codex:'Codex', agy:'agy'}[client]));
      assert.ok(text.includes(message));
      assert.ok(text.includes(id));
      assert.ok(text.startsWith(recipient === 'cc' ? message : title+'\n\n'+message));
      assert.ok(!text.includes('<cross-session-message '));
    }
  }
  for (const bad of [' ', '\0', 'a'.repeat(14001)]) assert.throws(() => messageText(bad));
});

test('渲染多行消息时不会执行终端控制序列', () => {
  const {text} = incomingMessage({from:randomUUID(), client:'agy', message_id:randomUUID(),
    message:'before\x1b[2J\r\nafter'}, 'codex');
  assert.ok(text.includes('before\nafter'));
  assert.ok(!text.includes('\x1b'));
});

test('Codex 共享进程按每次调用的会话返回地址，拒绝冲突和缺失', () => {
  const id = randomUUID();
  const meta = {'x-codex-turn-metadata': JSON.stringify({thread_id: id})};
  assert.equal(codexCaller(meta), id);
  assert.throws(() => codexCaller({...meta, threadId: randomUUID()}));
  assert.throws(() => codexCaller({}));
});

test('未知、关闭或指向自己的会话不触发发送', async () => {
  const sender = {client: 'cc', session_id: randomUUID()};
  await assert.rejects(sendMessage(sender, sender.session_id, 'test'), /相同/);
  await assert.rejects(sendMessage(sender, randomUUID(), 'test'), /没有找到/);
});

test('真实 stdio MCP 协商、工具清单及参数拒绝', async () => {
  const child = spawn(process.execPath, [join(root, 'cli.mjs'), 'mcp', 'codex'], {windowsHide:true, stdio:'pipe'});
  const replies = new Map();
  const lines = createInterface({input: child.stdout});
  lines.on('line', line => { const reply = JSON.parse(line); replies.set(reply.id, reply); });
  const exit = new Promise((ok, fail) => { child.once('error', fail); child.once('close', ok); });
  const params = [
    ['initialize', {protocolVersion:'2025-03-26'}], ['tools/list', {}],
    ['tools/call', {name:'session_info', _meta:{threadId:randomUUID()}}],
    ['tools/call', {name:'send_message', arguments:{from:randomUUID()}}]
  ];
  child.stdin.end(params.map(([method, args], id) => JSON.stringify({jsonrpc:'2.0', id, method, params:args})).join('\n')+'\n');
  assert.equal(await exit, 0);
  assert.equal(replies.get(0).result.protocolVersion, '2025-03-26');
  assert.deepEqual(replies.get(1).result.tools.map(t => t.name), ['session_info','list_sessions','send_message']);
  assert.equal(JSON.parse(replies.get(2).result.content[0].text).session_id, params[2][1]._meta.threadId);
  assert.equal(replies.get(3).result.isError, true);
});
