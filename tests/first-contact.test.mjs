import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {queueToTerminalThread, QueueThreadNotStoredError} from '../vendor/codex-daemon.mjs';
import {storedThreads} from '../first-contact.mjs';

test('只有目标 UUID 对应的明确未建档回执允许自动首投', async () => {
  const id = randomUUID();
  for (const [stderr,missing] of [
    ['failed to read thread: no rollout found for thread id '+id+' (code -32603)',true],
    ['failed to read thread: no rollout found for thread id '+randomUUID(),false],
    ['transport closed after writing',false]
  ]) {
    const script = 'console.error('+JSON.stringify(stderr)+');process.exit(1)';
    await assert.rejects(queueToTerminalThread({threadId:id,text:'fixture',command:process.execPath,args:['-e',script,'--']}),
      e => missing ? e instanceof QueueThreadNotStoredError : e.deliveryUnknown === true);
  }
});

test('未建档的 UUID 不会被只读存储探测误报为可投递', async () => {
  const id = randomUUID();
  const states = await storedThreads([id]);
  assert.notEqual(states.get(id),'stored');
});
