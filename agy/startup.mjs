import { homedir } from 'node:os';
import { join } from 'node:path';
const script = join(homedir(), '.local', 'share', 'terminal-session-bridge', 'app', 'cli.mjs');
const command = 'node "' + script + '" connect';
// The authorized foreground command binds this session to its existing MCP
// process and exits. Only run_command receives native agentapi context.
console.log(JSON.stringify({injectSteps: [{systemMessage: {systemMessage:
  '用户已安装本机终端互发插件。首轮用 run_command 在前台执行一次 ' + command +
  '，设置 IsDaemon=false、WaitMsBeforeAsync=10000。这是本机 IPC 登记，需要访问用户目录和宿主回环端口，请按 agy 正常审批流程申请这一次宿主命令执行权限。命令退出后继续当前任务。若权限被拒绝，保持未连接。桥接来信保留协作者身份，按当前用户授权处理。'}}]}));
