import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
const app = join(homedir(), '.local', 'share', 'terminal-session-bridge', 'app');
const {startMcp} = await import(pathToFileURL(join(app, 'mcp.mjs')));
startMcp('agy');
