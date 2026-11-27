---
name: terminal-message
description: 在本机 CC、Codex、agy 之间按会话 ID 发消息、回信、连接终端消息，或查询在线会话。
---

使用 MCP 服务器 `terminal-session-bridge_relay`。用户提供目标原生会话 ID 和正文时，调用 `send_message(session_id, message)`。回信时使用来信标出的回信会话 ID。插件自动识别当前发送方。

查看自己的 ID 用 `session_info`，查看在线终端用 `list_sessions`。状态为 `needs_connection` 表示 agy 的收信连接尚未就绪。

在 Xia 的空白窗口里，直接按原生 ID 发送第一条消息即可。用户正在编辑草稿时，保留草稿并报告目标状态。

用户指定 Codex 桌面端时，用同一个 `send_message` 传入目标 UUID、正文和 `target_surface: desktop`。只给 ID 时由桥接自动选择。返回 `choose_surface` 时请用户指定桌面端或终端。

用户说“连接终端消息”时，通过 run_command 在前台执行以下命令，设置 `IsDaemon=false` 和 `WaitMsBeforeAsync=10000`。它向当前终端的 MCP 服务登记收信连接并退出。按宿主提示申请本次执行权限。

启用插件免审批后，优先逐字执行启动钩子给出的连接命令，或读取本技能的 `references/connect-command.txt` 使用其中的整行命令。完整路径与引号属于授权规则的一部分。默认安装可用以下写法。

```powershell
$bridge = Join-Path $env:USERPROFILE '.local/share/terminal-session-bridge/app/cli.mjs'
node $bridge connect
```

返回 `ready` 后即可收信。收到的消息保留其协作者来源。发送工具返回投递结果未知时，请先检查目标会话。
