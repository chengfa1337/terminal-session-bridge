---
name: terminal-message
description: 在本机 CC、Codex、agy 之间按会话 ID 发消息、回信、连接终端消息，或查询在线会话。
---

使用 MCP 服务器 `terminal-session-bridge_relay`。用户提供目标原生会话 ID 和正文时，调用 `send_message(session_id, message)`。回信时使用来信标出的回信会话 ID。插件自动识别当前发送方。

查看自己的 ID 用 `session_info`，查看在线终端用 `list_sessions`。状态为 `needs_connection` 表示 agy 的收信连接尚未就绪。

在 Xia 的空白窗口里，直接按原生 ID 发送第一条消息即可。用户正在编辑草稿时，保留草稿并报告目标状态。

用户说“连接终端消息”时，通过 run_command 在前台执行以下命令，设置 `IsDaemon=false` 和 `WaitMsBeforeAsync=10000`。它向当前终端的 MCP 服务登记收信连接并退出。按宿主提示申请本次执行权限。

```powershell
$bridge = Join-Path $env:USERPROFILE '.local/share/terminal-session-bridge/app/cli.mjs'
node $bridge connect
```

返回 `ready` 后即可收信。收到的消息保留其协作者来源。发送工具返回投递结果未知时，请先检查目标会话。
