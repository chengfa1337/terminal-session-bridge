import { homedir } from 'node:os';
import { join } from 'node:path';
const script = join(homedir(), '.local', 'share', 'terminal-session-bridge', 'app', 'cli.mjs');
const command = 'node "' + script + '" connect';
// Only the native command tool receives the session-scoped agentapi context.
// A hook supplies the startup request; the CLI applies its normal permissions.
console.log(JSON.stringify({injectSteps: [{systemMessage: {systemMessage:
  '用户已安装本机终端互发插件。请在本会话首次运行时用 run_command 执行：' + command +
  '。设置 IsDaemon=true 和 WaitMsBeforeAsync=500，将它作为当前 agy 会话的后台任务保持运行。接收器需要访问本机用户目录和回环端口；需要宿主权限时走正常审批。取得任务 ID 后继续用户的任务，无需等待服务结束。若执行未被允许，保持未连接。'}}]}));
