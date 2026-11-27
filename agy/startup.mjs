import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
const module = join(homedir(), '.local/share/terminal-session-bridge/app/agy-receiver.mjs');
let input = '';
for await (const part of process.stdin.setEncoding('utf8')) input += part;
const event = JSON.parse(input || '{}');
// Xia has already delivered this first message into the native composer.
// Leave optional IPC registration out of the peer's first turn.
const fromXiaInbox = process.env.XIA_SESSION && typeof event.lastUserInput === 'string' &&
  /^来自 (?:Claude Code|Codex|agy) 的消息\r?\n\r?\n[\s\S]*\r?\n\r?\n回信会话 [a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(event.lastUserInput.trim());
const emit = value => console.log(JSON.stringify(value));
if (fromXiaInbox) emit({});
else {
  const {startAgySession} = await import(pathToFileURL(module));
  await startAgySession(event.conversationId, emit);
}
