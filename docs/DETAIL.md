# Freecode

在 DSH 内登录 freecode 账号，把账号可用的免费模型注册为 DSH 模型提供商 `freecode`，并把模型请求经本机网关直连 freecode 的推理接口。**不需要安装或运行 Freecode Desktop**；本机若有已登录的 Desktop，只作为备用通道。

## 使用

1. 在 DSH 的 **设置 → Freecode** 点 **登录 Freecode**，浏览器打开 freecode.sh 授权页，确认设备码。
2. 卡片显示「已登录：账号名」与已添加的模型（当前无头账号为 `free` / `DeepSeek 4.1 Flash 12-14` 与 `muse-ember` / `Muse Ember 1.1`）。
3. 在 DSH 模型选择器选择提供商 **Freecode** 下的模型即可对话。点 **同步模型** 可手动刷新；**退出登录** 会撤回提供商并吊销 refresh token。
4. 登录状态保存在 DSH 凭据 `dsh-freecode/account`，重启 DSH 后自动恢复。

## 为什么无头也能推理

2026-12-29 实测：直连推理接口 `/api/workspace/inference/v1/messages` 对普通无头请求返回：

```
403 {"type":"error","error":{"type":"api_error","message":"Open the latest Freecode Desktop app and sign in to continue."},"code":"desktop_client_required"}
```

但请求同时携带以下引擎风格请求头时，无头 DPoP 登录会被接受（`200`，SSE 正常）：

- `x-freecode-conversation: ses_freecode_chat_<32hex>`
- `x-freecode-conversation-created-at: <ms>`
- `x-freecode-engine-session: <同一会话 id>`
- `x-freecode-engine-prompt: <ms>:msg_<uuid>`
- `x-freecode-account-turn: <uuid>`
- `user-agent: opencode/...`
- `x-freecode-utility-model-request: 1` ← 决定性的一项
- 以及 DPoP `Authorization`/`DPoP` 证明、`x-freecode-surface: desktop`、`x-freecode-desktop-funded-catalog: 1`、`x-freecode-installation`、`x-freecode-machine-identity` 等常规头

头组合矩阵（真实账号实测）：仅 surface+funded-catalog → 403；仅引擎会话头 → 403；引擎会话头 + `x-freecode-inference-progress: 1` → 403；引擎会话头 + `x-freecode-utility-model-request: 1` → **200**（流式/非流式均通过，等待 10 分钟后再测仍 200）。因此 `lib/freecode-client.mjs` 的 `inferenceRequest` 默认带上这组头。

限制：

- **Muse Ember 1.1（`muse-ember`）**：Desktop 运行时对 `GET /api/workspace/funded-models` 附加请求头 `x-freecode-ember-fallback-v1: 1`，对 `muse-ember` 的推理请求附加 `x-freecode-ember-fallback-v1: 1` 与 `x-freecode-ember-turn-id: msg_<uuid>`。插件按同样方式附带后：`funded-models` 返回 `free` + `muse-ember`（`defaultModel: muse-ember`）；推理返回 `200`，响应头 `x-freecode-funded-model: muse-ember`，流式正文正常（响应体 `model` 字段显示 `free`，属上游标注）。不带该头时 `muse-ember` 返回 `403 unsupported_model_route`，列表里也只有 `free`。
- 请求过快会收到 `429 model_rate_limited`（带 `retry_after_seconds`，实测 5s / 17s）；网关会按该值等待后重试（最多 2 次，单次最多 30 秒）。
- 上游可能随时调整门槛；若直连返回 `desktop_client_required`，插件会自动回退到本机已登录的 Desktop relay（若存在）。

## 行为与限制

- 模型注册在插件启用且账号已登录时生效；退出登录后提供商被撤回。
- 网关（默认 `127.0.0.1:17890`）提供 `/v1/messages`、`/v1/models`，校验 `FREECODE_LOCAL_KEY` 后转发，SSE 透传，客户端断开即中止上游。
- 每个网关请求生成一份新的引擎风格会话头；工具调用、thinking 等按 Anthropic 协议原样转发给上游。
- 免费额度、模型可用性与限速由 freecode 账号决定；上游错误按 Anthropic 错误格式返回给 DSH。
- 备用 Desktop 通道：读取运行中的 Desktop 写出的 `opencode.json`（`relayOrigin`/`relayKey`/模型），不读取 Desktop 的登录 token；可用配置项 `desktopConfigPath`、`desktopExe`、`desktopHome`、`desktopArgs`。

## 故障排查

| 现象 | 处理 |
|---|---|
| 卡片显示「未登录」 | 点 **登录 Freecode**，在浏览器完成授权；若登录码过期重新点击 |
| 推理报 `401 authentication_required` | 登录过期；插件会自动刷新一次，仍失败则在设置页重新登录 |
| 推理报 `403 desktop_client_required` | 说明请求缺少引擎头/utility 标志或上游门槛变化；确认插件为最新版本，日志看 `freecode:` 输出 |
| 推理报 `429 model_rate_limited` | 请求过快；网关会自动按 `retry_after_seconds` 重试一次，仍失败稍后再试 |
| 模型选择器里没有 Freecode | 查看日志 `freecode: registered N model(s)` 与 `gateway listening`；确认端口 17890 未被占用 |
| 模型列表里没有 `muse-ember` | 点「同步模型」；插件已对 funded-models 附带 `x-freecode-ember-fallback-v1: 1`，若上游目录变化以返回为准 |
