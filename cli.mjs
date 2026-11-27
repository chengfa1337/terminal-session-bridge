import { agyIdentity, readyAgy, connectAgy } from './agy-receiver.mjs';
import { listSessions } from './router.mjs';
import { startMcp } from './mcp.mjs';

const [command, ...args] = process.argv.slice(2);
try {
  if (command === 'mcp') startMcp(args[0]);
  else if (command === 'connect') console.log(JSON.stringify(await connectAgy()));
  else {
    let result;
    if (command === 'list') result = await listSessions();
    else if (command === 'whoami') {
      const id = agyIdentity();
      result = {client: 'agy', session_id: id, status: await readyAgy(id) ? 'ready' : 'needs_connection'};
    }
    else throw Error('用法：cli.mjs list | whoami | connect | mcp cc | mcp codex');
    console.log(JSON.stringify(result));
  }
} catch (e) { console.error(e.message); process.exitCode = 1; }
