# 终端会话互发

在同一 Windows 用户的 Claude Code（CC）、Codex CLI、agy 和 Codex 桌面端之间按原生对话 UUID 发消息。消息附带发送方 ID，接收方可以直接回信。

## 用法

| 在终端中说 | 插件操作 |
| --- | --- |
| 告诉我当前会话 ID | `session_info` |
| 列出本机在线终端 | `list_sessions` |
| 给会话 ［完整 UUID］ 发消息「构建完成」 | `send_message`，参数为 `session_id` 和 `message` |
| 给 Codex 桌面端对话 ［完整 UUID］ 发消息「构建完成」 | 同一个工具，可指定 `target_surface=desktop` |
| 向刚才这条消息的发送方回复「收到」 | 使用来信标出的回信会话 ID |
| 让 agy 和 GPT 协作完成订单页 | 启用 `fullstack-collab`，agy 做前端，GPT（Codex）做后端，先约定接口再联调。点名 CC 时，它可接手任一端的模块。 |

agy 在首轮通过一次前台命令登记收信连接。命令返回 `ready` 后立即退出，随后由插件的 MCP 进程监听，终端底部无需挂着后台任务。若客户端询问本次连接的权限，按需选择。列表中显示 `needs_connection` 时，可在对应的 agy 会话说 **“连接终端消息”**。从旧版升级时，重新打开终端并恢复原会话即可加载新版。

### 发给刚打开的窗口

CC 可以通过原生收件通道接收第一条消息，连接共享服务的 Codex 也可以直接开始第一轮。在 Windows 的 Xia 中，独立 Codex 尚无对话记录时，插件核对会话 UUID、所属进程和空白输入框，再用 Xia 的输入版本校验提交第一条来信。全新 agy 窗口会自动执行本地 `/new` 分配原生 ID，第一条来信即可启动对话。此功能需要支持输入版本校验的 Xia（协议 v5、功能级别 11 或更高），并与目标进程处于相同权限级别。

正在编辑草稿、等待审批或无法核实目标时，插件会保留窗口内容。在其他终端中，独立 Codex 尚未建立记录且没有首条输入通道时，列表显示 `first_contact_unavailable`。无法确认状态时显示 `readiness_unknown`。首次输入结果不确定时，先检查目标窗口再重发。

Xia 中的空白 agy 以跨终端来信开始首轮时，会直接处理来信。需要在 agy 正忙时也接收后续来信，可以通过“连接终端消息”启用原生收信连接。

### Codex 桌面端

保持 Codex 桌面应用运行。CC、agy 和 Codex 都能向同一个桌面对话发信。已知 ID 可直接发送，即使该对话没有出现在最近列表里。回执中的 `to_surface: desktop` 表示桌面应用接受了消息。桌面应用使用宿主提供的本机接口和真实对话上下文登记。首次接入或重启后若找不到桌面端，在打开的桌面对话里调用一次 `session_info` 即可刷新；安装前已启动的桌面应用可能需要重新打开才能加载 MCP 配置。已安装原 Claude–Codex 协作桥的用户也可复用其有效登记。

`list_sessions` 区分 `surface: terminal` 和 `surface: desktop`。`desktop_saved` 表示桌面应用可继续的历史对话。如果终端和桌面同时加载同一 ID，发送时用 `target_surface` 指定 `desktop` 或 `terminal`。投递结果不确定时先检查目标对话，避免重复发送。

Xia 在同一安装根目录内升级时，插件根据当前用户的本机管道查出正在运行的守护进程，再使用它同目录的 `Xia-ctl.exe`。同一安装下旧窗口可以继续使用旧版启动器。普通升级无需重装插件，移动安装根目录后可重新运行安装器。协议仍需兼容 v5 的受保护输入接口。

曾启用原生收信的 agy 会话在新进程中恢复时，插件会在下一轮发现失效的登记，按原生会话 ID 请求重新连接。每个宿主实例只提示一次，沿用 agy 的正常授权流程。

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

若希望本插件的所有工具均免逐次审批，运行 `.\install.ps1 -AllowBridgeTools`。它在 CC、agy 和 Codex 的用户配置中授权本插件的 MCP 服务，同时为 agy 登记一条固定绝对路径的收信连接命令。Codex CLI 和桌面端共用此设置。已有会话若仍显示旧提示，重新打开并恢复原会话。宿主管理策略和显式拒绝规则仍然生效。

## 发送回执

| 状态 | 含义 |
| --- | --- |
| `written` | 已写入 CC 原生收件通道。接收方的跨会话审批设置决定何时进入对话。 |
| `submitted` | agy 的 `agentapi`、Codex daemon 或目标 Xia 窗口的受保护输入接口已接受投递。 |
| `queued` | Codex 原生队列已接受消息。若目标窗口恰好关闭，消息可能在再次打开时出现。 |

这些回执记录的是传输状态。需要确认对方已读时，可以在消息中请对方回信。无法确认投递的请求会返回错误，重发前应核对目标会话。

## 实现

CC 使用本地进程注册和原生收件通道。Codex 使用每次 MCP 调用附带的线程 ID，优先投递到已加载的 daemon 线程，独立终端通过活动写锁识别并使用 `codex queue`。agy 通过 Windows Restart Manager 验证原生会话锁的持有进程，在登记和投递时核对会话归属。MCP 仅在内存中保管该会话的原生连接上下文，使用本机回环连接和 `agentapi send-message --title` 投递。各终端沿用自身的对话记录设置。

CC 和 Codex 的底层传输代码来自 KeeVeeG 的 MIT 许可项目，在 `vendor/LICENSE` 中保留了版权说明。agy 接口和生命周期钩子见 [Google 的 agentapi 说明](https://antigravity.google/docs/sidecars) 和 [插件钩子文档](https://antigravity.google/docs/hooks)。

运行本功能的定向测试

```powershell
node --test tests/session-id.test.mjs tests/agy-delivery.test.mjs tests/first-contact.test.mjs tests/desktop.test.mjs
python -B tests/test_first_contact.py
```
