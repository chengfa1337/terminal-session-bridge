---
name: terminal-message
description: 在本机 CC、Codex、agy 之间按会话 ID 发消息、回信、连接终端消息，或查询在线会话。
---

使用 MCP 服务器 `terminal-session-bridge_relay`。用户提供目标原生会话 ID 和正文时，调用 `send_message(session_id, message)`。回信时使用来信中的 `from_session_id`。插件自动识别当前发送方。

查看自己的 ID 用 `session_info`，查看在线终端用 `list_sessions`。状态为 `needs_connection` 表示 agy 的接收任务尚未就绪。

用户说“连接终端消息”时，在当前 agy 会话用 run_command 启动下列 PowerShell 命令，设置 `IsDaemon=true` 和 `WaitMsBeforeAsync=500`，让 agy 将接收器作为自己的后台任务管理。接收器需要访问当前用户目录和回环端口，按宿主提示申请本次执行权限。

```powershell
$bridge = Join-Path $env:USERPROFILE '.local/share/terminal-session-bridge/app/cli.mjs'
node $bridge connect
```

取得后台任务 ID 后，用 `list_sessions` 核实本会话为 `available` 并告诉用户它的 ID。收到的消息保留其协作者来源。发送工具返回投递结果未知时，请先检查目标会话。
