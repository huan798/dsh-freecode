# Freecode

自动发现已登录的 **Freecode Desktop**，把账号可用的免费模型（`free`、`muse-ember` 等）注册为 DSH 的模型提供商 `freecode`，并把模型请求经本机网关转发到 Desktop 的本地推理服务。不需要复制 cookie。

## 使用

1. 安装并登录官方 Freecode Desktop（`https://freecode.sh/download`），或在本插件 **设置 → Freecode** 里点 **启动 Freecode Desktop** 后在其窗口点 Sign in 完成浏览器登录。
2. 插件自动在 Desktop 的 `opencode.json` 中读到 `relayOrigin` / `relayKey` / 账号 / 模型列表；卡片显示「已连接 Freecode Desktop：账号名」与已添加的模型。
3. 在 DSH 模型选择器选择提供商 **Freecode** 下的模型。Desktop 退出或切换账号后插件会自动更新或撤回提供商；也可点 **同步模型** 立即刷新。
4. 重新登录/切换账号：在 Freecode Desktop 内退出并重新 Sign in，插件下一次轮询自动跟随。

## 为什么需要 Freecode Desktop

实测（2026-12-29）freecode 直连推理接口 `/api/workspace/inference/v1/messages` 对非 Desktop 客户端一律返回：

```
403 {"type":"error","error":{"type":"api_error","message":"Open the latest Freecode Desktop app and sign in to continue."},"code":"desktop_client_required"}
```

设备码 token、浏览器 PKCE token、DPoP、`x-freecode-machine-identity`、`x-freecode-surface: desktop`、`x-freecode-desktop-funded-catalog`、引擎风格的 `x-freecode-conversation` / `x-freecode-engine-session` / `x-freecode-engine-prompt` / `x-freecode-account-turn` 请求头都无法绕过。官方 Desktop 的本地 relay 发出的同样 Anthropic Messages 请求可以成功（可用 `free` / `muse-ember`），所以本插件通过 Desktop 的本地 relay 转发。

- 账号/模型列表仍可无头读取（`/api/auth/get-session`、`/api/workspace/funded-models`），插件保留这部分作为备用（`lib/freecode-client.mjs`、`scripts/poc.mjs`）。
- 插件不读取或保存 desktop 的登录 token；只使用 Desktop 写在其引擎配置里的本地回环 relay 地址与随机 relayKey（`Authorization: Bearer` / `x-api-key`）。

## 行为与限制

- 模型注册只在插件启用且检测到 Desktop 时生效；退出 Desktop 后提供商被撤回，无模型可选。
- 网关（默认 `127.0.0.1:17890`）接受 OpenAI 风格之外的 Anthropic Messages 请求（`/v1/messages`、`/v1/models`），校验 `FREECODE_LOCAL_KEY` 后转发，SSE 透传，客户端断开即中止上游。
- 每个网关请求会生成一份引擎风格会话头（`ses_freecode_chat_<32hex>`、`msg_...`）；工具调用、thinking 等由 Desktop relay 与上游按 Anthropic 协议原样处理。
- 免费额度、模型可用性与并发限制由 freecode 账号决定；上游错误按 Anthropic 错误格式返回给 DSH。
- 插件会以 `--no-sandbox --disable-gpu` 启动 Desktop（在 Administrator 会话下缺少该参数 Electron 会崩溃）；可在插件配置里改 `desktopArgs`。

## 故障排查

| 现象 | 处理 |
|---|---|
| 卡片一直「未检测到已登录的 Freecode Desktop」 | 先启动并登录 Desktop；确认 Desktop 版本为最新；看日志 `freecode:` 输出 |
| 点击启动无反应/报找不到 | 在插件配置里设置 `desktopExe` 指向 `freecode.exe`；隔离安装时设置 `desktopHome`（Qt 的 `FREECODE_HOME`） |
| 已登录但模型为空 | 点「同步模型」；确认 Desktop 的 `opencode.json` 存在且包含 `plugins[].options.relayOrigin/relayKey` |
| 模型选择器里没有 Freecode | 查看日志 `freecode: registered N model(s)` 与 `gateway listening`；确认端口 17890 未被占用 |
| 推理报 401/403 | Freecode Desktop 已退出或账号切换；重新在 Desktop 登录，卡片会自动重连 |
| 推理报 409 `prompt_submission_ended` | 直接向 relay 发请求时携带了未在 Desktop 注册的 `x-freecode-prompt-id`；本插件不会发送该头 |
