import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
const module = join(homedir(), '.local/share/terminal-session-bridge/app/agy-receiver.mjs');
let emitted = false;
async function emit(output) {
  emitted = true;
  await new Promise((ok, fail) => process.stdout.write(JSON.stringify(output) + '\n', err => err ? fail(err) : ok()));
}
try {
  let input = '';
  for await (const part of process.stdin.setEncoding('utf8')) input += part;
  const {displayAgyInbox} = await import(pathToFileURL(module));
  await displayAgyInbox(JSON.parse(input).conversationId, emit);
} catch { if (!emitted) await emit({}); }
