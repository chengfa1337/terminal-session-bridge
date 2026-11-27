import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { codexCaller, exactId, messageText, root } from '../common.mjs';
import { formatPeer } from '../agy-receiver.mjs';
import { sendMessage } from '../router.mjs';

test('只接受完整 UUID，保留正文并携带可回信的原生 ID', () => {
  const id = randomUUID();
  assert.equal(exactId(id.toUpperCase()), id);
  for (const bad of ['latest', id.slice(0, 8), id + '\n', null]) assert.throws(() => exactId(bad));
  const message = '中文\n"引号" & $(echo test)\n';
  for (const client of ['cc', 'codex', 'agy']) {
    const envelope = formatPeer({from: id, client, message, message_id: randomUUID()});
    const packet = JSON.parse(envelope.slice(envelope.indexOf('\n') + 1));
    assert.equal(packet.message, message);
    assert.equal(packet.from_session_id, id);
  }
  for (const bad of [' ', '\0', 'a'.repeat(14001)]) assert.throws(() => messageText(bad));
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
