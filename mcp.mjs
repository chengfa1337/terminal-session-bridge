import { createInterface } from 'node:readline';
import { codexCaller, exactId, liveLocks } from './common.mjs';
import { resolveClaudeCaller } from './vendor/claude-sessions.mjs';
import { listSessions, sendMessage } from './router.mjs';
import { startAgyInbox } from './agy-receiver.mjs';
import { firstContact } from './first-contact.mjs';
import { registerDesktop } from './desktop.mjs';

const empty = {type: 'object', properties: {}, additionalProperties: false};
const tools = [
  {name: 'session_info', description: '返回当前终端的原生会话 ID，可交给另一个会话回信。', inputSchema: empty,
    annotations: {readOnlyHint: true, openWorldHint: false}},
  {name: 'list_sessions', description: '列出本机 CC、agy、Codex 终端和桌面对话的 ID、所在客户端及状态。', inputSchema: empty,
    annotations: {readOnlyHint: true, openWorldHint: false}},
  {name: 'send_message', description: '直接向一个完整的本机会话 UUID 发送协作者消息。回信使用来信标出的发送方会话 ID。',
    inputSchema: {type: 'object', required: ['session_id','message'], additionalProperties: false,
      properties: {session_id: {type: 'string', format: 'uuid'}, message: {type: 'string', minLength: 1, maxLength: 14000},
        target_surface: {type:'string',enum:['auto','desktop','terminal'],description:'可省略。用户指定 Codex 桌面端时用 desktop，指定终端时用 terminal。'}}}}
];
export function startMcp(client) {
  if (!['cc','codex','agy'].includes(client)) throw Error('未知宿主。');
  function remember(id) {
    if (client === 'codex' && process.env.CODEX_APP_TOOLS_PIPE_PATH) registerDesktop(id);
  }
  if (client === 'codex' && process.env.CODEX_THREAD_ID) remember(process.env.CODEX_THREAD_ID);
  async function caller(meta) {
    if (client === 'agy') {
      const matches = await liveLocks(undefined, process.ppid);
      if (matches.length !== 1) throw Error('当前 agy 宿主没有唯一的运行中会话。');
      return matches[0];
    }
    const id = client === 'cc' ? exactId(resolveClaudeCaller().sessionId) : codexCaller(meta);
    remember(id);
    return {client, session_id: id, ...(client==='codex' && process.env.CODEX_APP_TOOLS_PIPE_PATH ? {surface:'desktop'} : {})};
  }
  const write = obj => process.stdout.write(JSON.stringify({jsonrpc: '2.0', ...obj}) + '\n');
  async function dispatch(line) {
    let m;
    try { m = JSON.parse(line); } catch { write({id: null, error: {code: -32700, message: 'Parse error'}}); return; }
    if (!m || m.jsonrpc !== '2.0' || typeof m.method !== 'string') {
      write({id: m?.id ?? null, error: {code: -32600, message: 'Invalid Request'}}); return;
    }
    if (m.id === undefined) return;
    let result;
    if (m.method === 'initialize') {
      const versions = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
      result = {protocolVersion: versions.includes(m.params?.protocolVersion) ? m.params.protocolVersion : versions[0],
        capabilities: {tools: {}}, serverInfo: {name: 'terminal-session-bridge', version: '0.3.1'}};
    } else if (m.method === 'ping') result = {};
    else if (m.method === 'tools/list') result = {tools};
    else if (m.method === 'tools/call') {
      const {name, arguments: args = {}, _meta = {}} = m.params || {};
      if (!tools.some(t => t.name === name)) {
        write({id: m.id, error: {code: -32602, message: 'Unknown tool'}}); return;
      }
      try {
        if (!args || typeof args !== 'object' || Array.isArray(args) ||
            Object.keys(args).some(k => !Object.hasOwn(tools.find(t => t.name === name).inputSchema.properties, k))) throw Error('工具参数无效。');
        if (name === 'list_sessions' && client === 'codex' && process.env.CODEX_APP_TOOLS_PIPE_PATH) remember(codexCaller(_meta));
        const value = name === 'list_sessions' ? await listSessions()
          : name === 'session_info' ? await caller(_meta) : await sendMessage(await caller(_meta), args.session_id, args.message,args.target_surface);
        result = {content: [{type:'text', text: JSON.stringify(value)}]};
      } catch (e) {
        result = {isError: true, content: [{type:'text', text: e.message + (e.deliveryUnknown ? ' 投递结果未知，请先检查目标会话。' : '')}]};
      }
    } else { write({id: m.id, error: {code: -32601, message: 'Method not found'}}); return; }
    write({id: m.id, result});
  }
  const input = createInterface({input: process.stdin, crlfDelay: Infinity});
  if (client === 'agy') {
    const host = startAgyInbox().catch(() => {
      process.stderr.write('终端消息接收器初始化失败。\n');
    });
    // The TUI may still be painting when MCP initializes. Never reset an
    // existing conversation or retry a command whose input was accepted.
    let stopped = false, timer;
    function schedule(attempt) {
      timer = setTimeout(async () => {
        const result = await firstContact('init-agy', process.ppid).catch(() => 'unconfirmed');
        if (!stopped && result === 'unavailable' && attempt < 3) schedule(attempt + 1);
      }, 800 * attempt);
      timer.unref();
    }
    if (process.env.XIA_SESSION) schedule(1);
    input.once('close', () => { stopped = true; clearTimeout(timer); });
    input.once('close', () => { host.then(close => close?.()); });
  }
  input.on('line', line => {
    dispatch(line).catch(() => { process.exitCode = 1; });
  });
}
