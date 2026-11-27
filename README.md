# 终端会话互发

在同一 Windows 用户的 Claude Code（CC）、Codex CLI 和 Antigravity CLI（agy）之间按原生会话 UUID 发消息。三个客户端都提供相同的 MCP 工具。消息附带发送方 ID，接收方可以直接回信。

## 用法

| 在终端中说 | 插件操作 |
| --- | --- |
| 告诉我当前会话 ID | `session_info` |
| 列出本机在线终端 | `list_sessions` |
| 给会话 ［完整 UUID］ 发消息「构建完成」 | `send_message`，参数为 `session_id` 和 `message` |
| 向刚才这条消息的发送方回复「收到」 | 使用该条来信的 `from_session_id` |
| 让 agy 和 GPT 协作完成订单页 | 启用 `fullstack-collab`，agy 做前端，GPT（Codex）做后端，先约定接口再联调。点名 CC 时，它可接手任一端的模块。 |

agy 在新会话的首轮请求启动一个由自身管理的接收任务。已有会话或列表中显示 `needs_connection` 的会话，可以在该 agy 终端说 **“连接终端消息”**。状态变为 `available` 后即可在空闲时收信。若客户端询问本次工具或接收任务的执行权限，请按需要选择。安装前已打开的终端若看不到工具，可重新打开并恢复原会话。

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

CC 使用本地进程注册和原生收件通道。Codex 使用每次 MCP 调用附带的线程 ID，优先投递到已加载的 daemon 线程，独立终端通过活动写锁识别并使用 `codex queue`。agy 通过 Windows Restart Manager 验证哪个原生会话锁由 MCP 父进程持有。agy 接收器只监听本机回环地址，使用当前会话提供的 `agentapi send-message` 投递。插件自身不保存消息正文。各终端沿用自身的对话记录设置。

CC 和 Codex 的底层传输代码来自 KeeVeeG 的 MIT 许可项目，在 `vendor/LICENSE` 中保留了版权说明。agy 接口和生命周期钩子见 [Google 的 agentapi 说明](https://antigravity.google/docs/sidecars) 和 [插件钩子文档](https://antigravity.google/docs/hooks)。

运行本功能的定向测试

```powershell
node --test tests/session-id.test.mjs tests/agy-delivery.test.mjs
```
