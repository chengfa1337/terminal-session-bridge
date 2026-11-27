# 终端会话互发

在同一 Windows 用户的 Claude Code（CC）、Codex CLI 和 Antigravity CLI（agy）之间按原生会话 UUID 发消息。三个客户端都提供相同的 MCP 工具。消息附带发送方 ID，接收方可以直接回信。

## 用法

| 在终端中说 | 插件操作 |
| --- | --- |
| 告诉我当前会话 ID | `session_info` |
| 列出本机在线终端 | `list_sessions` |
| 给会话 ［完整 UUID］ 发消息「构建完成」 | `send_message`，参数为 `session_id` 和 `message` |
| 向刚才这条消息的发送方回复「收到」 | 使用来信标出的回信会话 ID |
| 让 agy 和 GPT 协作完成订单页 | 启用 `fullstack-collab`，agy 做前端，GPT（Codex）做后端，先约定接口再联调。点名 CC 时，它可接手任一端的模块。 |

agy 在首轮通过一次前台命令登记收信连接。命令返回 `ready` 后立即退出，随后由插件的 MCP 进程监听，终端底部无需挂着后台任务。若客户端询问本次连接的权限，按需选择。列表中显示 `needs_connection` 时，可在对应的 agy 会话说 **“连接终端消息”**。从旧版升级时，重新打开终端并恢复原会话即可加载新版。

## 插件包含什么

- **2 个技能。** `terminal-message` 随 agy 插件安装，用于连接和收发消息。`fullstack-collab` 安装到三个客户端，用于前后端分工与联调。
- **1 个 MCP 服务，3 个工具。** `session_info` 查本会话 ID，`list_sessions` 查在线会话，`send_message` 按 ID 发送。三个客户端都提供这组工具。
- **1 组 agy 钩子，监听 2 个事件。** `SessionStart` 请求短连接登记，`PreInvocation` 将待显示的来信放进聊天区。CC 使用可展开的原生消息卡片，Codex 和 agy 显示发送方、分行正文和回信会话 ID。

## 本机安装

在安装了 Node.js 22.13+、Python 3.9+、`claude.exe`、`codex.exe` 和 `agy.exe` 的 Windows PowerShell 中，进入本项目目录并运行

```powershell
.\install.ps1
```

安装器向 Claude Code 和 Codex 注册用户级 stdio MCP 服务，并安装 agy 原生插件。共享运行程序位于 `~/.local/share/terminal-session-bridge/app`。在桌面外壳中使用这些终端时，可先通过 `session_info` 核对实际客户端和会话。

## 发送回执

| 状态 | 含义 |
| --- | --- |
| `written` | 已写入 CC 原生收件通道。接收方的跨会话审批设置决定何时进入对话。 |
| `submitted` | agy 的 `agentapi` 或已加载目标的 Codex daemon 已接受投递。 |
| `queued` | Codex 原生队列已接受消息。若目标窗口恰好关闭，消息可能在再次打开时出现。 |

这些回执记录的是传输状态。需要确认对方已读时，可以在消息中请对方回信。无法确认投递的请求会返回错误，重发前应核对目标会话。

## 实现

CC 使用本地进程注册和原生收件通道。Codex 使用每次 MCP 调用附带的线程 ID，优先投递到已加载的 daemon 线程，独立终端通过活动写锁识别并使用 `codex queue`。agy 通过 Windows Restart Manager 验证原生会话锁的持有进程，在登记和投递时核对会话归属。MCP 仅在内存中保管该会话的原生连接上下文，使用本机回环连接和 `agentapi send-message --title` 投递。各终端沿用自身的对话记录设置。

CC 和 Codex 的底层传输代码来自 KeeVeeG 的 MIT 许可项目，在 `vendor/LICENSE` 中保留了版权说明。agy 接口和生命周期钩子见 [Google 的 agentapi 说明](https://antigravity.google/docs/sidecars) 和 [插件钩子文档](https://antigravity.google/docs/hooks)。

运行本功能的定向测试

```powershell
node --test tests/session-id.test.mjs tests/agy-delivery.test.mjs
```
